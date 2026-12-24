type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Server JSON (snake_case, null for missing) to app values (camelCase, missing left out). */
export function fromApi<T>(value: unknown): T {
  return convert(value as Json, (key) => key.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase())) as T;
}

/** App values to server JSON. Undefined fields are left out so server defaults apply. */
export function toApi(value: unknown): unknown {
  return convert(value as Json, (key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`));
}

function convert(value: Json | undefined, rename: (key: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => convert(item, rename));
  if (value === null || typeof value !== "object") return value ?? undefined;
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== null && item !== undefined).map(([key, item]) => [rename(key), convert(item, rename)])
  );
}
