import { describe, it, expect } from "vitest";
import {
  REASON_LABELS,
  eligibilitySummary,
  formatSoh,
  reasonAction,
  testReportRefusedText,
  reasonLabel,
  type PassportEligibility,
  type PassportReason,
} from "../passportEligibility";

const base: PassportEligibility = {
  eligible: true,
  reasons: [],
  messages: [],
  tier: "plus",
  tier_source: "override",
  pdf_enabled: true,
  pdf_enabled_source: "tier",
  min_confidence_required: "medium",
  soh_pct: 95.29,
  confidence: "medium",
  estimated_at: "2026-12-01T03:30:00+00:00",
  smtp_configured: true,
  last_sent_at: null,
  soh_source: "battery_health_analytics (method 'combined', computed by battery_health_v2)",
};

const ALL: PassportReason[] = [
  "pdf_disabled", "confidence_below_minimum", "no_estimate", "smtp_not_configured", "already_sent_this_month",
];

describe("passport eligibility labels", () => {
  it("has a short label and an action for every reason the API can return", () => {
    for (const code of ALL) {
      expect(REASON_LABELS[code]).toBeTruthy();
      expect(reasonLabel(code)).toBe(REASON_LABELS[code]);
      expect(reasonAction(code)).toBeTruthy();
    }
  });

  it("falls back to a readable label for a reason it does not know yet", () => {
    expect(reasonLabel("vehicle_archived")).toBe("vehicle archived");
    expect(reasonAction("vehicle_archived")).toBeNull();
  });

  it("summarises an eligible vehicle, one reason, many reasons and no vehicle", () => {
    expect(eligibilitySummary(base)).toEqual({ label: "Eligible", tone: "ok" });
    expect(eligibilitySummary({ ...base, eligible: false, reasons: ["pdf_disabled"] }))
      .toEqual({ label: "PDF off", tone: "warn" });
    expect(eligibilitySummary({ ...base, eligible: false, reasons: ["pdf_disabled", "confidence_below_minimum"] }))
      .toEqual({ label: "2 reasons", tone: "warn" });
    expect(eligibilitySummary(null)).toEqual({ label: "No vehicle", tone: "muted" });
  });

  it("shows N/A for a missing result instead of a number", () => {
    expect(formatSoh(base)).toBe("95.29% (medium)");
    expect(formatSoh({ soh_pct: null, confidence: "low" })).toBe("N/A");
    expect(formatSoh(null)).toBe("N/A");
  });
});

describe("testReportRefusedText", () => {
  it("names every reason and what to do, so the toast alone explains the refusal", () => {
    const e: PassportEligibility = {
      eligible: false, reasons: ["pdf_disabled"], messages: ["PDF reports are off for this user: tier free."],
      tier: "free", tier_source: "default", pdf_enabled: false, pdf_enabled_source: "tier",
      min_confidence_required: "medium", soh_pct: 86.7, confidence: "medium", estimated_at: null,
      smtp_configured: false, last_sent_at: null, soh_source: "v2",
    };
    expect(testReportRefusedText(e)).toBe(
      "Not eligible, nothing was sent. PDF off — Turn PDF reports on for the tier, or set a PDF override for this user.",
    );
    expect(testReportRefusedText({ ...e, reasons: ["pdf_disabled", "smtp_not_configured"] })).toContain("SMTP not configured — Set SMTP_HOST");
    expect(testReportRefusedText(null)).toBe("Not eligible: nothing was sent.");
  });
});
