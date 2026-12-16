/**
 * Battery Passport eligibility as the admin API returns it (#222).
 *
 * The verdict and its reasons are computed on the server by one function the monthly job also
 * uses; this module only labels them for the Admin UI and suggests what an admin can do about each.
 */

export type PassportReason =
  | "pdf_disabled"
  | "confidence_below_minimum"
  | "no_estimate"
  | "smtp_not_configured"
  | "already_sent_this_month";

export type PassportEligibility = {
  eligible: boolean;
  reasons: PassportReason[];
  messages: string[];
  tier: "free" | "plus" | "pro";
  tier_source: "override" | "default";
  pdf_enabled: boolean;
  pdf_enabled_source: "override" | "tier";
  min_confidence_required: "low" | "medium" | "high";
  soh_pct: number | null;
  confidence: string | null;
  estimated_at: string | null;
  smtp_configured: boolean;
  last_sent_at: string | null;
  soh_source: string;
};

export const REASON_LABELS: Record<PassportReason, string> = {
  pdf_disabled: "PDF off",
  confidence_below_minimum: "Confidence too low",
  no_estimate: "No SoH result",
  smtp_not_configured: "SMTP not configured",
  already_sent_this_month: "Sent this month",
};

const REASON_ACTIONS: Record<PassportReason, string> = {
  pdf_disabled: "Turn PDF reports on for the tier, or set a PDF override for this user.",
  confidence_below_minimum: "Lower the tier's minimum confidence, or wait for more charging data (the Battery SoH page shows each method's reason).",
  no_estimate: "Open the vehicle's Battery SoH page or run a recompute; the report uses the v2 combined result.",
  smtp_not_configured: "Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM in the server environment and restart the API.",
  already_sent_this_month: "Nothing to do: the next report goes out on the 1st of next month. A test report does not count.",
};

export function reasonLabel(code: string): string {
  return (REASON_LABELS as Record<string, string>)[code] ?? code.replace(/_/g, " ");
}

export function reasonAction(code: string): string | null {
  return (REASON_ACTIONS as Record<string, string>)[code] ?? null;
}

export type EligibilitySummary = { label: string; tone: "ok" | "warn" | "muted" };

/** One short badge for the users table. */
export function eligibilitySummary(e: PassportEligibility | null | undefined): EligibilitySummary {
  if (!e) return { label: "No vehicle", tone: "muted" };
  if (e.eligible) return { label: "Eligible", tone: "ok" };
  const n = e.reasons.length;
  return { label: n === 1 ? reasonLabel(e.reasons[0]) : `${n} reasons`, tone: "warn" };
}

/**
 * The toast after a test send that was refused: every reason with what to do about it, so the admin
 * does not have to find the Eligibility section first ("I literally see nothing", 16 Dec).
 */
export function testReportRefusedText(e: PassportEligibility | null | undefined): string {
  if (!e || e.reasons.length === 0) return "Not eligible: nothing was sent.";
  const items = e.reasons.map((code) => {
    const action = reasonAction(code);
    return action ? `${reasonLabel(code)} — ${action}` : reasonLabel(code);
  });
  return `Not eligible, nothing was sent. ${items.join(" ")}`;
}

export function formatSoh(e: Pick<PassportEligibility, "soh_pct" | "confidence"> | null | undefined): string {
  if (!e || e.soh_pct === null || e.soh_pct === undefined) return "N/A";
  return `${e.soh_pct.toFixed(2)}%${e.confidence ? ` (${e.confidence})` : ""}`;
}
