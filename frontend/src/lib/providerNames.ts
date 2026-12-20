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

/** Trimmed, inner whitespace collapsed; "" when nothing is left. */
export function cleanProviderName(name: string | null | undefined): string {
  return (name ?? "").split(/\s+/).filter(Boolean).join(" ");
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
