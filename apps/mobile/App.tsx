import type { BodyCheckIn, CoachDashboard, NutritionTarget, OnboardingRequest, OnboardingResponse, PrivacyConsentStatus, ProgressSummary, WeeklyCoachReport, WorkoutHistory, WorkoutPlan, WorkoutSessionInput } from "@cal-ai/shared";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { initialWindowMetrics, SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ApiClientError, createCalAiApiClient, type BillingStatus } from "./src/api";
import { createAnalyticsEventClient, createForegroundHeartbeat, type AnalyticsEventName, type AnalyticsProperties } from "./src/analytics";
import { requestAppleAuthorizationCode, usesAppleSignIn } from "./src/auth/appleLogin";
import { useAuthSession, type AuthSessionState } from "./src/auth/useAuthSession";
import { onboardingFlowErrorFromUnknown } from "./src/api/errorMapping";
import { uploadImageToStorage } from "./src/api/imageUpload";
import { connectPurchases, disconnectPurchases, loadProPackages, purchaseProPackage, proPlanOffered, restoreProPurchases, storePurchasesSupported, type ProPackage } from "./src/billing/purchases";
import { AppBottomNav, type MainTab } from "./src/components/AppBottomNav";
import { mealTypeForTime } from "./src/flow/mealTypeForTime";
import { createInitialScanToSaveState, mergeSavedMealDashboard, scanToSaveReducer, type FlowError, type RequestStatus, type ScanToSaveCommand } from "./src/flow/scanToSaveFlow";
import { delay } from "./src/flow/scanToSavePolling";
import { captureMealImageWithCamera, pickMealImageFromLibrary, type MealImagePickerResult } from "./src/media/mealImagePicker";
import { AnalyzeEvidenceScreen } from "./src/screens/AnalyzeEvidenceScreen";
import { ClarificationScreen } from "./src/screens/ClarificationScreen";
import { OnboardingScreen } from "./src/screens/OnboardingScreen";
import { PrivacyConsentScreen } from "./src/screens/PrivacyConsentScreen";
import { MealPhotoConsentScreen } from "./src/screens/MealPhotoConsentScreen";
import { PlanScreen } from "./src/screens/PlanScreen";
import { LoginScreen } from "./src/screens/LoginScreen";
import { ReviewResultScreen } from "./src/screens/ReviewResultScreen";
import { SafetyPrivacyScreen } from "./src/screens/SafetyPrivacyScreen";
import { SavedImpactScreen } from "./src/screens/SavedImpactScreen";
import { TodayDashboardScreen } from "./src/screens/TodayDashboardScreen";
import { TrainingScreen } from "./src/screens/TrainingScreen";
import { ProgressScreen } from "./src/screens/ProgressScreen";
import { WeeklyCoachScreen } from "./src/screens/WeeklyCoachScreen";
import { clearProfileId, loadProfileId, saveProfileId } from "./src/session/profileSession";
import { profileIdForRestore, profileRestoreAction, shouldWaitForInitialDashboard, type ProfileRefreshResult } from "./src/session/profileRestore";
import { ownerScope } from "./src/session/ownerScope";
import { dismissWebAccountDeletionIntent, readWebAccountDeletionIntent } from "./src/session/accountDeletionIntent";
import { colors } from "./src/theme";

type AppScreen = "onboarding" | "safety" | "plan" | MainTab;

export default function App() {
  const auth = useAuthSession();
  const scope = ownerScope(auth.enabled, auth.session?.user.id);
  // Remount all owner-bound state so late responses cannot populate another account.
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <OwnerApp key={scope} auth={auth} scope={scope} />
    </SafeAreaProvider>
  );
}

function OwnerApp({ auth, scope }: { auth: AuthSessionState; scope: string }) {
  const bodyPhotoEnabled = auth.enabled && process.env.EXPO_PUBLIC_BODY_PHOTO_ENABLED === "true";
  const [state, dispatch] = useReducer(scanToSaveReducer, undefined, createInitialScanToSaveState);
  const [appScreen, setAppScreen] = useState<AppScreen>("onboarding");
  const [onboardingStatus, setOnboardingStatus] = useState<RequestStatus>("idle");
  const [onboardingError, setOnboardingError] = useState<FlowError | undefined>(undefined);
  const [onboardingResult, setOnboardingResult] = useState<OnboardingResponse | undefined>(undefined);
  const [profileId, setProfileId] = useState<string | undefined>(undefined);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionRestoreError, setSessionRestoreError] = useState<string | undefined>(undefined);
  const [sessionRestoreAttempt, setSessionRestoreAttempt] = useState(0);
  const [ageRestricted, setAgeRestricted] = useState(false);
  const [coachDashboard, setCoachDashboard] = useState<CoachDashboard | undefined>(undefined);
  const [workoutPlan, setWorkoutPlan] = useState<WorkoutPlan | undefined>(undefined);
  const [workoutHistory, setWorkoutHistory] = useState<WorkoutHistory | undefined>(undefined);
  const [savedWorkoutSessionId, setSavedWorkoutSessionId] = useState<string | undefined>(undefined);
  const [workoutRefreshPending, setWorkoutRefreshPending] = useState(false);
  const [progress, setProgress] = useState<ProgressSummary | undefined>(undefined);
  const [weeklyCoach, setWeeklyCoach] = useState<WeeklyCoachReport | undefined>(undefined);
  const [latestBodyCheckIn, setLatestBodyCheckIn] = useState<BodyCheckIn | undefined>(undefined);
  const [coachStatus, setCoachStatus] = useState<RequestStatus>("idle");
  const [coachError, setCoachError] = useState<FlowError | undefined>(undefined);
  const [deletionStatus, setDeletionStatus] = useState<RequestStatus>("idle");
  const [deletionError, setDeletionError] = useState<string | undefined>(undefined);
  const [accountDeletionIntent, setAccountDeletionIntent] = useState(readWebAccountDeletionIntent);
  const [accountDeletionPending, setAccountDeletionPending] = useState(false);
  const [accountDeleted, setAccountDeleted] = useState(false);
  const [billingStatus, setBillingStatus] = useState<BillingStatus | undefined>(undefined);
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState<string | undefined>(undefined);
  const [proPackages, setProPackages] = useState<ProPackage[]>([]);
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  const [purchaseNotice, setPurchaseNotice] = useState<string | undefined>(undefined);
  const [privacyConsent, setPrivacyConsent] = useState<PrivacyConsentStatus>();
  const [privacyStatus, setPrivacyStatus] = useState<RequestStatus>("loading");
  const [privacyError, setPrivacyError] = useState<string>();
  const [privacyAttempt, setPrivacyAttempt] = useState(0);
  const [analyticsSuspended, setAnalyticsSuspended] = useState(false);
  const [mealPhotoSource, setMealPhotoSource] = useState<"camera" | "library">();
  const [mealPhotoPickerBusy, setMealPhotoPickerBusy] = useState(false);
  const mealPhotoPickerInFlight = useRef(false);
  const [privacySaveIntent, setPrivacySaveIntent] = useState<{ health: boolean; analytics: boolean }>();
  const privacyAccess = useRef({ active: true, health: false, analytics: false });
  const privacyRequest = useRef(0);
  const activeApiClient = useRef<ReturnType<typeof createCalAiApiClient> | undefined>(undefined);
  const consentRequired = useCallback(() => {
    if (!privacyAccess.current.active) return;
    privacyAccess.current.health = false;
    privacyAccess.current.analytics = false;
    setPrivacyConsent(undefined);
    setSessionReady(false);
    setPrivacyAttempt((value) => value + 1);
  }, []);
  const apiClient = useMemo(() => {
    const client = createCalAiApiClient(undefined, auth.session?.access_token, () => {
      if (activeApiClient.current === client) consentRequired();
    });
    return client;
  }, [auth.session?.access_token, consentRequired]);
  activeApiClient.current = apiClient;
  const consentClient = useRef<typeof apiClient | undefined>(undefined);
  const healthConsentAccepted = consentClient.current === apiClient && privacyConsent?.healthDataConsent === true;
  const analyticsAllowed = healthConsentAccepted && privacyConsent.analyticsConsent && !analyticsSuspended && !accountDeletionPending;
  const analyticsClient = useMemo(() => createAnalyticsEventClient(undefined, auth.session?.access_token, scope,
    () => activeApiClient.current === apiClient && privacyAccess.current.active && privacyAccess.current.health && privacyAccess.current.analytics,
    () => { if (activeApiClient.current === apiClient) { apiClient.clearPrivacyConsent(); consentRequired(); } }), [auth.session?.access_token, scope, apiClient, consentRequired]);
  const photoSource = state.selectedImageUri ? { uri: state.selectedImageUri } : undefined;
  const analyticsScreen = state.screen === "today" ? appScreen : state.screen;
  const appOpenedRef = useRef(false);
  const lastLoginUserIdRef = useRef<string | undefined>(undefined);
  const lastViewEventRef = useRef<string | undefined>(undefined);
  const lastClarificationRef = useRef<string | undefined>(undefined);
  const workoutSaveInFlight = useRef(false);
  const deletedProfileId = useRef<string | undefined>(undefined);

  const trackEvent = useCallback(
    (
      eventName: AnalyticsEventName,
      screen: string,
      properties?: AnalyticsProperties,
      activeProfileId = profileId
    ): void => {
      if (!analyticsAllowed || deletionStatus === "loading" || deletionStatus === "success") return;
      void analyticsClient
        .trackEvent({ eventName, screen, profileId: activeProfileId, properties })
        .catch(() => undefined);
    },
    [analyticsClient, profileId, deletionStatus, analyticsAllowed]
  );

  useEffect(() => {
    privacyAccess.current.active = true;
    return () => {
      privacyAccess.current.active = false;
      privacyAccess.current.health = false;
      privacyAccess.current.analytics = false;
      privacyRequest.current += 1;
      apiClient.clearPrivacyConsent();
      void analyticsClient.clearSession().catch(() => undefined);
    };
  }, [apiClient, analyticsClient]);

  useEffect(() => {
    if (accountDeletionIntent) setAppScreen("safety");
  }, [accountDeletionIntent]);

  useEffect(() => {
    if (!auth.ready || (auth.enabled && !auth.session) || accountDeletionIntent || accountDeletionPending || accountDeleted) return;
    const generation = ++privacyRequest.current;
    privacyAccess.current.health = false;
    privacyAccess.current.analytics = false;
    setPrivacyConsent(undefined);
    setPrivacyStatus("loading");
    setPrivacyError(undefined);
    setSessionReady(false);
    void apiClient.getPrivacyConsent().then((status) => {
      if (!privacyAccess.current.active || generation !== privacyRequest.current) return;
      consentClient.current = apiClient;
      privacyAccess.current.health = status.healthDataConsent;
      privacyAccess.current.analytics = status.healthDataConsent && status.analyticsConsent;
      setAnalyticsSuspended(false);
      setPrivacyConsent(status);
      setPrivacySaveIntent(undefined);
      setPrivacyStatus("success");
      if (!status.analyticsConsent) void analyticsClient.clearSession().catch(() => undefined);
    }).catch((error: unknown) => {
      if (!privacyAccess.current.active || generation !== privacyRequest.current) return;
      setPrivacyStatus("error");
      setPrivacyError(error instanceof ApiClientError ? error.userMessage : "동의 상태를 불러오지 못했어요. 다시 시도해 주세요.");
      if (error instanceof ApiClientError && error.code === "account_deletion_in_progress") {
        setAccountDeletionPending(true);
        setAppScreen("safety");
      }
    });
    return () => { privacyRequest.current += 1; };
  }, [apiClient, analyticsClient, auth.ready, auth.enabled, auth.session?.user.id, privacyAttempt, accountDeletionIntent, accountDeletionPending, accountDeleted]);

  async function savePrivacyConsent(analyticsConsent: boolean, healthDataConsent = true): Promise<void> {
    if (!privacyConsent || privacyStatus === "loading") return;
    const generation = ++privacyRequest.current;
    const policyVersion = privacyConsent.policyVersion;
    privacyAccess.current.health = false;
    privacyAccess.current.analytics = false;
    apiClient.clearPrivacyConsent();
    setPrivacySaveIntent({ health: healthDataConsent, analytics: analyticsConsent });
    setPrivacyConsent({ ...privacyConsent, healthDataConsent: false, analyticsConsent: false });
    setAnalyticsSuspended(true);
    setPrivacyStatus("loading");
    setPrivacyError(undefined);
    try {
      if (!privacyAccess.current.active || generation !== privacyRequest.current) return;
      // Device cleanup failures must not prevent the server from receiving a revocation.
      const [cleanup, update] = await Promise.allSettled([
        analyticsClient.clearSession(),
        apiClient.updatePrivacyConsent({ policyVersion, healthDataConsent, analyticsConsent })
      ]);
      if (update.status === "rejected") throw update.reason;
      if (cleanup.status === "rejected") throw new ApiClientError({ code: "privacy_consent_local_cleanup_failed", message: "기기의 이용 분석 식별자를 정리하지 못했어요. 다시 시도해 주세요.", retryable: true });
      const status = update.value;
      if (!privacyAccess.current.active || generation !== privacyRequest.current) return;
      consentClient.current = apiClient;
      privacyAccess.current.health = status.healthDataConsent;
      privacyAccess.current.analytics = status.healthDataConsent && status.analyticsConsent;
      setAnalyticsSuspended(false);
      setPrivacyConsent(status);
      setPrivacySaveIntent(undefined);
      setPrivacyStatus("success");
      if (status.healthDataConsent) setDeletionStatus("idle");
    } catch (error) {
      if (!privacyAccess.current.active || generation !== privacyRequest.current) return;
      privacyAccess.current.health = false;
      apiClient.clearPrivacyConsent();
      setPrivacyStatus("error");
      if (error instanceof ApiClientError && error.code === "privacy_policy_version_changed") {
        setPrivacyConsent(undefined);
        setPrivacySaveIntent(undefined);
        setPrivacyAttempt((value) => value + 1);
        return;
      }
      setPrivacyError(`설정 적용을 확인하지 못해 기록 전송과 이용 분석을 중단했어요. 다시 시도해 주세요. ${error instanceof ApiClientError ? error.userMessage : "연결을 확인해 주세요."}`);
    }
  }

  function retryPrivacyConsent(): void {
    if (privacySaveIntent) {
      void savePrivacyConsent(privacySaveIntent.analytics, privacySaveIntent.health);
    } else {
      setPrivacyAttempt((value) => value + 1);
    }
  }

  useEffect(() => {
    let isCurrent = true;

    async function restoreSession(): Promise<void> {
      if (!auth.ready) {
        return;
      }
      if (auth.enabled && !auth.session) {
        if (isCurrent) {
          setSessionReady(true);
        }
        return;
      }
      if (!healthConsentAccepted || !privacyAccess.current.health) return;
      setSessionReady(false);
      try {
        setSessionRestoreError(undefined);
        if (accountDeletionIntent) {
          setAppScreen("safety");
          return;
        }
        const serverProfileId = auth.enabled ? (await apiClient.getAuthenticatedProfile()).profileId : undefined;
        const cachedProfileId = auth.enabled ? undefined : await loadProfileId(scope);
        const restoredProfileId = profileIdForRestore({ authEnabled: auth.enabled, cachedProfileId, serverProfileId });
        if (!isCurrent) {
          return;
        }
        const isDeletedProfile = Boolean(restoredProfileId && restoredProfileId === deletedProfileId.current);
        if (!restoredProfileId || isDeletedProfile) {
          if (!isDeletedProfile) await clearProfileId(scope);
          setProfileId(undefined);
          setCoachDashboard(undefined);
          setWorkoutPlan(undefined);
          setWorkoutHistory(undefined);
          setProgress(undefined);
          setWeeklyCoach(undefined);
          setLatestBodyCheckIn(undefined);
          setOnboardingResult(undefined);
          setAppScreen((current) => current === "safety" ? current : "onboarding");
          return;
        }
        setProfileId(restoredProfileId);
        const restored = await refreshCoachData(restoredProfileId);
        if (!isCurrent) {
          return;
        }
        const action = profileRestoreAction(restored);
        if (action === "restrict") {
          setAgeRestricted(true);
        } else if (action === "open") {
          setAppScreen((current) => current === "safety" ? current : "today");
        } else if (action === "clear") {
          await clearProfileId(scope);
          setProfileId(undefined);
        } else {
          setAppScreen((current) => current === "safety" ? current : "today");
        }
      } catch (error) {
        if (isCurrent) {
          if (error instanceof ApiClientError && error.status === 403 && error.code === "age_restricted") {
            setAgeRestricted(true);
          } else if (error instanceof ApiClientError && error.code === "account_deletion_in_progress") {
            setAccountDeletionPending(true);
            setAppScreen("safety");
          } else {
            setSessionRestoreError("기록을 잠시 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.");
          }
        }
      } finally {
        if (isCurrent) {
          setSessionReady(true);
        }
      }
    }

    void restoreSession();
    return () => {
      isCurrent = false;
    };
  }, [auth.enabled, auth.ready, auth.session?.user.id, apiClient, sessionRestoreAttempt, accountDeletionIntent, healthConsentAccepted]);

  useEffect(() => {
    if (profileId) {
      void saveProfileId(profileId, scope);
    }
  }, [profileId, scope]);

  useEffect(() => {
    if (!analyticsAllowed || !auth.ready || !sessionReady || (auth.enabled && !auth.session) || appOpenedRef.current) {
      return;
    }
    appOpenedRef.current = true;
    trackEvent("app_opened", analyticsScreen);
  }, [analyticsAllowed, analyticsScreen, auth.enabled, auth.ready, auth.session, sessionReady, trackEvent]);

  useEffect(() => {
    const userId = auth.session?.user.id;
    if (!analyticsAllowed || !userId || lastLoginUserIdRef.current === userId) {
      return;
    }
    lastLoginUserIdRef.current = userId;
    const provider = auth.session?.user.app_metadata?.provider;
    trackEvent("login_completed", analyticsScreen, {
      provider: typeof provider === "string" ? provider : "supabase"
    });
  }, [analyticsAllowed, analyticsScreen, auth.session?.user.id, trackEvent]);

  useEffect(() => {
    if (!analyticsAllowed || !sessionReady || (auth.enabled && !auth.session) || deletionStatus === "loading" || deletionStatus === "success") {
      return undefined;
    }
    const heartbeat = createForegroundHeartbeat(analyticsClient, {
      screen: analyticsScreen,
      profileId
    });
    heartbeat.start();
    return () => heartbeat.stop();
  }, [analyticsAllowed, analyticsClient, analyticsScreen, auth.enabled, auth.session, profileId, sessionReady, deletionStatus]);

  useEffect(() => {
    if (state.screen !== "today") {
      return;
    }
    const viewEvents: Partial<Record<AppScreen, AnalyticsEventName>> = {
      training: "workout_plan_viewed",
      progress: "progress_viewed",
      coach: "coach_viewed",
      plan: "plan_viewed"
    };
    const eventName = viewEvents[appScreen];
    if (!eventName) {
      return;
    }
    const viewKey = `${eventName}:${appScreen}`;
    if (lastViewEventRef.current === viewKey) {
      return;
    }
    lastViewEventRef.current = viewKey;
    trackEvent(eventName, appScreen);
  }, [appScreen, state.screen, trackEvent]);

  useEffect(() => {
    if (state.screen !== "clarifying" || !state.analysis || lastClarificationRef.current === state.analysis.id) {
      return;
    }
    lastClarificationRef.current = state.analysis.id;
    trackEvent("clarification_shown", "clarifying", {
      question_key: state.analysis.clarificationQuestion?.questionKey ?? "unknown"
    });
  }, [state.analysis, state.screen, trackEvent]);

  const purchaseUserId = auth.enabled ? auth.session?.user.id : undefined;

  useEffect(() => {
    if (!purchaseUserId) {
      setProPackages([]);
      void disconnectPurchases();
    }
  }, [purchaseUserId]);

  const refreshBillingStatus = useCallback(async (): Promise<BillingStatus | undefined> => {
    try {
      const status = await apiClient.getBillingStatus();
      setBillingStatus(status);
      return status;
    } catch (error: unknown) {
      setBillingError(error instanceof ApiClientError ? error.userMessage : "플랜 상태를 불러오지 못했어요.");
      return undefined;
    }
  }, [apiClient]);

  useEffect(() => {
    if (!healthConsentAccepted || appScreen !== "plan") {
      return;
    }
    let isCurrent = true;
    setBillingLoading(true);
    setBillingError(undefined);
    setPurchaseNotice(undefined);
    void (async () => {
      const status = await refreshBillingStatus();
      // Store products load only when the server can confirm the purchase afterwards.
      if (isCurrent && status?.checkoutAvailable && !status.entitled && purchaseUserId && storePurchasesSupported()) {
        try {
          if (await connectPurchases(purchaseUserId)) {
            const packages = await loadProPackages();
            if (isCurrent) setProPackages(packages);
          }
        } catch {
          if (isCurrent) setBillingError("Google Play 상품을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
        }
      }
      if (isCurrent) setBillingLoading(false);
    })();
    return () => {
      isCurrent = false;
    };
  }, [appScreen, healthConsentAccepted, purchaseUserId, refreshBillingStatus]);

  const waitForProAccess = useCallback(async (): Promise<boolean> => {
    // Pro opens after RevenueCat's webhook reaches the API, usually within seconds.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const status = await refreshBillingStatus();
      if (status?.entitled) return true;
      await delay(2000);
    }
    return false;
  }, [refreshBillingStatus]);

  const startProPurchase = useCallback(async (packageId: string) => {
    if (purchaseBusy) return;
    setPurchaseBusy(true);
    setBillingError(undefined);
    setPurchaseNotice(undefined);
    trackEvent("checkout_started", "plan", { provider: "revenuecat" });
    try {
      const result = await purchaseProPackage(packageId);
      if (result.kind === "failed") {
        setBillingError(result.message);
      } else if (result.kind === "purchased") {
        setPurchaseNotice((await waitForProAccess())
          ? "Pro가 시작됐어요."
          : "결제는 완료됐어요. Pro 반영까지 조금 걸릴 수 있어요. 잠시 후 이 화면을 다시 열어 주세요.");
      }
    } finally {
      setPurchaseBusy(false);
    }
  }, [purchaseBusy, trackEvent, waitForProAccess]);

  const restoreProPurchase = useCallback(async () => {
    if (purchaseBusy || !purchaseUserId) return;
    setPurchaseBusy(true);
    setBillingError(undefined);
    setPurchaseNotice(undefined);
    try {
      await connectPurchases(purchaseUserId);
      await restoreProPurchases();
      setPurchaseNotice((await waitForProAccess()) ? "구매 내역을 복원했어요." : "복원할 Pro 구독을 찾지 못했어요.");
    } catch {
      setBillingError("구매 내역을 복원하지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setPurchaseBusy(false);
    }
  }, [purchaseBusy, purchaseUserId, waitForProAccess]);

  // A token refresh recreates apiClient; that must not resend an upload or a quota-counted analysis request.
  const startedScanRequestId = useRef<number | undefined>(undefined);
  const liveScanRequestId = useRef<number | undefined>(undefined);
  liveScanRequestId.current = healthConsentAccepted ? state.pendingCommand?.requestId : undefined;

  useEffect(() => {
    const command = state.pendingCommand;
    if (!healthConsentAccepted || !command) {
      return;
    }
    if (startedScanRequestId.current === command.requestId) {
      return;
    }
    startedScanRequestId.current = command.requestId;
    const requestId = command.requestId;
    const isCurrent = () => liveScanRequestId.current === requestId;

    async function runCommand(activeCommand: ScanToSaveCommand) {
      try {
        if (activeCommand.type === "FETCH_ANALYSIS_JOB" && activeCommand.delayMs && activeCommand.delayMs > 0) {
          await delay(activeCommand.delayMs);
          if (!isCurrent()) {
            return;
          }
        }
        switch (activeCommand.type) {
          case "UPLOAD_IMAGE": {
            const uploaded = await uploadImageToStorage(activeCommand, apiClient);
            if (isCurrent()) {
              dispatch({ type: "IMAGE_UPLOADED", imageUploadId: uploaded.imageUploadId, mealType: mealTypeForTime(new Date()) });
            }
            return;
          }
          case "CREATE_ANALYSIS_JOB": {
            trackEvent("analysis_started", "analyzing", { source: "meal_photo" });
            const created = await apiClient.createAnalysisJob({
              imageUploadId: activeCommand.imageUploadId,
              profileId,
              mealType: activeCommand.mealType
            });
            if (isCurrent()) {
              dispatch({ type: "ANALYSIS_JOB_CREATED", analysisJobId: created.analysisJobId });
            }
            return;
          }
          case "FETCH_ANALYSIS_JOB": {
            const job = await apiClient.getAnalysisJob(activeCommand.jobId);
            if (isCurrent()) {
              if ((job.status === "completed" || job.status === "needs_clarification") && job.result) {
                trackEvent("analysis_completed", "analyzing", { status: job.status });
              }
              dispatch({ type: "ANALYSIS_JOB_LOADED", job });
            }
            return;
          }
          case "SUBMIT_CLARIFICATION": {
            const clarified = await apiClient.submitClarification({
              jobId: activeCommand.jobId,
              questionKey: activeCommand.questionKey,
              value: activeCommand.value
            });
            if (isCurrent()) {
              trackEvent("clarification_answered", "clarifying");
              dispatch({ type: "CLARIFICATION_SUBMITTED", analysis: clarified.result, rangeNarrowing: clarified.rangeNarrowing });
            }
            return;
          }
          case "SAVE_MEAL": {
            const impact = await apiClient.saveMealLog({
              analysisJobId: activeCommand.analysisJobId,
              resultId: activeCommand.resultId,
              clarificationValue: activeCommand.clarificationValue,
              nutritionOverride: activeCommand.nutritionOverride,
              profileId,
              loggedOn: todayIso()
            });
            if (isCurrent()) {
              trackEvent("meal_saved", "review");
              setCoachDashboard((current) => mergeSavedMealDashboard(current, impact));
              dispatch({ type: "MEAL_SAVED", impact });
            }
            return;
          }
        }
      } catch (error) {
        if (!isCurrent()) {
          return;
        }
        if (["CREATE_ANALYSIS_JOB", "FETCH_ANALYSIS_JOB"].includes(activeCommand.type)) {
          trackEvent("analysis_failed", "analyzing", {
            stage: activeCommand.type.toLowerCase(),
            code: error instanceof ApiClientError ? error.code : "unknown_error"
          });
        }
        dispatch({
          type: "COMMAND_FAILED",
          command: activeCommand,
          message: error instanceof ApiClientError ? error.userMessage : "요청 중 문제가 생겼어요. 다시 시도해 주세요.",
          code: error instanceof ApiClientError ? error.code : "unknown_error",
          kind: error instanceof ApiClientError ? error.kind : "unknown",
          retryable: error instanceof ApiClientError ? error.retryable : true,
          status: error instanceof ApiClientError ? error.status : undefined
        });
      }
    }

    void runCommand(command);
  }, [apiClient, profileId, state.pendingCommand, trackEvent, healthConsentAccepted]);

  useEffect(() => {
    if (state.screen === "saved" && profileId) {
      void refreshCoachData(profileId);
    }
  }, [profileId, state.screen]);

  async function submitOnboarding(input: OnboardingRequest): Promise<void> {
    if (!healthConsentAccepted || ageRestricted) return;
    trackEvent("onboarding_started", "onboarding");
    setOnboardingStatus("loading");
    setOnboardingError(undefined);
    try {
      const created = await apiClient.createOnboarding(input);
      trackEvent(
        "onboarding_completed",
        "onboarding",
        undefined,
        created.profileId
      );
      setOnboardingResult(created);
      setOnboardingStatus("success");
    } catch (error) {
      setOnboardingStatus("error");
      setOnboardingError(onboardingFlowErrorFromUnknown(error));
      if (error instanceof ApiClientError && error.status === 403 && error.code === "age_restricted") {
        setAgeRestricted(true);
      }
    }
  }

  function continueFromOnboarding(target: NutritionTarget): void {
    if (ageRestricted) return;
    dispatch({ type: "APPLY_NUTRITION_TARGET", target });
    if (onboardingResult) {
      setProfileId(onboardingResult.profileId);
      void refreshCoachData(onboardingResult.profileId);
    }
    setAppScreen("today");
  }

  async function refreshCoachData(activeProfileId: string): Promise<ProfileRefreshResult> {
    if (!privacyAccess.current.health) return "failed";
    setCoachStatus("loading");
    setCoachError(undefined);
    try {
      const [dashboard, progressSummary, report, existingPlan, history] = await Promise.all([
        apiClient.getCoachDashboard(activeProfileId, todayIso()),
        apiClient.getProgress(activeProfileId),
        apiClient.getWeeklyCoach(activeProfileId),
        apiClient.getWorkoutPlan(activeProfileId).catch((error: unknown) => {
          if (error instanceof ApiClientError && error.status === 404) {
            return undefined;
          }
          throw error;
        }),
        apiClient.getWorkoutHistory(activeProfileId)
      ]);
      setCoachDashboard(dashboard);
      setProgress(progressSummary);
      setLatestBodyCheckIn(progressSummary.bodyCheckIns.at(-1));
      setWeeklyCoach(report);
      setWorkoutPlan(existingPlan);
      setWorkoutHistory(history);
      setWorkoutRefreshPending(false);
      setCoachStatus("success");
      return "ok";
    } catch (error) {
      setCoachStatus("error");
      setCoachError(onboardingFlowErrorFromUnknown(error));
      if (error instanceof ApiClientError && error.status === 403 && error.code === "age_restricted") {
        setAgeRestricted(true);
        setSessionRestoreError(undefined);
        setCoachError({ ...onboardingFlowErrorFromUnknown(error), retryable: false });
        return "age_restricted";
      }
      if (error instanceof ApiClientError && error.status === 404 && error.code === "profile_not_found") {
        return "not_found";
      }
      return "failed";
    }
  }

  async function retrySessionRestore(): Promise<void> {
    if (ageRestricted) return;
    setSessionReady(false);
    setSessionRestoreAttempt((attempt) => attempt + 1);
  }

  async function generatePlan(activeProfileId = profileId): Promise<void> {
    if (!activeProfileId) {
      return;
    }
    setCoachStatus("loading");
    setCoachError(undefined);
    try {
      const created = await apiClient.generateWorkoutPlan(activeProfileId);
      setWorkoutPlan(created);
      setCoachStatus("success");
      await refreshCoachData(activeProfileId);
    } catch (error) {
      setCoachStatus("error");
      setCoachError(onboardingFlowErrorFromUnknown(error));
    }
  }

  async function completeWorkout(input: Omit<WorkoutSessionInput, "performedOn">): Promise<boolean> {
    if (!profileId || ageRestricted || workoutRefreshPending || workoutSaveInFlight.current || coachStatus === "loading") {
      return false;
    }
    workoutSaveInFlight.current = true;
    setCoachStatus("loading");
    setCoachError(undefined);
    try {
      let savedSessionId: string;
      try {
        const saved = await apiClient.logWorkoutSession(profileId, { ...input, performedOn: todayIso() });
        savedSessionId = saved.id;
      } catch (error) {
        setCoachStatus("error");
        setCoachError({ ...onboardingFlowErrorFromUnknown(error), title: "운동 기록을 저장하지 못했어요" });
        if (error instanceof ApiClientError && error.status === 403 && error.code === "age_restricted") setAgeRestricted(true);
        return false;
      }
      setSavedWorkoutSessionId(savedSessionId);
      setWorkoutRefreshPending(true);
      trackEvent("workout_completed", "training");
      await refreshSavedWorkout(profileId);
      return true;
    } finally {
      workoutSaveInFlight.current = false;
    }
  }

  async function refreshSavedWorkout(activeProfileId = profileId): Promise<void> {
    if (!activeProfileId) return;
    let result: ProfileRefreshResult = "failed";
    try {
      result = await refreshCoachData(activeProfileId);
    } catch {
      setCoachStatus("error");
    }
    if (result !== "ok" && result !== "age_restricted") {
      setCoachError({
        title: "운동 기록은 저장됐어요",
        message: "저장은 완료됐지만 최신 기록을 불러오지 못했어요. 다시 저장하지 말고 저장된 기록을 다시 불러와 주세요.",
        code: "workout_saved_refresh_failed", kind: "server", retryable: false
      });
    }
  }

  async function repeatMeal(mealLogId: string): Promise<void> {
    if (!profileId || coachStatus === "loading") {
      return;
    }
    setCoachStatus("loading");
    setCoachError(undefined);
    try {
      await apiClient.repeatMealLog(profileId, mealLogId, todayIso());
      await refreshCoachData(profileId);
    } catch (error) {
      setCoachStatus("error");
      setCoachError(onboardingFlowErrorFromUnknown(error));
    }
  }

  function confirmDeleteMeal(mealLogId: string, mealName: string): void {
    if (!profileId || coachStatus === "loading") {
      return;
    }
    if (Platform.OS === "web") {
      const confirmInBrowser = (globalThis as { confirm?: (message: string) => boolean }).confirm;
      if (confirmInBrowser?.(`${mealName} 기록을 오늘 섭취량에서 제외할까요?`)) {
        void deleteMeal(mealLogId);
      }
      return;
    }
    Alert.alert("식사 기록을 삭제할까요?", `${mealName} 기록을 오늘 섭취량에서 제외해요.`, [
      { text: "취소", style: "cancel" },
      {
        text: "삭제",
        style: "destructive",
        onPress: () => {
          void deleteMeal(mealLogId);
        }
      }
    ]);
  }

  async function deleteMeal(mealLogId: string): Promise<void> {
    if (!profileId) {
      return;
    }
    setCoachStatus("loading");
    setCoachError(undefined);
    try {
      await apiClient.deleteMealLog(profileId, mealLogId);
      await refreshCoachData(profileId);
    } catch (error) {
      setCoachStatus("error");
      setCoachError(onboardingFlowErrorFromUnknown(error));
    }
  }

  async function logWeight(weightKg: number): Promise<void> {
    if (!profileId) {
      return;
    }
    setCoachStatus("loading");
    try {
      await apiClient.logWeight(profileId, { loggedOn: todayIso(), weightKg });
      await refreshCoachData(profileId);
    } catch (error) {
      setCoachStatus("error");
      setCoachError(onboardingFlowErrorFromUnknown(error));
    }
  }

  async function logWellness(input: { energy: number; sleepQuality: number; soreness: number }): Promise<void> {
    if (!profileId) {
      return;
    }
    setCoachStatus("loading");
    try {
      await apiClient.logWellness(profileId, { loggedOn: todayIso(), ...input });
      await refreshCoachData(profileId);
    } catch (error) {
      setCoachStatus("error");
      setCoachError(onboardingFlowErrorFromUnknown(error));
    }
  }

  async function startScanFromCamera(): Promise<void> {
    setMealPhotoSource("camera");
  }

  async function startScanFromLibrary(): Promise<void> {
    setMealPhotoSource("library");
  }

  async function acceptMealPhotoSharing(): Promise<void> {
    if (!mealPhotoSource || mealPhotoPickerInFlight.current || !privacyAccess.current.active || !privacyAccess.current.health) return;
    mealPhotoPickerInFlight.current = true;
    setMealPhotoPickerBusy(true);
    try {
      const result = await (mealPhotoSource === "camera" ? captureMealImageWithCamera() : pickMealImageFromLibrary());
      if (privacyAccess.current.active && privacyAccess.current.health) handleMealImageResult(result);
    } catch (error) {
      if (privacyAccess.current.active) showImagePickerError(error);
    } finally {
      mealPhotoPickerInFlight.current = false;
      if (privacyAccess.current.active) {
        setMealPhotoSource(undefined);
        setMealPhotoPickerBusy(false);
      }
    }
  }

  async function startBodyCheckInFromCamera(consentToAiAnalysis: true, view: BodyCheckIn["view"]): Promise<void> {
    try {
      await handleBodyImageResult(await captureMealImageWithCamera(), consentToAiAnalysis, view);
    } catch (error) {
      showImagePickerError(error);
    }
  }

  async function startBodyCheckInFromLibrary(consentToAiAnalysis: true, view: BodyCheckIn["view"]): Promise<void> {
    try {
      await handleBodyImageResult(await pickMealImageFromLibrary(), consentToAiAnalysis, view);
    } catch (error) {
      showImagePickerError(error);
    }
  }

  async function handleBodyImageResult(result: MealImagePickerResult, consentToAiAnalysis: true, view: BodyCheckIn["view"]): Promise<void> {
    if (result.status !== "selected") {
      if (result.status !== "cancelled") {
        handleMealImageResult(result);
      }
      return;
    }
    if (!profileId) {
      return;
    }
    setCoachStatus("loading");
    setCoachError(undefined);
    try {
      const uploaded = await uploadImageToStorage({ type: "UPLOAD_IMAGE", requestId: 1, ...result.image }, apiClient);
      const checkIn = await apiClient.createBodyCheckIn(profileId, {
        capturedOn: todayIso(),
        imageUploadId: uploaded.imageUploadId,
        view,
        consentToAiAnalysis
      });
      setLatestBodyCheckIn(checkIn);
      await refreshCoachData(profileId);
    } catch (error) {
      setCoachStatus("error");
      setCoachError(onboardingFlowErrorFromUnknown(error));
    }
  }

  async function signOut(): Promise<void> {
    privacyAccess.current.analytics = false;
    setAnalyticsSuspended(true);
    await analyticsClient.clearSession().catch(() => undefined);
    if (!privacyAccess.current.active) return;
    const signedOut = await auth.signOut();
    if (!signedOut) {
      setSessionRestoreError("로그아웃하지 못했어요. 연결을 확인하고 다시 시도해 주세요.");
    }
  }

  async function deleteAppData(): Promise<void> {
    if (!profileId || deletionStatus === "loading") {
      return;
    }
    setDeletionStatus("loading");
    setDeletionError(undefined);
    privacyAccess.current.analytics = false;
    setAnalyticsSuspended(true);
    try {
      await analyticsClient.clearSession().catch(() => undefined);
      if (!privacyAccess.current.active) return;
      await apiClient.deleteProfile(profileId);
    } catch (error) {
      if (!privacyAccess.current.active) return;
      setDeletionStatus("error");
      setDeletionError(error instanceof ApiClientError ? error.userMessage : "앱 데이터를 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.");
      return;
    }
    if (!privacyAccess.current.active) return;
    // A confirmed deletion stays authoritative even if device storage cannot be cleared.
    deletedProfileId.current = profileId;
    privacyAccess.current.health = false;
    privacyRequest.current += 1;
    apiClient.clearPrivacyConsent();
    setPrivacyConsent(undefined);
    setProfileId(undefined);
    setCoachDashboard(undefined);
    setWorkoutPlan(undefined);
    setWorkoutHistory(undefined);
    setProgress(undefined);
    setWeeklyCoach(undefined);
    setLatestBodyCheckIn(undefined);
    setOnboardingResult(undefined);
    setAppScreen("onboarding");
    setDeletionStatus("success");
    await clearProfileId(scope).catch(() => undefined);
    if (!privacyAccess.current.active) return;
    if (auth.enabled) await auth.signOut().catch(() => false);
    else setPrivacyAttempt((value) => value + 1);
  }

  async function deleteAccount(): Promise<void> {
    if (!auth.session || deletionStatus === "loading" || accountDeleted) return;
    setDeletionStatus("loading");
    setDeletionError(undefined);
    let appleAuthorizationCode: string | undefined;
    if (Platform.OS === "ios" && usesAppleSignIn(auth.session)) {
      // Apple requires revoking the Sign in with Apple grant, so confirm with Apple first.
      let code: string;
      try {
        code = await requestAppleAuthorizationCode();
      } catch {
        if (!privacyAccess.current.active) return;
        setDeletionStatus("error");
        setDeletionError("Apple 확인을 완료하지 못했어요. 잠시 후 계정 탈퇴를 다시 시도해 주세요.");
        return;
      }
      if (!privacyAccess.current.active) return;
      if (code === "cancelled") {
        setDeletionStatus("idle");
        setDeletionError("Apple 확인을 취소해서 계정 탈퇴를 진행하지 않았어요.");
        return;
      }
      appleAuthorizationCode = code;
    }
    privacyAccess.current.analytics = false;
    setAnalyticsSuspended(true);
    let result: Awaited<ReturnType<typeof apiClient.deleteAccount>>;
    try {
      await analyticsClient.clearSession().catch(() => undefined);
      if (!privacyAccess.current.active) return;
      result = await apiClient.deleteAccount({ appleAuthorizationCode });
    } catch (error) {
      if (!privacyAccess.current.active) return;
      setDeletionStatus("error");
      setDeletionError(error instanceof ApiClientError ? error.userMessage : "계정 삭제를 완료하지 못했어요. 잠시 후 다시 시도해 주세요.");
      if (error instanceof ApiClientError && error.code === "account_deletion_in_progress") setAccountDeletionPending(true);
      return;
    }
    if (!privacyAccess.current.active) return;
    privacyAccess.current.health = false;
    privacyRequest.current += 1;
    apiClient.clearPrivacyConsent();
    setPrivacyConsent(undefined);
    if (result.status === "pending") {
      setAccountDeletionPending(true);
      setDeletionStatus("idle");
      setDeletionError("계정 삭제 요청이 접수됐어요. 처리가 끝날 때까지 새 기록은 작성할 수 없어요. 잠시 후 삭제 상태를 다시 확인해 주세요.");
      return;
    }
    setAccountDeleted(true);
    setAccountDeletionPending(true);
    setDeletionStatus("success");
    dismissWebAccountDeletionIntent();
    await clearProfileId(scope).catch(() => undefined);
    if (!privacyAccess.current.active) return;
    await auth.signOut().catch(() => false);
  }

  function leavePrivacy(): void {
    dismissWebAccountDeletionIntent();
    if (accountDeletionIntent) {
      setAccountDeletionIntent(false);
      setSessionReady(false);
      setSessionRestoreAttempt((value) => value + 1);
    }
    setAppScreen(profileId ? "today" : "onboarding");
  }

  function handleMealImageResult(result: MealImagePickerResult): void {
    switch (result.status) {
      case "selected":
        trackEvent("meal_photo_selected", "today", {
          content_type: result.image.contentType,
          byte_size: result.image.byteSize
        });
        dispatch({ type: "START_SCAN", image: result.image });
        return;
      case "permission_denied":
        Alert.alert("사진 권한이 필요해요", "식사 사진을 촬영하거나 선택하려면 권한을 허용해 주세요.");
        return;
      case "camera_unavailable":
        Alert.alert("카메라를 사용할 수 없어요", "시뮬레이터나 브라우저에서는 사진첩 선택으로 테스트해 주세요.");
        return;
      case "unsupported_type":
        Alert.alert("지원하지 않는 이미지예요", "JPG, PNG, WebP 형식의 음식 사진을 선택해 주세요.");
        return;
      case "too_large":
        Alert.alert("사진을 줄이지 못했어요", "다른 사진을 선택하거나 카메라에서 다시 촬영해 주세요.");
        return;
      case "read_failed":
        Alert.alert("사진을 불러오지 못했어요", "다른 사진으로 다시 시도해 주세요.");
        return;
      case "cancelled":
        return;
    }
  }

  const waitingForDashboard = !ageRestricted && appScreen !== "safety" && !accountDeleted && shouldWaitForInitialDashboard({
    profileId,
    hasDashboard: Boolean(coachDashboard),
    status: coachStatus
  });

  if (!auth.ready) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="dark" />
        <View style={styles.sessionLoading} accessibilityLabel="프로필 불러오는 중">
          <ActivityIndicator color={colors.leaf} />
          <Text style={styles.sessionLoadingText}>오늘의 기록을 불러오고 있어요</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (auth.enabled && !auth.session) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="dark" />
        <LoginScreen
          configured={auth.configured}
          loading={auth.loading}
          error={auth.error}
          onKakaoLogin={() => void auth.signInWithKakao()}
          onAppleLogin={auth.appleAvailable ? () => void auth.signInWithApple() : undefined}
          onEmailLogin={auth.signInWithEmail}
        />
      </SafeAreaView>
    );
  }

  if (accountDeleted) {
    return <SafeAreaView style={styles.safeArea}><View style={styles.sessionLoading}>
      <Text style={styles.sessionErrorTitle}>계정 삭제가 완료됐어요</Text>
      <Text style={styles.sessionLoadingText}>로그인 계정과 연결된 앱 기록을 삭제했어요.</Text>
      <TouchableOpacity style={styles.sessionRetryButton} onPress={() => void auth.signOut()} accessibilityRole="button"><Text style={styles.sessionRetryText}>로그인 화면으로</Text></TouchableOpacity>
      {auth.error ? <Text style={styles.sessionLoadingText}>{auth.error}</Text> : null}
    </View></SafeAreaView>;
  }

  if (appScreen === "safety") {
    return <SafeAreaView style={styles.safeArea}><StatusBar style="dark" /><View style={styles.content}>
      <SafetyPrivacyScreen
        onBack={accountDeletionPending || deletionStatus === "loading" ? undefined : leavePrivacy}
        onSignOut={auth.enabled && deletionStatus !== "loading" ? () => void signOut() : undefined}
        onDeleteData={() => void deleteAppData()}
        onDeleteAccount={auth.enabled ? () => void deleteAccount() : undefined}
        hasProfile={Boolean(profileId)}
        accountDeletionPending={accountDeletionPending}
        deletionStatus={deletionStatus}
        deletionError={deletionError}
        analyticsEnabled={analyticsAllowed}
        canChangeAnalytics={healthConsentAccepted && !accountDeletionPending}
        consentStatus={privacyStatus}
        consentError={privacyError}
        onChangeAnalytics={(enabled) => void savePrivacyConsent(enabled)}
        onRevokeHealth={() => void savePrivacyConsent(false, false)}
        onRetryConsent={retryPrivacyConsent}
        bodyPhotoEnabled={bodyPhotoEnabled}
      />
    </View></SafeAreaView>;
  }

  if (!healthConsentAccepted) {
    return <SafeAreaView style={styles.safeArea}><StatusBar style="dark" />
      <PrivacyConsentScreen key={privacyConsent?.policyVersion ?? "pending"}
        policyVersion={privacyConsent?.policyVersion} status={privacyStatus} error={privacyError}
        onSubmit={(analyticsConsent) => void savePrivacyConsent(analyticsConsent)}
        onRetry={retryPrivacyConsent}
        onManage={() => setAppScreen("safety")}
        bodyPhotoEnabled={bodyPhotoEnabled}
        onSignOut={auth.enabled ? () => void signOut() : undefined} />
    </SafeAreaView>;
  }

  if (!sessionReady || waitingForDashboard) {
    return <SafeAreaView style={styles.safeArea}><StatusBar style="dark" />
      <View style={styles.sessionLoading} accessibilityLabel="프로필 불러오는 중">
        <ActivityIndicator color={colors.leaf} /><Text style={styles.sessionLoadingText}>오늘의 기록을 불러오고 있어요</Text>
        <TouchableOpacity style={styles.sessionSignOutButton} onPress={() => setAppScreen("safety")} accessibilityRole="button"><Text style={styles.sessionSignOutText}>개인정보와 계정 관리</Text></TouchableOpacity>
      </View></SafeAreaView>;
  }

  if (ageRestricted) {
    return <SafeAreaView style={styles.safeArea}><StatusBar style="dark" /><View style={styles.sessionLoading} accessibilityLabel="연령 기준에 따른 이용 제한">
      <Text style={styles.sessionErrorTitle}>만 18세 이상만 이용할 수 있어요</Text>
      <Text style={styles.sessionLoadingText}>현재 계정의 프로필이 연령 기준에 맞지 않아 기록 기능을 이용할 수 없어요. 개인정보 확인과 기록·계정 삭제, 로그아웃은 계속 이용할 수 있어요.</Text>
      <View style={styles.sessionActions}>
        <TouchableOpacity style={styles.sessionRetryButton} onPress={() => setAppScreen("safety")} accessibilityRole="button"><Text style={styles.sessionRetryText}>개인정보와 계정 관리</Text></TouchableOpacity>
        {auth.enabled ? <TouchableOpacity style={styles.sessionSignOutButton} onPress={() => void signOut()} accessibilityRole="button"><Text style={styles.sessionSignOutText}>로그아웃</Text></TouchableOpacity> : null}
      </View>
      {sessionRestoreError || auth.error ? <Text style={styles.sessionLoadingText} accessibilityRole="alert">{sessionRestoreError ?? auth.error}</Text> : null}
    </View></SafeAreaView>;
  }

  if (sessionRestoreError) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="dark" />
        <View style={styles.sessionLoading} accessibilityLabel="프로필 연결 재시도">
          <Text style={styles.sessionErrorTitle}>기록을 잠시 불러오지 못했어요</Text>
          <Text style={styles.sessionLoadingText}>{sessionRestoreError}</Text>
          <View style={styles.sessionActions}>
            <TouchableOpacity style={styles.sessionRetryButton} onPress={() => void retrySessionRestore()} accessibilityRole="button">
              <Text style={styles.sessionRetryText}>다시 불러오기</Text>
            </TouchableOpacity>
            {auth.enabled ? (
              <TouchableOpacity style={styles.sessionSignOutButton} onPress={() => void signOut()} accessibilityRole="button">
                <Text style={styles.sessionSignOutText}>로그아웃</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      </SafeAreaView>
    );
  }

  if (profileId && !coachDashboard && coachStatus === "error") {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="dark" />
        <View style={styles.sessionLoading} accessibilityLabel="프로필 연결 재시도">
          <Text style={styles.sessionErrorTitle}>기록을 잠시 불러오지 못했어요</Text>
          <Text style={styles.sessionLoadingText}>프로필은 기기에 안전하게 남아 있어요. 연결을 확인하고 다시 시도해 주세요.</Text>
          <View style={styles.sessionActions}>
            <TouchableOpacity style={styles.sessionRetryButton} onPress={() => void retrySessionRestore()} accessibilityRole="button">
              <Text style={styles.sessionRetryText}>다시 불러오기</Text>
            </TouchableOpacity>
            {auth.enabled ? (
              <TouchableOpacity style={styles.sessionSignOutButton} onPress={() => void signOut()} accessibilityRole="button">
                <Text style={styles.sessionSignOutText}>로그아웃</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      </SafeAreaView>
    );
  }

  if (mealPhotoSource) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="dark" />
        <MealPhotoConsentScreen busy={mealPhotoPickerBusy}
          onAccept={() => void acceptMealPhotoSharing()}
          onCancel={() => { if (!mealPhotoPickerInFlight.current) setMealPhotoSource(undefined); }} />
      </SafeAreaView>
    );
  }

  const quietMainScreen = state.screen === "today" && (appScreen === "today" || appScreen === "training" || appScreen === "progress");
  return (
    <SafeAreaView style={[styles.safeArea, quietMainScreen && styles.quietSafeArea]}>
      <StatusBar style="dark" />
      <View style={styles.content}>
      {state.screen === "today" && appScreen === "onboarding" ? (
        <View style={{ flex: 1 }}>
        <OnboardingScreen
          status={onboardingStatus}
          error={onboardingError}
          target={onboardingResult?.target}
          warnings={onboardingResult?.warnings ?? []}
          onSubmit={(input) => {
            void submitOnboarding(input);
          }}
          onContinue={() => {
            if (onboardingResult) {
              continueFromOnboarding(onboardingResult.target);
            }
          }}
        />
        <TouchableOpacity style={styles.sessionSignOutButton} onPress={() => setAppScreen("safety")} accessibilityRole="button"><Text style={styles.sessionSignOutText}>개인정보와 계정 관리</Text></TouchableOpacity>
        </View>
      ) : null}
      {state.screen === "today" && appScreen === "plan" ? (
        <PlanScreen
          onBack={() => setAppScreen("today")}
          configured={(billingStatus?.checkoutAvailable ?? false) && proPackages.length > 0}
          entitled={billingStatus?.entitled ?? false}
          periodEnd={billingStatus?.currentPeriodEnd}
          packages={proPackages}
          loading={billingLoading}
          busy={purchaseBusy}
          error={billingError}
          notice={purchaseNotice}
          statusMessage={billingStatus?.message}
          dailyAnalysisLimit={billingStatus?.dailyAnalysisLimit}
          dailyAnalysesUsed={billingStatus?.dailyAnalysesUsed}
          onPurchase={(packageId) => void startProPurchase(packageId)}
          onRestore={purchaseUserId && storePurchasesSupported() ? () => void restoreProPurchase() : undefined}
        />
      ) : null}
      {state.screen === "today" && appScreen === "today" ? (
        <TodayDashboardScreen
          dashboard={state.dashboard}
          coachDashboard={coachDashboard}
          onCaptureMeal={() => {
            void startScanFromCamera();
          }}
          onPickMeal={() => {
            void startScanFromLibrary();
          }}
          onOpenSafety={() => setAppScreen("safety")}
          onOpenPlan={proPlanOffered() ? () => setAppScreen("plan") : undefined}
          status={coachStatus}
          error={coachError}
          onRepeatMeal={(mealLogId) => void repeatMeal(mealLogId)}
          onDeleteMeal={confirmDeleteMeal}
        />
      ) : null}
      {profileId ? (
        <View style={{ flex: 1, display: state.screen === "today" && appScreen === "training" ? "flex" : "none" }}>
          <TrainingScreen key={profileId} visible={state.screen === "today" && appScreen === "training"} dashboard={coachDashboard} plan={workoutPlan} history={workoutHistory} refreshPending={Boolean(savedWorkoutSessionId && workoutRefreshPending)} status={coachStatus} error={coachError} onRefresh={() => void refreshSavedWorkout()} onGenerate={() => void generatePlan()} onStart={() => trackEvent("workout_started", "training")} onComplete={completeWorkout} />
        </View>
      ) : null}
      {state.screen === "today" && appScreen === "progress" ? (
        <ProgressScreen
          progress={progress}
          latestBodyCheckIn={latestBodyCheckIn}
          status={coachStatus}
          error={coachError}
          bodyPhotoEnabled={bodyPhotoEnabled}
          onOpenSafety={() => setAppScreen("safety")}
          onLogWeight={(weightKg) => void logWeight(weightKg)}
          onLogWellness={(input) => void logWellness(input)}
          onCaptureBody={(consent, view) => void startBodyCheckInFromCamera(consent, view)}
          onPickBody={(consent, view) => void startBodyCheckInFromLibrary(consent, view)}
        />
      ) : null}
      {state.screen === "today" && appScreen === "coach" ? <WeeklyCoachScreen report={weeklyCoach} status={coachStatus} error={coachError} /> : null}
      {state.screen === "analyzing" ? (
        <AnalyzeEvidenceScreen
          analysis={state.analysis}
          photoSource={photoSource}
          status={state.status}
          error={state.error}
          onClarify={() => dispatch({ type: "OPEN_CLARIFICATION" })}
          onRetry={() => dispatch({ type: "RETRY_LAST" })}
          onCancel={() => dispatch({ type: "RETURN_DASHBOARD" })}
          onOpenPlan={proPlanOffered() ? () => {
            dispatch({ type: "RETURN_DASHBOARD" });
            setAppScreen("plan");
          } : undefined}
        />
      ) : null}
      {state.screen === "clarifying" && state.analysis ? (
        <ClarificationScreen
          analysis={state.analysis}
          photoSource={photoSource}
          narrowing={state.rangeNarrowing}
          selectedValue={state.selectedValue}
          status={state.status}
          error={state.error}
          onSelect={(value) => dispatch({ type: "CHOOSE_CLARIFICATION", value })}
          onSkip={() => dispatch({ type: "SKIP_CLARIFICATION" })}
          onRetry={() => dispatch({ type: "RETRY_LAST" })}
        />
      ) : null}
      {state.screen === "review" && state.analysis ? (
        <ReviewResultScreen
          analysis={state.analysis}
          photoSource={photoSource}
          narrowing={state.rangeNarrowing}
          status={state.status}
          error={state.error}
          onEdit={() => dispatch({ type: "EDIT_RESULT" })}
          onApplyManualAdjustment={(override) => dispatch({ type: "APPLY_MANUAL_ADJUSTMENT", override })}
          onReturnHome={() => {
            dispatch({ type: "RETURN_DASHBOARD" });
            if (profileId) void refreshCoachData(profileId);
          }}
          onSave={() => dispatch({ type: "SAVE_MEAL" })}
          onRetry={() => dispatch({ type: "RETRY_LAST" })}
        />
      ) : null}
      {state.screen === "saved" && state.analysis && state.impact ? (
        <SavedImpactScreen analysis={state.analysis} photoSource={photoSource} impact={state.impact} onDone={() => dispatch({ type: "RETURN_DASHBOARD" })} />
      ) : null}
      </View>
      {state.screen === "today" && (appScreen === "today" || appScreen === "training" || appScreen === "progress" || appScreen === "coach") ? (
        <AppBottomNav
          activeTab={appScreen}
          onSelect={(tab) => setAppScreen(tab)}
          onScan={() => {
            void startScanFromCamera();
          }}
        />
      ) : null}
    </SafeAreaView>
  );
}

function todayIso(): string {
  const now = new Date();
  const localTime = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return localTime.toISOString().slice(0, 10);
}

function showImagePickerError(error: unknown): void {
  if (error instanceof ApiClientError) {
    Alert.alert("사진을 불러오지 못했어요", error.userMessage);
    return;
  }
  Alert.alert("사진을 불러오지 못했어요", "다른 사진으로 다시 시도해 주세요.");
}

const styles = StyleSheet.create({
  quietSafeArea: { backgroundColor: colors.surface },
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvasWarm
  },
  content: { flex: 1 },
  sessionLoading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12
  },
  sessionLoadingText: {
    color: colors.muted,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 21,
    maxWidth: 280,
    textAlign: "center"
  },
  sessionErrorTitle: {
    color: colors.ink,
    fontSize: 20,
    fontWeight: "800"
  },
  sessionActions: {
    gap: 10,
    alignItems: "center"
  },
  sessionRetryButton: {
    minHeight: 48,
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    backgroundColor: colors.leaf
  },
  sessionRetryText: {
    color: colors.surface,
    fontSize: 15,
    fontWeight: "800"
  },
  sessionSignOutButton: {
    minHeight: 44,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center"
  },
  sessionSignOutText: {
    color: colors.muted,
    fontSize: 14,
    fontWeight: "800"
  }
});
