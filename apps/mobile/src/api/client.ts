import type {
  ApiErrorDetail,
  ClientErrorKind,
  ApiAnalysisJobCreateResponse,
  ApiAnalysisJobResponse,
  ApiClarificationResponse,
  ApiDashboardTodayResponse,
  ApiImageUploadPresignResponse,
  ApiImageUploadResponse,
  ApiMealLogDeleteResult,
  ApiMealLogHistory,
  ApiAuthenticatedProfileResponse,
  ApiOnboardingResponse,
  PrivacyConsentStatus,
  OnboardingRequest,
  ApiSavedImpactResponse,
  ApiBodyCheckIn,
  ApiCoachDashboard,
  ApiProgressSummary,
  ApiProfileDeletionResult,
  ApiWeightLog,
  ApiWeeklyCoachReport,
  ApiWellnessCheckIn,
  ApiWorkoutPlan,
  ApiWorkoutHistory,
  ApiWorkoutSession,
  ImageContentType,
  ChatStreamEvent,
  MealType
} from "@cal-ai/shared";
import {
  mapApiAnalysisJob,
  mapApiClarificationResponse,
  mapApiDashboardToday,
  mapApiImageUploadPresign,
  mapApiImageUpload,
  mapApiMealLogDeleteResult,
  mapApiMealLogHistory,
  mapApiAuthenticatedProfile,
  mapApiPrivacyConsent,
  mapApiOnboardingResponse,
  mapApiSavedImpactResponse,
  mapApiBodyCheckIn,
  mapApiCoachDashboard,
  mapApiProgress,
  mapApiProfileDeletionResult,
  mapApiWeightLog,
  mapApiWeeklyCoach,
  mapApiWellness,
  mapApiWorkoutPlan,
  mapApiWorkoutHistory,
  mapApiWorkoutSession,
  toApi,
  type AnalysisJobViewModel,
  type DashboardTodayResponse,
  type ImageUploadPresignViewModel,
  type ImageUploadViewModel,
  type MealLogDeleteResult,
  type MealLogHistory,
  type AuthenticatedProfile,
  type OnboardingResponse,
  type RangeNarrowingResult,
  type SavedImpactViewModel,
  type AnalysisResult,
  type BodyCheckIn,
  type CoachDashboard,
  type ProgressSummary,
  type ProfileDeletionResult,
  type MealNutritionOverride,
  type WeightLog,
  type WeeklyCoachReport,
  type WellnessCheckIn,
  type WorkoutPlan,
  type WorkoutPlanOptions,
  type WorkoutSessionInput,
  type WorkoutHistory,
  type WorkoutSession
} from "@cal-ai/shared";
import { readChatStream, type ChatStreamResult, type StreamFetch, type StreamResponse } from "./chatStream";
import { getApiBaseUrl } from "./config";
import { createFeatureApi, type ApiMethod, type FeatureApi } from "./features";

/** Asked for on every request, because a sign-in token is replaced about once an hour. */
export type AccessToken = string | (() => Promise<string | undefined>);

export async function readAccessToken(source?: AccessToken): Promise<string | undefined> {
  return typeof source === "function" ? source() : source;
}

const API_ERROR_KINDS: ApiErrorDetail["kind"][] = ["provider", "validation", "not_found", "server", "unknown"];

export class ApiClientError extends Error {
  readonly status?: number;
  readonly code: string;
  readonly kind: ClientErrorKind;
  readonly retryable: boolean;
  readonly userMessage: string;

  constructor({
    message,
    status,
    code = "api_request_failed",
    kind = "http",
    retryable = false
  }: {
    message: string;
    status?: number;
    code?: string;
    kind?: ClientErrorKind;
    retryable?: boolean;
  }) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.kind = kind;
    this.retryable = retryable;
    this.userMessage = message;
  }
}

export interface BillingStatus {
  plan: string;
  status: string;
  checkoutAvailable: boolean;
  provider?: string;
  message: string;
  entitled: boolean;
  currentPeriodEnd?: string;
  /** Free photo analyses per Korean day; undefined when not limited (Pro, or checkout not open). */
  dailyAnalysisLimit?: number;
  dailyAnalysesUsed: number;
}

export interface CalAiApiClient extends FeatureApi {
  getPrivacyConsent(): Promise<PrivacyConsentStatus>;
  updatePrivacyConsent(input: { policyVersion: string; healthDataConsent: boolean; analyticsConsent: boolean }): Promise<PrivacyConsentStatus>;
  clearPrivacyConsent(): void;
  assertHealthConsent(): void;
  getTodayDashboard(): Promise<DashboardTodayResponse>;
  getAuthenticatedProfile(): Promise<AuthenticatedProfile>;
  createOnboarding(input: OnboardingRequest): Promise<OnboardingResponse>;
  uploadImage(input: { localAssetId: string; fileName: string; contentType: ImageContentType; byteSize: number; simulateFailure?: boolean }): Promise<ImageUploadViewModel>;
  presignImageUpload(input: { localAssetId: string; fileName: string; contentType: ImageContentType; byteSize: number }): Promise<ImageUploadPresignViewModel>;
  completeImageUpload(input: {
    imageUploadId: string;
    objectKey: string;
    localAssetId?: string;
    fileName: string;
    contentType: ImageContentType;
    byteSize: number;
    etag?: string;
  }): Promise<ImageUploadViewModel>;
  createAnalysisJob(input: { imageUploadId: string; profileId?: string; mealType: MealType; optionalNote?: string }): Promise<{ analysisJobId: string; status: "queued" }>;
  getAnalysisJob(jobId: string): Promise<AnalysisJobViewModel>;
  submitClarification(input: { jobId: string; questionKey: string; value: string }): Promise<{ result: AnalysisResult; rangeNarrowing?: RangeNarrowingResult }>;
  saveMealLog(input: { analysisJobId: string; resultId: string; clarificationValue: string; profileId?: string; loggedOn?: string; nutritionOverride?: MealNutritionOverride }): Promise<SavedImpactViewModel>;
  getMealLogs(profileId: string, limit?: number): Promise<MealLogHistory>;
  repeatMealLog(profileId: string, mealLogId: string, loggedOn: string, idempotencyKey: string): Promise<SavedImpactViewModel>;
  deleteMealLog(profileId: string, mealLogId: string): Promise<MealLogDeleteResult>;
  getCoachDashboard(profileId: string, loggedOn?: string): Promise<CoachDashboard>;
  logWeight(profileId: string, input: { loggedOn: string; weightKg: number }): Promise<WeightLog>;
  logWellness(profileId: string, input: { loggedOn: string; energy: number; sleepQuality: number; soreness: number; note?: string }): Promise<WellnessCheckIn>;
  createBodyCheckIn(profileId: string, input: { capturedOn: string; imageUploadId: string; view: "front" | "side" | "back"; consentToAiAnalysis: true }): Promise<BodyCheckIn>;
  /** Omitted options fall back to the onboarding answers. */
  generateWorkoutPlan(profileId: string, options?: WorkoutPlanOptions): Promise<WorkoutPlan>;
  getWorkoutPlan(profileId: string): Promise<WorkoutPlan>;
  logWorkoutSession(profileId: string, input: WorkoutSessionInput): Promise<WorkoutSession>;
  getWorkoutHistory(profileId: string, limit?: number): Promise<WorkoutHistory>;
  getProgress(profileId: string): Promise<ProgressSummary>;
  getWeeklyCoach(profileId: string, loggedOn?: string): Promise<WeeklyCoachReport>;
  getBillingStatus(): Promise<BillingStatus>;
  /** Sends one chat message and reports the reply as it is written. Resolves when the reply ends. */
  streamChat(profileId: string, input: { message: string; clientMessageId: string; loggedOn: string }, options: { onEvent: (event: ChatStreamEvent) => void; signal?: AbortSignal }): Promise<ChatStreamResult>;
  deleteProfile(profileId: string): Promise<ProfileDeletionResult>;
  /** appleAuthorizationCode: fresh Sign in with Apple code so the server can revoke the Apple grant. */
  deleteAccount(options?: { appleAuthorizationCode?: string }): Promise<{ status: "deleted" | "pending" }>;
}

export function createCalAiApiClient(baseUrl = getApiBaseUrl(), accessToken?: AccessToken, onConsentRequired?: (consent: "privacy" | "ai") => void, streamFetch: StreamFetch = fetch as unknown as StreamFetch): CalAiApiClient {
  const root = baseUrl.replace(/\/+$/, "");
  let consent: PrivacyConsentStatus | undefined;
  let consentGeneration = 0;
  const clearPrivacyConsent = () => { consent = undefined; consentGeneration += 1; };
  const assertHealthConsent = () => {
    if (!consent?.healthDataConsent) throw new ApiClientError({ code: "health_data_consent_required", status: 403, kind: "validation", message: "건강 기록 사용 안내를 확인하고 동의해 주세요." });
  };
  const noteConsentError = (error: unknown): unknown => {
    if (error instanceof ApiClientError && ["health_data_consent_required", "analytics_consent_required"].includes(error.code)) {
      clearPrivacyConsent();
      onConsentRequired?.("privacy");
    } else if (error instanceof ApiClientError && error.code === "ai_consent_required") {
      onConsentRequired?.("ai");
    }
    return error;
  };
  const call = async <T>(path: string, options: { method?: ApiMethod; body?: unknown } = {}): Promise<T> => {
    const send = async (): Promise<T> => {
      const token = await readAccessToken(accessToken);
      // Checked per attempt: consent can be withdrawn while a retry is waiting.
      if (path !== "/v1/privacy-consent" && options.method !== "DELETE") assertHealthConsent();
      try {
        return await request<T>(root, path, options, token);
      } catch (error) {
        throw noteConsentError(error);
      }
    };
    return (options.method ?? "GET") === "GET" ? retryReadOnce(send) : send();
  };
  const readConsent = async (options: { method?: "PUT"; body?: unknown } = {}): Promise<PrivacyConsentStatus> => {
    const generation = ++consentGeneration;
    // A pending/failed refresh must not leave an earlier authorization usable.
    consent = undefined;
    try {
      const status = mapApiPrivacyConsent(await call<unknown>("/v1/privacy-consent", options));
      if (generation !== consentGeneration) throw new Error("privacy_consent_superseded");
      consent = status;
      return status;
    } catch (error) {
      if (error instanceof ApiClientError) throw error;
      throw new ApiClientError({ code: "privacy_consent_response_invalid", message: "동의 상태를 확인하지 못했어요. 다시 불러와 주세요.", retryable: true });
    }
  };

  return {
    ...createFeatureApi(call),
    async streamChat(profileId, input, { onEvent, signal }) {
      const token = await readAccessToken(accessToken);
      assertHealthConsent();
      let response: StreamResponse;
      try {
        response = await streamFetch(`${root}/v1/profiles/${encodeURIComponent(profileId)}/chat/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(toApi(input)),
          signal
        });
      } catch {
        if (signal?.aborted) return "stopped";
        throw networkError();
      }
      if (!response.ok) throw noteConsentError(await createApiClientError(response));
      return readChatStream(response, onEvent, signal);
    },
    clearPrivacyConsent,
    assertHealthConsent,
    getPrivacyConsent: () => readConsent(),
    updatePrivacyConsent(input) {
      return readConsent({ method: "PUT", body: { policy_version: input.policyVersion,
        health_data_consent: input.healthDataConsent, analytics_consent: input.analyticsConsent } });
    },
    async getTodayDashboard() {
      return mapApiDashboardToday(await call<ApiDashboardTodayResponse>("/v1/dashboard/today"));
    },
    async getAuthenticatedProfile() {
      return mapApiAuthenticatedProfile(await call<ApiAuthenticatedProfileResponse>("/v1/profiles/me"));
    },
    async createOnboarding(input) {
      return mapApiOnboardingResponse(
        await call<ApiOnboardingResponse>("/v1/onboarding", {
          method: "POST",
          body: {
            age: input.age,
            sex: input.sex,
            height_cm: input.heightCm,
            current_weight_kg: input.currentWeightKg,
            target_weight_kg: input.targetWeightKg ?? null,
            goal_type: input.goalType,
            activity_level: input.activityLevel,
            training_frequency: input.trainingFrequency ?? null,
            experience_level: input.experienceLevel ?? "beginner",
            available_equipment: input.availableEquipment ?? ["gym"],
            session_minutes: input.sessionMinutes ?? 60
          }
        })
      );
    },
    async uploadImage(input) {
      return mapApiImageUpload(
        await call<ApiImageUploadResponse>("/v1/image-uploads", {
          method: "POST",
          body: {
            local_asset_id: input.localAssetId,
            file_name: input.fileName,
            content_type: input.contentType,
            byte_size: input.byteSize,
            simulate_failure: input.simulateFailure ?? false
          }
        })
      );
    },
    async presignImageUpload(input) {
      return mapApiImageUploadPresign(
        await call<ApiImageUploadPresignResponse>("/image-uploads/presign", {
          method: "POST",
          body: {
            local_asset_id: input.localAssetId,
            file_name: input.fileName,
            content_type: input.contentType,
            byte_size: input.byteSize
          }
        })
      );
    },
    async completeImageUpload(input) {
      return mapApiImageUpload(
        await call<ApiImageUploadResponse>("/image-uploads/complete", {
          method: "POST",
          body: {
            image_upload_id: input.imageUploadId,
            object_key: input.objectKey,
            local_asset_id: input.localAssetId ?? "mobile-upload",
            file_name: input.fileName,
            content_type: input.contentType,
            byte_size: input.byteSize,
            etag: input.etag ?? null
          }
        })
      );
    },
    async createAnalysisJob(input) {
      const response = await call<ApiAnalysisJobCreateResponse>("/v1/analysis-jobs", {
        method: "POST",
        body: {
          image_upload_id: input.imageUploadId,
          profile_id: input.profileId ?? null,
          meal_type: input.mealType,
          optional_note: input.optionalNote ?? null
        }
      });
      return { analysisJobId: response.analysis_job_id, status: response.status };
    },
    async getAnalysisJob(jobId) {
      return mapApiAnalysisJob(await call<ApiAnalysisJobResponse>(`/v1/analysis-jobs/${encodeURIComponent(jobId)}`));
    },
    async submitClarification(input) {
      const response = await call<ApiClarificationResponse>(`/v1/analysis-jobs/${encodeURIComponent(input.jobId)}/clarifications`, {
        method: "POST",
        body: { answers: [{ question_key: input.questionKey, value: input.value }] }
      });
      const mapped = mapApiClarificationResponse(response);
      return { result: mapped.result, rangeNarrowing: mapped.rangeNarrowing };
    },
    async saveMealLog(input) {
      return mapApiSavedImpactResponse(
        await call<ApiSavedImpactResponse>("/v1/meal-logs", {
          method: "POST",
          body: {
            analysis_job_id: input.analysisJobId,
            result_id: input.resultId,
            idempotency_key: `${input.analysisJobId}:${input.resultId}`,
            clarification_value: input.clarificationValue,
            profile_id: input.profileId ?? null,
            logged_on: input.loggedOn ?? null,
            nutrition_override: input.nutritionOverride
              ? {
                  meal_name: input.nutritionOverride.mealName ?? null,
                  calories_kcal: input.nutritionOverride.caloriesKcal,
                  protein_g: input.nutritionOverride.proteinG,
                  carbs_g: input.nutritionOverride.carbsG,
                  fat_g: input.nutritionOverride.fatG
                }
              : null
          }
        })
      );
    },
    async getMealLogs(profileId, limit = 30) {
      return mapApiMealLogHistory(
        await call<ApiMealLogHistory>(`/v1/profiles/${encodeURIComponent(profileId)}/meal-logs?limit=${limit}`)
      );
    },
    async repeatMealLog(profileId, mealLogId, loggedOn, idempotencyKey) {
      return mapApiSavedImpactResponse(
        await call<ApiSavedImpactResponse>(`/v1/profiles/${encodeURIComponent(profileId)}/meal-logs/${encodeURIComponent(mealLogId)}/repeat`, {
          method: "POST",
          body: { logged_on: loggedOn, idempotency_key: idempotencyKey }
        })
      );
    },
    async deleteMealLog(profileId, mealLogId) {
      return mapApiMealLogDeleteResult(
        await call<ApiMealLogDeleteResult>(`/v1/profiles/${encodeURIComponent(profileId)}/meal-logs/${encodeURIComponent(mealLogId)}`, {
          method: "DELETE"
        })
      );
    },
    async getCoachDashboard(profileId, loggedOn) {
      const query = loggedOn ? `?logged_on=${encodeURIComponent(loggedOn)}` : "";
      return mapApiCoachDashboard(await call<ApiCoachDashboard>(`/v1/profiles/${encodeURIComponent(profileId)}/dashboard/today${query}`));
    },
    async logWeight(profileId, input) {
      return mapApiWeightLog(
        await call<ApiWeightLog>(`/v1/profiles/${encodeURIComponent(profileId)}/weight-logs`, {
          method: "POST",
          body: { logged_on: input.loggedOn, weight_kg: input.weightKg }
        })
      );
    },
    async logWellness(profileId, input) {
      return mapApiWellness(
        await call<ApiWellnessCheckIn>(`/v1/profiles/${encodeURIComponent(profileId)}/wellness-check-ins`, {
          method: "POST",
          body: { logged_on: input.loggedOn, energy: input.energy, sleep_quality: input.sleepQuality, soreness: input.soreness, note: input.note ?? null }
        })
      );
    },
    async createBodyCheckIn(profileId, input) {
      return mapApiBodyCheckIn(
        await call<ApiBodyCheckIn>(`/v1/profiles/${encodeURIComponent(profileId)}/body-check-ins`, {
          method: "POST",
          body: { captured_on: input.capturedOn, image_upload_id: input.imageUploadId, view: input.view, consent_to_ai_analysis: input.consentToAiAnalysis }
        })
      );
    },
    async generateWorkoutPlan(profileId, options) {
      return mapApiWorkoutPlan(
        await call<ApiWorkoutPlan>(`/v1/profiles/${encodeURIComponent(profileId)}/workout-plans/generate`, { method: "POST", body: options ? toApi(options) : undefined })
      );
    },
    async getWorkoutPlan(profileId) {
      return mapApiWorkoutPlan(await call<ApiWorkoutPlan>(`/v1/profiles/${encodeURIComponent(profileId)}/workout-plan`));
    },
    async logWorkoutSession(profileId, input) {
      return mapApiWorkoutSession(
        await call<ApiWorkoutSession>(`/v1/profiles/${encodeURIComponent(profileId)}/workout-sessions`, {
          method: "POST",
          body: {
            plan_id: input.planId,
            workout_day_id: input.workoutDayId,
            performed_on: input.performedOn,
            duration_minutes: input.durationMinutes,
            completed_exercise_ids: input.completedExerciseIds,
            exercise_performance: input.exercisePerformance.map((item) => ({
              exercise_id: item.exerciseId,
              sets_completed: item.setsCompleted,
              reps_completed: item.repsCompleted ?? null,
              load_kg: item.loadKg ?? null,
              effort: item.effort ?? null,
              note: item.note,
              completed_sets: item.completedSets?.map((set) => ({
                set_number: set.setNumber,
                reps_completed: set.repsCompleted,
                duration_seconds: set.durationSeconds,
                load_kg: set.loadKg,
                distance_km: set.distanceKm,
                set_type: set.setType
              }))
            })),
            session_rpe: input.sessionRpe ?? null,
            note: input.note,
            session_exercises: input.sessionExercises ? toApi(input.sessionExercises) : undefined,
            session_title: input.sessionTitle,
            idempotency_key: input.idempotencyKey
          }
        })
      );
    },
    async getWorkoutHistory(profileId, limit = 6) {
      return mapApiWorkoutHistory(
        await call<ApiWorkoutHistory>(`/v1/profiles/${encodeURIComponent(profileId)}/workout-history?limit=${limit}`)
      );
    },
    async getProgress(profileId) {
      return mapApiProgress(await call<ApiProgressSummary>(`/v1/profiles/${encodeURIComponent(profileId)}/progress`));
    },
    async getWeeklyCoach(profileId, loggedOn) {
      const query = loggedOn ? `?logged_on=${encodeURIComponent(loggedOn)}` : "";
      return mapApiWeeklyCoach(await call<ApiWeeklyCoachReport>(`/v1/profiles/${encodeURIComponent(profileId)}/weekly-coach${query}`));
    },
    async getBillingStatus() {
      const response = await call<{
        plan: string;
        status: string;
        checkout_available: boolean;
        provider?: string | null;
        message: string;
        entitled?: boolean;
        current_period_end?: string | null;
        daily_analysis_limit?: number | null;
        daily_analyses_used?: number;
      }>("/v1/billing/status");
      return {
        plan: response.plan,
        status: response.status,
        checkoutAvailable: response.checkout_available,
        provider: response.provider ?? undefined,
        message: response.message,
        entitled: response.entitled === true,
        currentPeriodEnd: response.current_period_end ?? undefined,
        dailyAnalysisLimit: typeof response.daily_analysis_limit === "number" ? response.daily_analysis_limit : undefined,
        dailyAnalysesUsed: typeof response.daily_analyses_used === "number" ? response.daily_analyses_used : 0
      };
    },
    async deleteProfile(profileId) {
      const result = mapApiProfileDeletionResult(
        await call<ApiProfileDeletionResult>(`/v1/profiles/${encodeURIComponent(profileId)}`, { method: "DELETE" })
      );
      clearPrivacyConsent();
      return result;
    },
    async deleteAccount(options) {
      const body = options?.appleAuthorizationCode ? { confirm: true, apple_authorization_code: options.appleAuthorizationCode } : { confirm: true };
      const result = await call<unknown>("/v1/account", { method: "DELETE", body });
      if (result && typeof result === "object" && "status" in result && (result.status === "deleted" || result.status === "pending")) {
        clearPrivacyConsent();
        return { status: result.status };
      }
      throw new ApiClientError({ code: "account_deletion_response_invalid", message: "삭제 상태를 확인하지 못했어요. 연결을 확인하고 다시 시도해 주세요.", retryable: true });
    }
  };
}

const READ_RETRY_DELAY_MS = 1000;
/** Longer than the server may take for one answer (60 seconds). */
const REQUEST_TIMEOUT_MS = 65_000;

/** Reads only: a write that reached the server before failing must not be sent twice. */
async function retryReadOnce<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    const temporary = error instanceof ApiClientError && error.retryable && (error.kind === "network" || (error.status ?? 0) >= 500);
    if (!temporary) throw error;
    await new Promise<void>((resolve) => setTimeout(() => resolve(), READ_RETRY_DELAY_MS));
    return send();
  }
}

async function request<T>(root: string, path: string, options: { method?: ApiMethod; body?: unknown } = {}, accessToken?: string): Promise<T> {
  let response: Response;
  // iOS gives up after a minute by itself; Android would wait forever and keep the screen busy.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    response = await fetch(`${root}${path}`, {
      signal: controller.signal,
      method: options.method ?? "GET",
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    });
  } catch {
    throw networkError();
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw await createApiClientError(response);
  }

  return (await response.json()) as T;
}

function networkError(): ApiClientError {
  return new ApiClientError({
    message: "서버에 연결할 수 없어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.",
    code: "network_error",
    kind: "network",
    retryable: true
  });
}

type ErrorResponse = Pick<Response, "status" | "json">;

async function createApiClientError(response: ErrorResponse): Promise<ApiClientError> {
  const detail = await readApiErrorDetail(response);
  if (detail) {
    return new ApiClientError({
      message: detail.message,
      status: response.status,
      code: detail.code,
      kind: detail.kind,
      retryable: detail.retryable
    });
  }

  return new ApiClientError({
    message: defaultMessageForStatus(response.status),
    status: response.status,
    code: `http_${response.status}`,
    kind: defaultKindForStatus(response.status),
    retryable: response.status === 408 || response.status === 429 || response.status >= 500
  });
}

async function readApiErrorDetail(response: ErrorResponse): Promise<ApiErrorDetail | undefined> {
  try {
    const body = (await response.json()) as { detail?: Partial<ApiErrorDetail> | string };
    if (!body.detail || typeof body.detail === "string") {
      return undefined;
    }
    const { code, message, retryable, kind } = body.detail;
    if (typeof code !== "string" || typeof message !== "string" || typeof retryable !== "boolean" || typeof kind !== "string") {
      return undefined;
    }
    if (!isApiErrorKind(kind)) {
      return undefined;
    }
    return { code, message, retryable, kind };
  } catch {
    return undefined;
  }
}

function isApiErrorKind(kind: string): kind is ApiErrorDetail["kind"] {
  return API_ERROR_KINDS.includes(kind as ApiErrorDetail["kind"]);
}

function defaultKindForStatus(status: number): ClientErrorKind {
  if (status === 404) {
    return "not_found";
  }
  if (status === 408 || status === 429) {
    return "timeout";
  }
  if (status >= 500) {
    return "server";
  }
  return "http";
}

function defaultMessageForStatus(status: number): string {
  if (status === 404) {
    return "요청한 분석 결과를 찾을 수 없어요. 처음부터 다시 시도해 주세요.";
  }
  if (status === 422) {
    return "요청 형식이 올바르지 않아요. 입력값을 확인해 주세요.";
  }
  if (status === 408 || status === 429 || status >= 500) {
    return "요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
  }
  return "요청을 처리하지 못했어요. 입력값을 확인한 뒤 다시 시도해 주세요.";
}
