import { ApiClientError } from ".";
import type { FlowError } from "../flow/scanToSaveFlow";

/** `title` says what failed. */
export function flowErrorFromUnknown(error: unknown, title: string): FlowError {
  if (error instanceof ApiClientError) {
    return {
      kind: error.kind,
      title,
      message: error.userMessage,
      code: error.code,
      retryable: error.retryable,
      status: error.status
    };
  }
  return { kind: "unknown", title, message: "잠시 뒤 다시 시도해 주세요.", code: "unknown_error", retryable: true };
}
