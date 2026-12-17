import { describe, expect, it } from "vitest";

import { vehicleConnectionAlert } from "../connectionAlert";

const REFUSED = "MyŠkoda refuses sign-ins for this account (your password was not rejected; ...)";

describe("vehicleConnectionAlert (#246)", () => {
  it("shows the stored reason, not a stale wrong-password error, for a car that needs the user", () => {
    const a = vehicleConnectionAlert({
      collection_enabled: true,
      connector_status: "auth_failed",
      needs_user_reauth_reason: REFUSED,
      last_error_text: "MyŠkoda email or password is incorrect — update login in Settings.",
    });
    expect(a?.level).toBe("auth");
    expect(a?.detail).toBe(REFUSED);
  });

  it("falls back to the last error, then to a generic line", () => {
    expect(vehicleConnectionAlert({ collection_enabled: true, connector_status: "token_error", last_error_text: "x" })?.detail).toBe("x");
    expect(vehicleConnectionAlert({ collection_enabled: true, connector_status: "auth_failed" })?.detail).toMatch(/reconnect/i);
  });

  it("is silent while sync is paused, and degraded after three failed cycles", () => {
    expect(vehicleConnectionAlert({ collection_enabled: false, connector_status: "auth_failed" })).toBeNull();
    const d = vehicleConnectionAlert({ collection_enabled: true, connector_status: "active", consecutive_failures: 3, last_success_at: null });
    expect(d?.level).toBe("degraded");
    expect(d?.detail).toContain("a while ago");
  });
});
