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
