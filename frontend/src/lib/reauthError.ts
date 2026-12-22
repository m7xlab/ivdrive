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

/**
 * Runs a reconnect with a hard timeout so the dialog can never spin forever (#246). Returns a
 * verdict — never throws. The caller treats a post-success refresh failure separately, so a
 * successful sign-in is not reported as an error.
 */
export async function runReauthWithTimeout(
  reauth: (signal: AbortSignal) => Promise<unknown>,
  timeoutMs = 45000,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    await reauth(ctrl.signal);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: reauthErrorMessage(ctrl.signal.aborted, err) };
  } finally {
    clearTimeout(timer);
  }
}
