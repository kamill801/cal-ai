import { ApiClientError, createCalAiApiClient } from "../api";
import { uploadImageToStorage } from "../api/imageUpload";
import type { ScanToSaveCommand } from "../flow/scanToSaveFlow";

async function consentedApiClient(baseUrl: string, accessToken?: string) {
  const client = createCalAiApiClient(baseUrl, accessToken);
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({
    policy_version: "fixture-current", health_data_consent: true, analytics_consent: false, consented_at: "2026-11-16T00:00:00Z"
  }) } as Response)) as typeof fetch;
  try { await client.getPrivacyConsent(); } finally { globalThis.fetch = previousFetch; }
  return client;
}

async function expectNetworkError(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new TypeError("connection refused"))) as typeof fetch;
  try {
    await createCalAiApiClient("http://127.0.0.1:0").getPrivacyConsent();
    throw new Error("expected network error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "network_error" || error.kind !== "network" || !error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectProviderUnavailable(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: false,
      status: 503,
      json: () =>
        Promise.resolve({
          detail: {
            code: "analysis_provider_unavailable",
            message: "분석 제공자를 사용할 수 없어요.",
            retryable: false,
            kind: "provider"
          }
        })
    } as Response)) as typeof fetch;
  try {
    await (await consentedApiClient("http://127.0.0.1:8015")).getTodayDashboard();
    throw new Error("expected http error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "analysis_provider_unavailable" || error.status !== 503 || error.kind !== "provider" || error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectImageUploadMapsResponse(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url, init) => {
    if (String(url).endsWith("/v1/image-uploads") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            image_upload_id: "local-upload-local-demo-meal-preview",
            image_reference: "local-image://local-upload-local-demo-meal-preview",
            status: "ready"
          })
      } as Response);
    }
    return Promise.reject(new Error("unexpected request"));
  }) as typeof fetch;
  try {
    const uploaded = await (await consentedApiClient("http://127.0.0.1:8015")).uploadImage({
      localAssetId: "local-demo-meal-preview",
      fileName: "meal-preview.png",
      contentType: "image/png",
      byteSize: 420000
    });
    if (uploaded.imageUploadId !== "local-upload-local-demo-meal-preview" || uploaded.imageReference !== "local-image://local-upload-local-demo-meal-preview") {
      throw new Error("image upload response did not map");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectOnboardingMapsResponse(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url, init) => {
    if (String(url).endsWith("/v1/onboarding") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            profile_id: "profile-1",
            target: {
              calories_kcal: 1850,
              protein_g: 130,
              carbs_g: 190,
              fat_g: 55
            },
            warnings: ["감량 속도는 천천히 조정하는 편이 좋아요."]
          })
      } as Response);
    }
    return Promise.reject(new Error("unexpected request"));
  }) as typeof fetch;
  try {
    const onboarded = await (await consentedApiClient("http://127.0.0.1:8015")).createOnboarding({
      age: 29,
      sex: "male",
      heightCm: 172,
      currentWeightKg: 72,
      targetWeightKg: 68,
      goalType: "lose",
      activityLevel: "moderate",
      trainingFrequency: "3-4"
    });
    if (onboarded.profileId !== "profile-1" || onboarded.target.caloriesKcal !== 1850 || onboarded.warnings.length !== 1) {
      throw new Error("onboarding response did not map");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectAuthenticatedProfileMapsResponse(): Promise<void> {
  const calls: { url: string; authorization?: string }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url, init) => {
    calls.push({ url: String(url), authorization: init?.headers && "Authorization" in init.headers ? String(init.headers.Authorization) : undefined });
    if (String(url).endsWith("/v1/profiles/me") && init?.method !== "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ profile_id: "server-profile-1" })
      } as Response);
    }
    return Promise.reject(new Error("unexpected request"));
  }) as typeof fetch;
  try {
    for (const [baseUrl, expectedUrl] of [
      ["http://127.0.0.1:8015", "http://127.0.0.1:8015/v1/profiles/me"],
      ["/", "/v1/profiles/me"],
      ["", "/v1/profiles/me"]
    ]) {
      calls.length = 0;
      const profile = await (await consentedApiClient(baseUrl, "session-token")).getAuthenticatedProfile();
      if (profile.profileId !== "server-profile-1") {
        throw new Error("authenticated profile response did not map");
      }
      if (calls.length !== 1 || calls[0]?.url !== expectedUrl) {
        throw new Error("authenticated profile discovery must preserve the configured API origin");
      }
      if (calls[0]?.authorization !== "Bearer session-token") {
        throw new Error("authenticated profile discovery must include the session bearer token");
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectPresignedUploadContract(): Promise<void> {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url, init) => {
    calls.push(String(url));
    if (String(url).endsWith("/image-uploads/presign") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            image_upload_id: "image-upload-1",
            object_key: "uploads/image-upload-1/meal-preview.png",
            upload_url: "https://r2.example/uploads/image-upload-1/meal-preview.png?X-Amz-Signature=abc",
            headers: { "Content-Type": "image/png" },
            expires_at: "2026-06-20T00:15:00+00:00",
            max_bytes: 8000000,
            soft_limit_bytes: 4000000,
            soft_limit_exceeded: false,
            ttl_days: 30
          })
      } as Response);
    }
    if (String(url).endsWith("/image-uploads/complete") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            image_upload_id: "image-upload-1",
            image_reference: "r2://cal-ai-meal-images/uploads/image-upload-1/meal-preview.png",
            status: "ready"
          })
      } as Response);
    }
    return Promise.reject(new Error("unexpected request"));
  }) as typeof fetch;
  try {
    const client = await consentedApiClient("http://127.0.0.1:8015");
    const presigned = await client.presignImageUpload({
      localAssetId: "local-demo-meal-preview",
      fileName: "meal-preview.png",
      contentType: "image/png",
      byteSize: 420000
    });
    if (presigned.objectKey !== "uploads/image-upload-1/meal-preview.png" || presigned.headers["Content-Type"] !== "image/png") {
      throw new Error("presign response did not map");
    }

    const completed = await client.completeImageUpload({
      imageUploadId: presigned.imageUploadId,
      objectKey: presigned.objectKey,
      localAssetId: "local-demo-meal-preview",
      fileName: "meal-preview.png",
      contentType: "image/png",
      byteSize: 420000
    });
    if (completed.imageUploadId !== "image-upload-1" || completed.imageReference !== "r2://cal-ai-meal-images/uploads/image-upload-1/meal-preview.png") {
      throw new Error("complete response did not map");
    }
    if (calls.length !== 2) {
      throw new Error("presigned upload contract should call presign and complete");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectLocalPresignedUploadSkipsNetworkPut(): Promise<void> {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url, init) => {
    const target = String(url);
    calls.push(target);
    if (target === "blob:local-meal") {
      return Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve(new Blob(["meal"])) } as Response);
    }
    if (target.endsWith("/image-uploads/presign") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({
          image_upload_id: "image-upload-local",
          object_key: "uploads/image-upload-local/meal.png",
          upload_url: "local-upload://uploads/image-upload-local/meal.png",
          headers: { "Content-Type": "image/png" },
          expires_at: "2026-07-20T00:15:00+00:00",
          max_bytes: 8_000_000,
          soft_limit_bytes: 8_000_000_000,
          soft_limit_exceeded: false,
          ttl_days: 30
        })
      } as Response);
    }
    if (target.endsWith("/image-uploads/complete") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ image_upload_id: "image-upload-local", image_reference: "local-image://uploads/image-upload-local/meal.png", status: "ready" })
      } as Response);
    }
    return Promise.reject(new Error(`unexpected request: ${target}`));
  }) as typeof fetch;
  try {
    const command: Extract<ScanToSaveCommand, { type: "UPLOAD_IMAGE" }> = {
      type: "UPLOAD_IMAGE",
      requestId: 1,
      localAssetId: "local-meal",
      uri: "blob:local-meal",
      fileName: "meal.png",
      contentType: "image/png",
      byteSize: 4
    };
    const result = await uploadImageToStorage(command, await consentedApiClient("http://127.0.0.1:8015"));
    if (result.imageUploadId !== "image-upload-local" || calls.some((call) => call.startsWith("local-upload://"))) {
      throw new Error("local presigned upload should skip direct network PUT");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectProviderDryRun(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: false,
      status: 503,
      json: () =>
        Promise.resolve({
          detail: {
            code: "analysis_provider_dry_run",
            message: "실제 AI 분석 호출은 아직 비활성화되어 있어요.",
            retryable: false,
            kind: "provider"
          }
        })
    } as Response)) as typeof fetch;
  try {
    await (await consentedApiClient("http://127.0.0.1:8015")).getTodayDashboard();
    throw new Error("expected dry-run provider error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "analysis_provider_dry_run" || error.kind !== "provider" || error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectMalformedOutput(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: false,
      status: 503,
      json: () =>
        Promise.resolve({
          detail: {
            code: "analysis_output_malformed",
            message: "분석 결과 형식이 올바르지 않아 다시 시도해야 해요.",
            retryable: true,
            kind: "provider"
          }
        })
    } as Response)) as typeof fetch;
  try {
    await (await consentedApiClient("http://127.0.0.1:8015")).getTodayDashboard();
    throw new Error("expected malformed-output provider error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "analysis_output_malformed" || error.kind !== "provider" || !error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectValidationError(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: false,
      status: 422,
      json: () =>
        Promise.resolve({
          detail: {
            code: "validation_error",
            message: "요청 형식이 올바르지 않아요.",
            retryable: false,
            kind: "validation"
          }
        })
    } as Response)) as typeof fetch;
  try {
    await (await consentedApiClient("http://127.0.0.1:8015")).getTodayDashboard();
    throw new Error("expected validation error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "validation_error" || error.kind !== "validation" || error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectMalformedErrorFallback(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: false,
      status: 500,
      json: () => Promise.reject(new SyntaxError("invalid json"))
    } as Response)) as typeof fetch;
  try {
    await (await consentedApiClient("http://127.0.0.1:8015")).getTodayDashboard();
    throw new Error("expected fallback server error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "http_500" || error.kind !== "server" || !error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectInvalidKindFallsBackToStatus(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: false,
      status: 503,
      json: () =>
        Promise.resolve({
          detail: {
            code: "bad_proxy_error",
            message: "do not trust this message",
            retryable: false,
            kind: "bad_kind"
          }
        })
    } as Response)) as typeof fetch;
  try {
    await (await consentedApiClient("http://127.0.0.1:8015")).getTodayDashboard();
    throw new Error("expected invalid-kind fallback error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "http_503" || error.kind !== "server" || !error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectTimeoutStatusFallback(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: false,
      status: 408,
      json: () => Promise.resolve({ detail: "Request Timeout" })
    } as Response)) as typeof fetch;
  try {
    await (await consentedApiClient("http://127.0.0.1:8015")).getTodayDashboard();
    throw new Error("expected timeout fallback error");
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.code !== "http_408" || error.kind !== "timeout" || !error.retryable) {
      throw error;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectCoachContractsMap(): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url, init) => {
    const headers = init?.headers as Record<string, string> | undefined;
    if (headers?.Authorization !== "Bearer session-token") {
      return Promise.reject(new Error("authenticated API request did not include bearer token"));
    }
    const path = String(url);
    if (path.endsWith("/v1/profiles/profile-1/dashboard/today")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({
          profile_id: "profile-1",
          date: "2026-07-20",
          nutrition: {
            target: { calories_kcal: 2100, protein_g: 150, carbs_g: 240, fat_g: 60 },
            consumed: { calories_kcal: 800, protein_g: 62, carbs_g: 90, fat_g: 24 },
            remaining: { calories_kcal: 1300, protein_g: 88, carbs_g: 150, fat_g: 36 },
            protein_progress: 0.41,
            guidance: "단백질이 88g 남았어요."
          },
          training: { planned_sessions: 3, completed_sessions: 1, next_workout_title: "전신 B", recovery_message: "계획을 진행해도 괜찮아요." },
          meals: [{ id: "meal-1", name: "닭가슴살 덮밥", meal_type: "lunch", calories_kcal: 510, confidence_label: "manual" }],
          next_action: { type: "start_workout", title: "전신 B", detail: "다음 운동을 시작해요." }
        })
      } as Response);
    }
    if (path.endsWith("/v1/profiles/profile-1/workout-plans/generate") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({
          id: "plan-1",
          profile_id: "profile-1",
          goal_type: "recomp",
          days_per_week: 3,
          session_minutes: 60,
          days: [{ id: "day-1", title: "전신 A", focus: "기본", exercises: [{ id: "exercise-1", name: "스쿼트", sets: 3, reps: "6-10회", target_rir: 2, rest_seconds: 120, rationale: "하체 기본", last_performance: { sets_completed: 3, reps_completed: 10, load_kg: 60, effort: "easy", performed_on: "2026-07-19" }, progression_action: "increase", recommended_load_kg: 62, recommended_reps: 6, recommendation_reason: "안정적으로 달성했어요." }] }],
          personalization_basis: ["목표: 체성분 개선"],
          progression_rule: "반복 상단 달성 후 증량",
          safety_note: "통증 시 중단",
          generated_at: "2026-07-20T00:00:00+00:00"
        })
      } as Response);
    }
    if (path.endsWith("/v1/profiles/profile-1/workout-history?limit=6")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ profile_id: "profile-1", total_sessions: 1, sessions: [{ session_id: "session-1", performed_on: "2026-07-19", workout_title: "전신 A", duration_minutes: 50, session_rpe: 7, completed: true, exercise_count: 4, total_volume_kg: 5400 }], summary: "최근 1회 운동을 기록했어요." })
      } as Response);
    }
    if (path.endsWith("/v1/profiles/profile-1/meal-logs?limit=30")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ profile_id: "profile-1", meals: [{ id: "meal-log-1", profile_id: "profile-1", logged_on: "2026-07-20", name: "닭가슴살 덮밥", meal_type: "lunch", nutrition: { calories_kcal: 510, protein_g: 42, carbs_g: 55, fat_g: 12 }, confidence_label: "manual", created_at: "2026-07-20T00:00:00+00:00" }] })
      } as Response);
    }
    if (path.endsWith("/v1/profiles/profile-1/meal-logs/meal-log-1/repeat") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ confirmation: "기록했어요", remaining_calories_kcal: 1080, next_meal_suggestion: "단백질을 챙겨요.", dashboard: { date: "2026-07-20", target: { calories_kcal: 2100, protein_g: 150, carbs_g: 240, fat_g: 60 }, consumed: { calories_kcal: 1020, protein_g: 84, carbs_g: 110, fat_g: 24 }, next_meal_guidance: { deficits: [], excesses: [], menu_type_recommendations: [], explanation: "단백질을 챙겨요." }, meals: [] } })
      } as Response);
    }
    if (path.endsWith("/v1/profiles/profile-1/meal-logs/meal-log-1") && init?.method === "DELETE") {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ meal_log_id: "meal-log-1", status: "deleted" }) } as Response);
    }
    if (path.endsWith("/v1/profiles/profile-1") && init?.method === "DELETE") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ profile_id: "profile-1", status: "deleted", deleted_images: 2, deleted_meal_logs: 4 })
      } as Response);
    }
    return Promise.reject(new Error("unexpected request"));
  }) as typeof fetch;
  try {
    const client = await consentedApiClient("http://127.0.0.1:8015", "session-token");
    const dashboard = await client.getCoachDashboard("profile-1");
    const plan = await client.generateWorkoutPlan("profile-1");
    const history = await client.getWorkoutHistory("profile-1");
    const meals = await client.getMealLogs("profile-1");
    const repeated = await client.repeatMealLog("profile-1", "meal-log-1", "2026-07-20", "smoke-repeat-key");
    const mealDeletion = await client.deleteMealLog("profile-1", "meal-log-1");
    const deletion = await client.deleteProfile("profile-1");
    if (dashboard.nutrition.remaining.proteinG !== 88 || dashboard.training.nextWorkoutTitle !== "전신 B") {
      throw new Error("coach dashboard response did not map");
    }
    if (plan.daysPerWeek !== 3 || plan.days[0]?.exercises[0]?.targetRir !== 2 || plan.days[0]?.exercises[0]?.progressionAction !== "increase") {
      throw new Error("workout plan response did not map");
    }
    if (history.sessions[0]?.totalVolumeKg !== 5400 || meals.meals[0]?.nutrition.proteinG !== 42 || repeated.dashboard.consumed.proteinG !== 84 || mealDeletion.mealLogId !== "meal-log-1") {
      throw new Error("history, repeat, or deletion response did not map");
    }
    if (dashboard.meals[0]?.name !== "닭가슴살 덮밥" || deletion.deletedImages !== 2 || deletion.deletedMealLogs !== 4) {
      throw new Error("meal history or profile deletion response did not map");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function expectSelfOnlyAccountDeletion(): Promise<void> {
  const originalFetch = globalThis.fetch;
  let outcome: "deleted" | "pending" = "deleted";
  globalThis.fetch = ((url, init) => {
    if (String(url) !== "https://api.example.test/v1/account" || init?.method !== "DELETE" || init?.body !== JSON.stringify({ confirm: true })) throw new Error("account deletion must not accept owner or profile identifiers");
    if ((init.headers as Record<string, string>).Authorization !== "Bearer fixture-session") throw new Error("account deletion requires current authentication");
    return Promise.resolve({ ok: true, status: outcome === "deleted" ? 200 : 202, json: () => Promise.resolve({ status: outcome }) } as Response);
  }) as typeof fetch;
  try {
    const response = await createCalAiApiClient("https://api.example.test", "fixture-session").deleteAccount();
    if (response.status !== "deleted") throw new Error("account deletion confirmation missing");
    outcome = "pending";
    const pending = await createCalAiApiClient("https://api.example.test", "fixture-session").deleteAccount();
    if (pending.status !== "pending") throw new Error("accepted deletion must not be reported complete");
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({}) } as Response)) as typeof fetch;
    try {
      await createCalAiApiClient("https://api.example.test", "fixture-session").deleteAccount();
      throw new Error("malformed deletion response accepted");
    } catch (error) {
      if (!(error instanceof ApiClientError) || error.code !== "account_deletion_response_invalid") throw error;
    }
    globalThis.fetch = (async () => { throw new Error("offline-before-send"); }) as typeof fetch;
    try {
      await createCalAiApiClient("https://api.example.test", "fixture-session").deleteAccount();
      throw new Error("offline deletion accepted");
    } catch (error) {
      if (!(error instanceof ApiClientError) || error.code !== "network_error") throw error;
    }
  } finally { globalThis.fetch = originalFetch; }
}

async function expectOnlyReadsRetryOnce(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const client = await consentedApiClient("https://api.example.test");
  const calls: string[] = [];
  const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body } as Response);
  const waking = { detail: { code: "account_state_unavailable", message: "잠시 후 다시 시도해 주세요.", retryable: true, kind: "server" } };
  const outcome = async (run: () => Promise<unknown>, responses: Response[]): Promise<string> => {
    calls.length = 0;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push(init?.method ?? "GET");
      return responses[calls.length - 1];
    }) as typeof fetch;
    let result = "ok";
    try { await run(); } catch (error) { result = error instanceof ApiClientError ? error.code : String(error); }
    return `${result} after ${calls.length}`;
  };
  const read = () => client.getAuthenticatedProfile();
  try {
    if (await outcome(read, [reply(503, waking), reply(200, { profile_id: "profile-1" })]) !== "ok after 2") {
      throw new Error("a read must recover when the server was only waking up");
    }
    if (await outcome(read, [reply(503, waking), reply(503, waking)]) !== "account_state_unavailable after 2") {
      throw new Error("a read must stop after one retry");
    }
    if (await outcome(read, [reply(404, { detail: { ...waking.detail, code: "profile_not_found", retryable: false, kind: "not_found" } })]) !== "profile_not_found after 1") {
      throw new Error("a permanent error must not be retried");
    }
    const write = () => client.createAnalysisJob({ imageUploadId: "upload-1", mealType: "dinner" });
    if (await outcome(write, [reply(503, waking)]) !== "account_state_unavailable after 1") {
      throw new Error("a write must never be sent twice");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export async function runApiClientSmoke(): Promise<void> {
  await expectOnlyReadsRetryOnce();
  await expectNetworkError();
  await expectAuthenticatedProfileMapsResponse();
  await expectOnboardingMapsResponse();
  await expectImageUploadMapsResponse();
  await expectPresignedUploadContract();
  await expectLocalPresignedUploadSkipsNetworkPut();
  await expectProviderUnavailable();
  await expectProviderDryRun();
  await expectMalformedOutput();
  await expectValidationError();
  await expectMalformedErrorFallback();
  await expectInvalidKindFallsBackToStatus();
  await expectTimeoutStatusFallback();
  await expectCoachContractsMap();
  await expectSelfOnlyAccountDeletion();
}
