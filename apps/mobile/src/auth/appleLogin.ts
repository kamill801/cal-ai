import type { Session, SupabaseClient } from "@supabase/supabase-js";
import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import { Platform } from "react-native";

export type AppleLoginResult = "signed_in" | "cancelled";

/** Sign in with Apple is offered on iOS only (App Store guideline 4.8 alongside Kakao login). */
export async function isAppleLoginAvailable(): Promise<boolean> {
  if (Platform.OS !== "ios") return false;
  try {
    return await AppleAuthentication.isAvailableAsync();
  } catch {
    return false;
  }
}

/**
 * Native Apple sign-in, then a Supabase session from Apple's identity token.
 * Apple receives the SHA-256 of a one-time nonce; Supabase gets the raw nonce to check it.
 */
export async function signInWithApple(client: SupabaseClient): Promise<AppleLoginResult> {
  const rawNonce = Crypto.randomUUID();
  const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, rawNonce);
  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
      nonce: hashedNonce
    });
  } catch (error) {
    if (isAppleCancel(error)) return "cancelled";
    throw error;
  }
  if (!credential.identityToken) {
    throw new Error("apple_identity_token_missing");
  }
  const { error } = await client.auth.signInWithIdToken({ provider: "apple", token: credential.identityToken, nonce: rawNonce });
  if (error) {
    throw error;
  }
  // Apple shares the name only on the first sign-in, so keep it on the account right away.
  const fullName = credential.fullName ? AppleAuthentication.formatFullName(credential.fullName).trim() : "";
  if (fullName) {
    await client.auth.updateUser({ data: { full_name: fullName } }).catch(() => undefined);
  }
  return "signed_in";
}

/** Whether this Supabase user ever signed in with Apple (their Apple grant must be revoked on deletion). */
export function usesAppleSignIn(session: Session | undefined): boolean {
  const metadata = session?.user.app_metadata ?? {};
  const providers: unknown = metadata.providers;
  return metadata.provider === "apple" || (Array.isArray(providers) && providers.includes("apple"));
}

/**
 * Asks Apple to confirm the user again and returns a fresh one-time authorization code,
 * which the server exchanges and revokes during account deletion (guideline 5.1.1(v)).
 */
export async function requestAppleAuthorizationCode(): Promise<string | "cancelled"> {
  try {
    const credential = await AppleAuthentication.signInAsync({ requestedScopes: [] });
    if (!credential.authorizationCode) throw new Error("apple_authorization_code_missing");
    return credential.authorizationCode;
  } catch (error) {
    if (isAppleCancel(error)) return "cancelled";
    throw error;
  }
}

export function isAppleCancel(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ERR_REQUEST_CANCELED";
}
