/**
 * Message shown when a MyŠkoda reconnect fails. Split out so the abort-vs-error branch is
 * unit-tested without rendering the whole Settings page (#246).
 */
export function reauthErrorMessage(aborted: boolean, err: unknown): string {
  if (aborted) {
    return "Sign-in timed out. MyŠkoda may be rate-limiting this account — wait a while before trying once more.";
  }
  return err instanceof Error ? err.message : "Re-authentication failed.";
}
