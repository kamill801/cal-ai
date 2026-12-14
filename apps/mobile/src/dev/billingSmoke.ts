import type { PurchasesPackage } from "react-native-purchases";
import { periodLabel, purchaseProPackage, revenueCatApiKey, storePurchasesSupported, toProPackage } from "../billing/purchases";

declare const process: {
  env: Record<string, string | undefined>;
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`billing smoke failed: ${message}`);
}

export async function runBillingSmoke(): Promise<void> {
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
      priceString: "₩9,900",
      subscriptionPeriod: "P1M",
      introPrice: { price: 0, priceString: "₩0", cycles: 1, period: "P7D", periodUnit: "DAY", periodNumberOfUnits: 7 }
    }
  } as unknown as PurchasesPackage);
  assert(monthly.title === "월간 Pro", "monthly title");
  assert(monthly.priceLabel === "₩9,900", "store price is shown as-is");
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
