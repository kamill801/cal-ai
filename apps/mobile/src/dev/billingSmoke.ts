import type { PurchasesPackage } from "react-native-purchases";
import { ApiClientError, createCalAiApiClient } from "../api";
import { dailyAnalysisUsageTitle } from "../billing/analysisQuota";
import { DAILY_ANALYSIS_LIMIT_CODE, titleForApiError } from "../flow/scanToSaveErrors";
import { Platform } from "react-native";
import { periodLabel, proPlanOffered, purchaseProPackage, revenueCatApiKey, storePurchasesSupported, toProPackage } from "../billing/purchases";

declare const process: {
  env: Record<string, string | undefined>;
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`billing smoke failed: ${message}`);
}

function respondWith(status: number, body: unknown): typeof fetch {
  return (async () => ({ ok: status < 400, status, json: async () => body }) as Response) as typeof fetch;
}

async function runAnalysisQuotaApiSmoke(): Promise<void> {
  const previousFetch = globalThis.fetch;
  try {
    const client = createCalAiApiClient("http://127.0.0.1:8015", "token");
    globalThis.fetch = respondWith(200, {
      policy_version: "fixture-current", health_data_consent: true, analytics_consent: false, consented_at: "2026-12-16T00:00:00Z"
    });
    await client.getPrivacyConsent();
    globalThis.fetch = respondWith(200, {
      plan: "beta", status: "active", checkout_available: true, provider: "revenuecat", message: "m",
      entitled: false, current_period_end: null, daily_analysis_limit: 2, daily_analyses_used: 1
    });
    const limited = await client.getBillingStatus();
    assert(limited.dailyAnalysisLimit === 2 && limited.dailyAnalysesUsed === 1, "daily usage is mapped");
    globalThis.fetch = respondWith(200, { plan: "pro", status: "active", checkout_available: true, message: "m", entitled: true });
    const pro = await client.getBillingStatus();
    assert(pro.dailyAnalysisLimit === undefined && pro.dailyAnalysesUsed === 0, "older or unlimited responses mean no limit");

    const message = "오늘 무료 사진 분석 2회를 모두 썼어요. 내일 다시 이용하거나 Pro로 제한 없이 분석할 수 있어요.";
    globalThis.fetch = respondWith(429, { detail: { code: DAILY_ANALYSIS_LIMIT_CODE, message, retryable: false, kind: "validation" } });
    try {
      await client.createAnalysisJob({ imageUploadId: "upload-1", mealType: "lunch" });
      throw new Error("billing smoke failed: expected the daily limit error");
    } catch (error) {
      assert(error instanceof ApiClientError, "limit is an API error");
      assert(error.code === DAILY_ANALYSIS_LIMIT_CODE && error.status === 429, "limit code and status are kept");
      assert(error.userMessage === message && error.retryable === false, "server message is shown and retry is off");
    }
  } finally {
    globalThis.fetch = previousFetch;
  }
}

function runProOfferSmoke(): void {
  const platform = Platform as { OS: string };
  const previous = platform.OS;
  try {
    platform.OS = "ios";
    assert(!proPlanOffered(), "first iOS release ships free without Pro");
    platform.OS = "android";
    assert(proPlanOffered(), "Android keeps the plan screen");
  } finally {
    platform.OS = previous;
  }
}

export async function runBillingSmoke(): Promise<void> {
  runProOfferSmoke();
  await runAnalysisQuotaApiSmoke();
  assert(dailyAnalysisUsageTitle(2, 0) === "오늘 무료 사진 분석 2회 남았어요", "fresh day shows the full allowance");
  assert(dailyAnalysisUsageTitle(2, 1) === "오늘 무료 사진 분석 1회 남았어요", "one analysis used");
  assert(dailyAnalysisUsageTitle(2, 3) === "오늘 무료 사진 분석을 모두 썼어요", "never shows a negative count");
  assert(titleForApiError("validation", DAILY_ANALYSIS_LIMIT_CODE) === "오늘 무료 사진 분석을 모두 썼어요", "limit error has its own title");
  assert(titleForApiError("validation", "validation_error") === "요청 형식을 확인해 주세요", "other validation errors unchanged");

  const previous = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY;
  try {
    process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY = "sk_secret_must_never_ship";
    assert(revenueCatApiKey() === undefined, "secret keys are rejected");
    process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY = "goog_publicKeyForTests";
    assert(revenueCatApiKey() === "goog_publicKeyForTests", "public Google SDK key is accepted");
    // The smoke harness runs as web, where Play purchases must stay off.
    assert(!storePurchasesSupported(), "store purchases are Android only");
    const unavailable = await purchaseProPackage("monthly");
    assert(unavailable.kind === "failed", "purchase without loaded packages fails safely");
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY;
    else process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY = previous;
  }

  const monthly = toProPackage({
    identifier: "$rc_monthly",
    packageType: "MONTHLY",
    product: {
      priceString: "₩5,900",
      subscriptionPeriod: "P1M",
      introPrice: { price: 0, priceString: "₩0", cycles: 1, period: "P7D", periodUnit: "DAY", periodNumberOfUnits: 7 }
    }
  } as unknown as PurchasesPackage);
  assert(monthly.title === "월간 Pro", "monthly title");
  assert(monthly.priceLabel === "₩5,900", "store price is shown as-is");
  assert(monthly.periodLabel === "매월 자동 갱신", "renewal period is disclosed");
  assert(monthly.trialLabel === "7일 무료 체험", "free trial is labelled");

  const annual = toProPackage({
    identifier: "$rc_annual",
    packageType: "ANNUAL",
    product: { priceString: "₩59,000", subscriptionPeriod: "P1Y", introPrice: null }
  } as unknown as PurchasesPackage);
  assert(annual.title === "연간 Pro" && annual.trialLabel === undefined, "annual without trial");
  assert(periodLabel(null) === "자동 갱신", "unknown period still discloses renewal");
}
