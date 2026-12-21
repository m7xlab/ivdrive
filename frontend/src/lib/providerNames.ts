/**
 * Charging provider names, as the backend groups and stores them
 * (backend/app/services/charging_providers.py: provider_key, clean_provider_name).
 */

/** One provider the user already uses: GET /vehicles/{id}/charging/providers. */
export interface UserProvider {
  provider_key: string;
  name: string;
  sessions_count: number;
  last_used: string | null;
  spellings?: Record<string, number>;
}

/**
 * Python's str.split() whitespace, the set the backend (clean_provider_name) and migration
 * d4f6b8a0c2e4 collapse. Not JS `\s`: that also takes U+FEFF and misses U+0085 and U+001C-U+001F.
 */
const PY_WHITESPACE = /[\t\n\v\f\r\u001c-\u001f \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;

/** Trimmed, inner whitespace collapsed; "" when nothing is left. */
export function cleanProviderName(name: string | null | undefined): string {
  return (name ?? "").split(PY_WHITESPACE).filter(Boolean).join(" ");
}

/** The grouping key: NFKC, case folded, letters and digits only. "" when there are none. */
export function providerKey(name: string | null | undefined): string {
  return (name ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The user's provider the typed name groups with (same key), or null. */
export function matchingProvider(typed: string, providers: UserProvider[]): UserProvider | null {
  const key = providerKey(typed);
  if (!key) return null;
  return providers.find((p) => p.provider_key === key || providerKey(p.name) === key) ?? null;
}

/**
 * Providers to offer for what is typed, most used first (the order they came in). Empty input
 * offers them all; otherwise a provider is kept when its name or key contains the typed text.
 */
export function filterProviders(typed: string, providers: UserProvider[]): UserProvider[] {
  const text = cleanProviderName(typed).toLowerCase();
  if (!text) return providers;
  const key = providerKey(typed);
  return providers.filter((p) => p.name.toLowerCase().includes(text) || (key !== "" && providerKey(p.name).includes(key)));
}

/** "1 charge" / "12 charges". */
export function chargesLabel(count: number): string {
  return `${count} ${count === 1 ? "charge" : "charges"}`;
}
