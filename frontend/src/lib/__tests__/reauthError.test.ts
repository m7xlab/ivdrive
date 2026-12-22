import { describe, expect, it } from "vitest";
import { reauthErrorMessage } from "../reauthError";

describe("reauthErrorMessage (#246)", () => {
  it("aborted (timeout) wins over any error and names the rate-limit", () => {
    const msg = reauthErrorMessage(true, new Error("whatever"));
    expect(msg).toContain("timed out");
    expect(msg).toContain("rate-limiting");
  });
  it("surfaces the server error message when not aborted", () => {
    expect(reauthErrorMessage(false, new Error("MyŠkoda refused the sign-in (HTTP 403)."))).toBe(
      "MyŠkoda refused the sign-in (HTTP 403).",
    );
  });
  it("falls back for a non-Error rejection", () => {
    expect(reauthErrorMessage(false, "boom")).toBe("Re-authentication failed.");
  });
});

import { afterEach, beforeEach, vi } from "vitest";
import { runReauthWithTimeout } from "../reauthError";

describe("runReauthWithTimeout (#246: the dialog never hangs)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("aborts and returns a timeout message when the reconnect never resolves", async () => {
    let aborted = false;
    const reauth = (signal: AbortSignal) =>
      new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => { aborted = true; reject(new DOMException("aborted", "AbortError")); });
      });
    const p = runReauthWithTimeout(reauth, 45000);
    await vi.advanceTimersByTimeAsync(45000);
    const res = await p;
    expect(aborted).toBe(true);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("timed out");
  });

  it("returns ok when the reconnect resolves in time", async () => {
    const res = await runReauthWithTimeout(async () => {}, 45000);
    expect(res.ok).toBe(true);
  });
});
