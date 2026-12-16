import { Platform } from "react-native";
import type { PurchasesPackage } from "react-native-purchases";

declare const process: {
  env: Record<string, string | undefined>;
};

/**
 * Google Play subscriptions through RevenueCat.
 *
 * The app only starts a store purchase. Pro access is decided by the API after
 * RevenueCat's webhook arrives, so a tampered client cannot unlock Pro itself.
 */
export interface ProPackage {
  readonly id: string;
  readonly title: string;
  readonly priceLabel: string;
  readonly periodLabel: string;
  readonly trialLabel?: string;
}

export type PurchaseResult = { kind: "purchased" } | { kind: "cancelled" } | { kind: "failed"; message: string };

type PurchasesModule = typeof import("react-native-purchases").default;

let configuredUserId: string | undefined;
let packagesById = new Map<string, PurchasesPackage>();

export function revenueCatApiKey(): string | undefined {
  const key = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY?.trim();
  // Only the public Google SDK key belongs in the app; secret keys stay on servers.
  return key && key.startsWith("goog_") ? key : undefined;
}

/**
 * The plan screen and every Pro mention are shown only where Pro can be bought.
 * The first iOS release ships free, before an App Store subscription exists
 * (App Store guidelines do not allow pointing iOS users to another way to pay).
 */
export function proPlanOffered(): boolean {
  return Platform.OS !== "ios";
}

export function storePurchasesSupported(): boolean {
  return Platform.OS === "android" && revenueCatApiKey() !== undefined;
}

function loadPurchases(): PurchasesModule | undefined {
  if (!storePurchasesSupported()) {
    return undefined;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require("react-native-purchases") as typeof import("react-native-purchases")).default;
  } catch {
    return undefined;
  }
}

/** Configure once per signed-in account so webhooks carry our own user id. */
export async function connectPurchases(userId: string): Promise<boolean> {
  const purchases = loadPurchases();
  const apiKey = revenueCatApiKey();
  if (!purchases || !apiKey || !userId) {
    return false;
  }
  if (configuredUserId === undefined) {
    purchases.configure({ apiKey, appUserID: userId });
  } else if (configuredUserId !== userId) {
    await purchases.logIn(userId);
  }
  configuredUserId = userId;
  return true;
}

export async function disconnectPurchases(): Promise<void> {
  const purchases = loadPurchases();
  if (purchases && configuredUserId !== undefined) {
    configuredUserId = undefined;
    packagesById = new Map();
    try {
      await purchases.logOut();
    } catch {
      // Logging out an already-anonymous user is harmless.
    }
  }
}

export async function loadProPackages(): Promise<ProPackage[]> {
  const purchases = loadPurchases();
  if (!purchases || configuredUserId === undefined) {
    return [];
  }
  const offerings = await purchases.getOfferings();
  const available = offerings.current?.availablePackages ?? [];
  packagesById = new Map(available.map((item) => [item.identifier, item]));
  return available.map(toProPackage);
}

export async function purchaseProPackage(packageId: string): Promise<PurchaseResult> {
  const purchases = loadPurchases();
  const selected = packagesById.get(packageId);
  if (!purchases || !selected) {
    return { kind: "failed", message: "결제 상품을 다시 불러온 뒤 시도해 주세요." };
  }
  try {
    await purchases.purchasePackage(selected);
    return { kind: "purchased" };
  } catch (error: unknown) {
    if (isUserCancelled(error)) {
      return { kind: "cancelled" };
    }
    return { kind: "failed", message: "결제를 완료하지 못했어요. 결제 수단을 확인한 뒤 다시 시도해 주세요." };
  }
}

export async function restoreProPurchases(): Promise<boolean> {
  const purchases = loadPurchases();
  if (!purchases || configuredUserId === undefined) {
    return false;
  }
  await purchases.restorePurchases();
  return true;
}

function isUserCancelled(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { userCancelled?: unknown }).userCancelled === true;
}

export function toProPackage(item: PurchasesPackage): ProPackage {
  const product = item.product;
  const intro = product.introPrice;
  return {
    id: item.identifier,
    title: periodTitle(item.packageType, product.subscriptionPeriod),
    priceLabel: product.priceString,
    periodLabel: periodLabel(product.subscriptionPeriod),
    trialLabel: intro && intro.price === 0 ? `${intro.periodNumberOfUnits}${unitLabel(intro.periodUnit)} 무료 체험` : undefined
  };
}

function periodTitle(packageType: string, period: string | null): string {
  if (packageType === "ANNUAL" || period === "P1Y") return "연간 Pro";
  if (packageType === "MONTHLY" || period === "P1M") return "월간 Pro";
  if (packageType === "WEEKLY" || period === "P1W") return "주간 Pro";
  return "Pro";
}

export function periodLabel(period: string | null): string {
  switch (period) {
    case "P1W":
      return "매주 자동 갱신";
    case "P1M":
      return "매월 자동 갱신";
    case "P3M":
      return "3개월마다 자동 갱신";
    case "P6M":
      return "6개월마다 자동 갱신";
    case "P1Y":
      return "매년 자동 갱신";
    default:
      return "자동 갱신";
  }
}

function unitLabel(unit: string): string {
  switch (unit) {
    case "DAY":
      return "일";
    case "WEEK":
      return "주";
    case "MONTH":
      return "개월";
    case "YEAR":
      return "년";
    default:
      return "";
  }
}
