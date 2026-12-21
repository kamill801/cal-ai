import type { AnalysisJobViewModel, AnalysisResult, CoachDashboard, SavedImpactViewModel } from "@cal-ai/shared";
import { createInitialScanToSaveState, mergeSavedMealDashboard, scanToSaveReducer, type ScanToSaveState, type SelectedMealImage } from "../flow/scanToSaveFlow";
import { mealTypeForTime } from "../flow/mealTypeForTime";
import { createSavedImpact, initialAnalysis } from "../mockData";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function startAndCreateJob(): ScanToSaveState {
  const started = scanToSaveReducer(createInitialScanToSaveState(), { type: "START_SCAN", image: sampleImage });
  assert(started.pendingCommand?.type === "UPLOAD_IMAGE", "start creates image upload command");
  assert(started.pendingCommand.uri === sampleImage.uri, "upload command preserves selected image uri");
  const uploaded = scanToSaveReducer(started, { type: "IMAGE_UPLOADED", imageUploadId: "image-upload-sample", mealType: "dinner" });
  assert(uploaded.pendingCommand?.type === "CREATE_ANALYSIS_JOB", "uploaded image schedules analysis job command");
  assert(uploaded.pendingCommand.mealType === "dinner", "analysis job keeps the meal type chosen at upload time");
  const created = scanToSaveReducer(uploaded, { type: "ANALYSIS_JOB_CREATED", analysisJobId: "mock-lunch-001" });
  assert(created.pendingCommand?.type === "FETCH_ANALYSIS_JOB", "created job schedules fetch");
  return created;
}

function queuedJob(): AnalysisJobViewModel {
  return { id: "mock-lunch-001", status: "queued" };
}

function expectMealTypeFollowsLocalTime(): void {
  const cases = [[4, 59, "snack"], [5, 0, "breakfast"], [10, 59, "breakfast"], [11, 0, "lunch"], [14, 59, "lunch"], [15, 0, "snack"],
    [16, 59, "snack"], [17, 0, "dinner"], [21, 59, "dinner"], [22, 0, "snack"], [0, 0, "snack"]] as const;
  for (const [hour, minute, expected] of cases) {
    const actual = mealTypeForTime(new Date(2026, 11, 21, hour, minute));
    assert(actual === expected, `${hour}:${minute} is ${expected}, got ${actual}`);
  }
}

export function runAsyncFlowSmoke(): void {
  expectMealTypeFollowsLocalTime();
  const uploading = scanToSaveReducer(createInitialScanToSaveState(), { type: "START_SCAN", image: sampleImage });
  assert(uploading.selectedImageUri === sampleImage.uri, "selected image uri is stored for preview");
  const failedUpload = scanToSaveReducer(uploading, {
    type: "COMMAND_FAILED",
    command: uploading.pendingCommand!,
    message: "이미지를 업로드하지 못했어요.",
    code: "image_upload_failed",
    kind: "server",
    retryable: true,
    status: 503
  });
  assert(failedUpload.error?.code === "image_upload_failed", "upload failure preserves code");
  const retriedUpload = scanToSaveReducer(failedUpload, { type: "RETRY_LAST" });
  assert(retriedUpload.status === "loading" && retriedUpload.pendingCommand?.type === "UPLOAD_IMAGE", "upload retry replays upload command");
  assert(retriedUpload.pendingCommand.uri === sampleImage.uri, "upload retry preserves selected image uri");

  const created = startAndCreateJob();
  const failedTransport = scanToSaveReducer(created, {
    type: "COMMAND_FAILED",
    command: created.pendingCommand!,
    message: "API 서버에 연결할 수 없어요.",
    code: "network_error",
    kind: "network",
    retryable: true
  });
  assert(failedTransport.status === "error", "transport failure sets error status");
  assert(failedTransport.error?.kind === "network", "network failure is distinct");
  assert(failedTransport.error?.retryable === true, "network failure is retryable");
  const retried = scanToSaveReducer(failedTransport, { type: "RETRY_LAST" });
  assert(retried.status === "loading" && retried.pendingCommand?.type === "FETCH_ANALYSIS_JOB", "retry replays failed command");

  const failedJob = scanToSaveReducer(created, {
    type: "ANALYSIS_JOB_LOADED",
    job: { id: "job-failed", status: "failed", error: { code: "provider_unavailable", message: "분석을 다시 시도해 주세요." } }
  });
  assert(failedJob.status === "error", "failed job sets error status");
  assert(failedJob.error?.kind === "job_failed", "failed job is distinct from transport");
  assert(failedJob.lastFailedCommand?.type === "UPLOAD_IMAGE" && failedJob.lastFailedCommand.uri === sampleImage.uri, "failed job retry restarts upload with selected image");

  let polling = created;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    polling = scanToSaveReducer(polling, { type: "ANALYSIS_JOB_LOADED", job: queuedJob() });
    assert(polling.status === "loading", `queued attempt ${attempt} remains loading`);
    assert(polling.pendingCommand?.type === "FETCH_ANALYSIS_JOB", `queued attempt ${attempt} schedules fetch`);
    assert(polling.pendingCommand.delayMs !== undefined && polling.pendingCommand.delayMs > 0, `queued attempt ${attempt} has delay`);
  }
  const timedOut = scanToSaveReducer(polling, { type: "ANALYSIS_JOB_LOADED", job: queuedJob() });
  assert(timedOut.status === "error", "poll cap times out to error");
  assert(timedOut.error?.code === "analysis_poll_timeout", "poll timeout has user-safe code");

  const completed: AnalysisJobViewModel = { id: "mock-lunch-001", status: "needs_clarification", result: initialAnalysis };
  const loaded = scanToSaveReducer(created, { type: "ANALYSIS_JOB_LOADED", job: completed });
  assert(loaded.analysis?.id === "analysis-lunch-001", "job result loads analysis");
  const adjusted = scanToSaveReducer(
    { ...loaded, screen: "review", clarificationValue: "unknown" },
    {
      type: "APPLY_MANUAL_ADJUSTMENT",
      override: { mealName: "직접 수정한 식사", caloriesKcal: 510, proteinG: 42, carbsG: 55, fatG: 12 }
    }
  );
  assert(adjusted.analysis?.mealName === "직접 수정한 식사", "manual adjustment updates meal name");
  assert(adjusted.analysis?.summary.confidenceLabel === "manual", "manual adjustment marks user-confirmed confidence");
  const adjustedSaving = scanToSaveReducer(adjusted, { type: "SAVE_MEAL" });
  assert(adjustedSaving.pendingCommand?.type === "SAVE_MEAL" && adjustedSaving.pendingCommand.nutritionOverride?.proteinG === 42, "manual values are included in save command");
  const nonFood = { ...loaded, screen: "review" as const, analysis: { ...initialAnalysis, detectedFoods: [] } };
  assert(scanToSaveReducer(nonFood, { type: "SAVE_MEAL" }) === nonFood, "a non-food photo cannot become a meal record");
  const manualFood = scanToSaveReducer(nonFood, { type: "APPLY_MANUAL_ADJUSTMENT", override: { mealName: "라벨 확인", caloriesKcal: 400, proteinG: 20, carbsG: 50, fatG: 13 } });
  assert(scanToSaveReducer(manualFood, { type: "SAVE_MEAL" }).pendingCommand?.type === "SAVE_MEAL", "explicit manual values can replace an unrecognized photo");
  const receipt = createSavedImpact(initialAnalysis);
  const previousDashboard: CoachDashboard = {
    profileId: "profile", date: "2026-11-30", meals: [],
    nutrition: { target: receipt.dashboard.target, consumed: { caloriesKcal: 0, proteinG: 0, carbsG: 0, fatG: 0 }, remaining: receipt.dashboard.target, proteinProgress: 0, guidance: "첫 기록 대기" },
    training: { plannedSessions: 3, completedSessions: 1, recoveryMessage: "회복 확인" },
    nextAction: { type: "log_meal", title: "첫 식사", detail: "대기" }
  };
  const updatedDashboard = mergeSavedMealDashboard(previousDashboard, receipt)!;
  assert(updatedDashboard.nutrition.consumed === receipt.dashboard.consumed, "save receipt immediately replaces stale home totals before refresh");
  assert(updatedDashboard.meals === receipt.dashboard.meals && updatedDashboard.training === previousDashboard.training, "save receipt updates meals and preserves workout records");
  assert(updatedDashboard.nextAction.type !== "log_meal", "home no longer asks for the first meal after a successful save");
  const saving = scanToSaveReducer({ ...loaded, screen: "review", clarificationValue: "unknown" }, { type: "SAVE_MEAL" });
  assert(saving.status === "loading" && saving.pendingCommand?.type === "SAVE_MEAL", "save schedules API command");
  const failedSave = scanToSaveReducer(saving, {
    type: "COMMAND_FAILED",
    command: saving.pendingCommand!,
    message: "저장을 완료하지 못했어요.",
    code: "validation_error",
    kind: "validation",
    retryable: false,
    status: 422
  });
  assert(failedSave.screen === "review" && failedSave.status === "error", "save failure stays on review");
  assert(failedSave.error?.kind === "validation" && failedSave.error.retryable === false, "validation failure is non-retryable");
  assert(failedSave.lastFailedCommand?.type === "SAVE_MEAL", "save failure preserves retry command");
  const blockedValidationRetry = scanToSaveReducer(failedSave, { type: "RETRY_LAST" });
  assert(blockedValidationRetry === failedSave, "non-retryable save failure blocks retry command");
  const blockedValidationResave = scanToSaveReducer(failedSave, { type: "SAVE_MEAL" });
  assert(blockedValidationResave === failedSave, "non-retryable save failure blocks repeated save command");
  const retryableSaveError = scanToSaveReducer(saving, {
    type: "COMMAND_FAILED",
    command: saving.pendingCommand!,
    message: "저장을 완료하지 못했어요.",
    code: "analysis_output_malformed",
    kind: "provider",
    retryable: true,
    status: 503
  });
  assert(retryableSaveError.error?.title === "분석 결과를 확인하지 못했어요", "malformed output has distinct provider title");
  const retriedSave = scanToSaveReducer(retryableSaveError, { type: "RETRY_LAST" });
  assert(retriedSave.status === "loading" && retriedSave.pendingCommand?.type === "SAVE_MEAL", "retryable save failure replays save command");
  const dryRunSaveError = scanToSaveReducer(saving, {
    type: "COMMAND_FAILED",
    command: saving.pendingCommand!,
    message: "실제 AI 분석 호출은 아직 비활성화되어 있어요.",
    code: "analysis_provider_dry_run",
    kind: "provider",
    retryable: false,
    status: 503
  });
  assert(dryRunSaveError.error?.title === "실제 AI 호출은 꺼져 있어요", "dry-run provider error has distinct title");
  assert(scanToSaveReducer(dryRunSaveError, { type: "RETRY_LAST" }) === dryRunSaveError, "dry-run provider error blocks retry");
  const impact: SavedImpactViewModel = createSavedImpact(saving.analysis as AnalysisResult, saving.dashboard);
  const saved = scanToSaveReducer(retriedSave, { type: "MEAL_SAVED", impact });
  assert(saved.screen === "saved" && saved.impact?.confirmation === "기록했어요", "save success reaches saved screen");
}

const sampleImage: SelectedMealImage = {
  localAssetId: "sample-local-asset",
  uri: "file:///tmp/sample-meal.png",
  fileName: "sample-meal.png",
  contentType: "image/png",
  byteSize: 420_000
};
