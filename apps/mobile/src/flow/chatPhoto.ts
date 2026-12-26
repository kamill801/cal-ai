import type { AnalysisResult, MealType, SavedImpactViewModel } from "@cal-ai/shared";
import { ApiClientError, type CalAiApiClient } from "../api/client";
import { uploadImageToStorage } from "../api/imageUpload";
import { delay, MAX_ANALYSIS_POLL_ATTEMPTS, pollDelayMs } from "./scanToSavePolling";
import type { SelectedMealImage } from "./selectedMealImage";

export const UNKNOWN_ANSWER = "unknown";

/** A meal photo on its way from the conversation into the diary. What is done stays, so a retry goes on from there. */
export interface ChatPhoto {
  readonly image: SelectedMealImage;
  readonly mealType: MealType;
  readonly loggedOn: string;
  readonly jobId?: string;
  readonly analysis?: AnalysisResult;
  /** The user's answer about the photo, or "unknown" when they could not say. */
  readonly answer?: string;
  readonly impact?: SavedImpactViewModel;
}

export type ChatPhotoStep = "working" | "question" | "empty" | "saved";

export function chatPhotoStep({ analysis, answer, impact }: ChatPhoto): ChatPhotoStep {
  if (impact) return "saved";
  if (!analysis) return "working";
  if (!analysis.detectedFoods.length) return "empty";
  return analysis.clarificationQuestion && answer === undefined ? "question" : "working";
}

type PhotoApi = Pick<CalAiApiClient, "createAnalysisJob" | "getAnalysisJob" | "submitClarification" | "saveMealLog">;

/** Analyses and saves the photo, and stops early when there is a question to answer or no food in it. */
export async function advanceChatPhoto(
  api: CalAiApiClient, profileId: string, start: ChatPhoto, onProgress: (photo: ChatPhoto) => void,
  { upload = uploadImageToStorage, wait = delay }: { readonly upload?: typeof uploadImageToStorage; readonly wait?: typeof delay } = {}
): Promise<ChatPhoto> {
  let photo = start;
  const progress = (change: Partial<ChatPhoto>) => {
    photo = { ...photo, ...change };
    onProgress(photo);
  };

  if (!photo.jobId) {
    const { imageUploadId } = await upload({ type: "UPLOAD_IMAGE", requestId: 1, ...photo.image }, api);
    const { analysisJobId } = await api.createAnalysisJob({ imageUploadId, profileId, mealType: photo.mealType });
    progress({ jobId: analysisJobId });
  }
  const jobId = photo.jobId!;
  if (!photo.analysis) {
    try {
      progress({ analysis: await waitForAnalysis(api, jobId, wait) });
    } catch (error) {
      // A failed job never recovers, so the next try starts a new one.
      if (error instanceof ApiClientError && error.code === JOB_FAILED) progress({ jobId: undefined });
      throw error;
    }
  }
  if (chatPhotoStep(photo) !== "working") return photo;

  const { clarificationQuestion } = photo.analysis!;
  if (clarificationQuestion && photo.answer !== UNKNOWN_ANSWER) {
    const { result } = await api.submitClarification({ jobId, questionKey: clarificationQuestion.questionKey, value: photo.answer! });
    progress({ analysis: { ...result, clarificationQuestion: undefined } });
  }
  progress({
    impact: await api.saveMealLog({
      analysisJobId: jobId, resultId: photo.analysis!.id, clarificationValue: photo.answer ?? UNKNOWN_ANSWER, profileId, loggedOn: photo.loggedOn
    })
  });
  return photo;
}

const JOB_FAILED = "analysis_job_failed";

async function waitForAnalysis(api: PhotoApi, jobId: string, wait: typeof delay): Promise<AnalysisResult> {
  for (let attempt = 1; ; attempt += 1) {
    const job = await api.getAnalysisJob(jobId);
    if (job.status === "failed") throw photoError(JOB_FAILED, job.error?.message ?? "사진 분석 중 문제가 생겼어요. 다시 시도해 주세요.");
    if (job.result) return job.status === "completed" ? { ...job.result, clarificationQuestion: undefined } : job.result;
    if (attempt > MAX_ANALYSIS_POLL_ATTEMPTS) throw photoError("analysis_poll_timeout", "사진 분석이 오래 걸리고 있어요. 잠시 뒤 다시 시도해 주세요.");
    await wait(pollDelayMs(attempt));
  }
}

function photoError(code: string, message: string): ApiClientError {
  return new ApiClientError({ message, status: 0, code, kind: "job_failed", retryable: true });
}
