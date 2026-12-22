"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import {
  BatteryCharging, Crown, Zap, Sparkles, Edit2, Save, X, Loader2, RefreshCw,
  Mail, MailX, FileText, Send, Check, AlertCircle, Eraser, Info,
} from "lucide-react";
import { api } from "@/lib/api";
import { useConfirm, useToast } from "@/components/ui/feedback";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import {
  eligibilitySummary, formatSoh, reasonAction, reasonLabel, testReportRefusedText, type PassportEligibility,
} from "./passportEligibility";

type Tier = "free" | "plus" | "pro";
type Confidence = "low" | "medium" | "high";
type Frequency = "daily" | "weekly" | "monthly";

type TierConfig = {
  tier: Tier;
  pdf_enabled: boolean;
  alerts_enabled: boolean;
  resale_calc_enabled: boolean;
  estimate_frequency: Frequency;
  min_confidence_required: Confidence;
  monthly_price_eur: number;
  description: string;
  updated_at: string;
};

type UserRow = {
  user_id: string;
  email: string;
  display_name: string | null;
  is_superuser: boolean;
  user_vehicle_id: string | null;
  vehicle_name: string | null;
  battery_capacity_kwh: number | null;
  tier_override: Tier | null;
  pdf_enabled_override: boolean | null;
  alerts_enabled_override: boolean | null;
  note: string | null;
  override_updated_at: string | null;
  effective_tier: Tier;
  effective_pdf_enabled: boolean;
  effective_alerts_enabled: boolean;
  has_override: boolean;
  min_confidence_required: Confidence;
  latest_soh_pct: number | null;
  latest_confidence: string | null;
  latest_computed_at: string | null;
  last_sent_at: string | null;
  open_alerts: number | null;
  eligibility: PassportEligibility | null;
};

type Report = {
  id: string;
  user_id: string | null;
  user_vehicle_id: string | null;
  event_at: string;
  email: string | null;
  vehicle_name: string | null;
  is_test: boolean;
  tier: string | null;
  recipient_kind: "owner" | "admin";
  triggered_by_email: string | null;
  pdf_size_bytes: number | null;
  download_url_provided: boolean;
};

type Summary = {
  days: number;
  smtp_configured: boolean;
  soh_source: string;
  events: { event_type: string; n: number; unique_users: number; unique_vehicles: number }[];
  vehicles_total?: number;
  sent_this_month?: number;
  reports_total?: number;
};

type OverrideDraft = {
  userId: string;
  tier: "" | Tier;                 // "" = tier default (free)
  pdf: "" | "on" | "off";          // "" = tier default
  alerts: "" | "on" | "off";
  note: string;
};

type TestResult = {
  vehicleId: string;
  sent: boolean;
  recipient: string;
  eligibility: PassportEligibility;
};

const fmtDate = (s: string | null | undefined) => (s ? new Date(s).toLocaleString() : "—");

export function BatteryPassportPanel() {
  const confirm = useConfirm();
  const toast = useToast();
  const [tiers, setTiers] = useState<TierConfig[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [editingTier, setEditingTier] = useState<Tier | null>(null);
  const [savingTier, setSavingTier] = useState(false);
  const [draft, setDraft] = useState<OverrideDraft | null>(null);
  // The override editor renders as a section below the table; without this it opened off-screen
  // and clicking "Override" looked like it did nothing. Bring it into view when it opens.
  const overrideRef = useRef<HTMLElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  // Read the motion preference through a ref so toggling it mid-edit cannot re-fire the effect
  // and steal focus — the editor is only scrolled/focused when it actually opens. The ref is
  // written in an effect (not during render) to satisfy react-hooks lint.
  const reducedMotionRef = useRef(reducedMotion);
  useEffect(() => { reducedMotionRef.current = reducedMotion; }, [reducedMotion]);
  useEffect(() => {
    if (!draft) return;
    const el = overrideRef.current;
    el?.scrollIntoView({ behavior: reducedMotionRef.current ? "auto" : "smooth", block: "center" });
    // Also move keyboard focus into the editor so keyboard/screen-reader users land there, not
    // just sighted users (the section is focusable via tabIndex=-1).
    el?.focus({ preventScroll: true });
  }, [draft?.userId]);
  const [savingOverride, setSavingOverride] = useState(false);
  const [selectedVehicle, setSelectedVehicle] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [showTests, setShowTests] = useState(true);

  // loadAll only fetches; apply only sets state. The mount effect wires them through .then
  // callbacks so no setState runs synchronously in the effect body.
  const loadAll = useCallback(async () => {
    const [t, u, r, s] = await Promise.all([
      api.adminListBatteryTiers(),
      api.adminListBatteryUsers(),
      api.adminListBatteryReports({ limit: 100 }),
      api.adminGetBatteryUsageSummary().catch(() => null),
    ]);
    return { t, u, r, s };
  }, []);

  const apply = useCallback((d: Awaited<ReturnType<typeof loadAll>> | null) => {
    if (d) {
      setTiers(Array.isArray(d.t) ? d.t : []);
      setUsers(Array.isArray(d.u) ? d.u : []);
      setReports(Array.isArray(d.r) ? d.r : []);
      setSummary(d.s && typeof d.s === "object" ? d.s : null);
    }
    setLoading(false);
    setLoaded(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadAll()
      .then((d) => { if (!cancelled) apply(d); })
      .catch((e) => { if (!cancelled) { console.error("Battery Passport panel load failed:", e); apply(null); } });
    return () => { cancelled = true; };
  }, [loadAll, apply]);

  const fetchAll = useCallback(async () => {
    try {
      apply(await loadAll());
    } catch (e) {
      console.error("Battery Passport panel load failed:", e);
      toast.error(`Failed to load: ${(e as Error).message}`);
      apply(null);
    }
  }, [loadAll, apply, toast]);

  const refresh = () => { setLoading(true); fetchAll(); };

  const handleSaveTier = async (tier: Tier, d: TierConfig) => {
    setSavingTier(true);
    try {
      await api.adminUpdateBatteryTier(tier, {
        pdf_enabled: d.pdf_enabled,
        alerts_enabled: d.alerts_enabled,
        resale_calc_enabled: d.resale_calc_enabled,
        estimate_frequency: d.estimate_frequency,
        min_confidence_required: d.min_confidence_required,
        monthly_price_eur: Number(d.monthly_price_eur) || 0,
        description: d.description,
      });
      setEditingTier(null);
      await fetchAll();
      toast.success(`Tier "${tier}" saved`);
    } catch (e) {
      toast.error(`Failed to save tier: ${(e as Error).message}`);
    } finally {
      setSavingTier(false);
    }
  };

  const openOverride = (u: UserRow) => setDraft({
    userId: u.user_id,
    tier: u.tier_override ?? "",
    pdf: u.pdf_enabled_override === null ? "" : u.pdf_enabled_override ? "on" : "off",
    alerts: u.alerts_enabled_override === null ? "" : u.alerts_enabled_override ? "on" : "off",
    note: u.note ?? "",
  });

  const handleSaveOverride = async () => {
    if (!draft) return;
    setSavingOverride(true);
    try {
      await api.adminUpdateBatteryUserOverride(draft.userId, {
        tier_override: draft.tier === "" ? null : draft.tier,
        pdf_enabled_override: draft.pdf === "" ? null : draft.pdf === "on",
        alerts_enabled_override: draft.alerts === "" ? null : draft.alerts === "on",
        note: draft.note.trim() === "" ? null : draft.note.trim(),
      });
      setDraft(null);
      await fetchAll();
      toast.success("Override saved");
    } catch (e) {
      toast.error(`Failed to save override: ${(e as Error).message}`);
    } finally {
      setSavingOverride(false);
    }
  };

  const handleClearOverride = async (u: UserRow) => {
    if (!(await confirm({
      title: "Clear override?",
      message: `${u.email} goes back to the tier defaults (free unless changed).`,
      confirmText: "Clear",
    }))) return;
    try {
      await api.adminClearBatteryUserOverride(u.user_id);
      if (draft?.userId === u.user_id) setDraft(null);
      await fetchAll();
      toast.success("Override cleared");
    } catch (e) {
      toast.error(`Failed to clear override: ${(e as Error).message}`);
    }
  };

  const handleTestReport = async (u: UserRow) => {
    if (!u.user_vehicle_id) return;
    setTesting(u.user_vehicle_id);
    setTestResult(null);
    try {
      const res = await api.adminSendBatteryTestReport(u.user_vehicle_id);
      setTestResult({ vehicleId: u.user_vehicle_id, sent: !!res.sent, recipient: res.recipient, eligibility: res.eligibility });
      setSelectedVehicle(u.user_vehicle_id);
      if (res.sent) toast.success(`Test report sent to ${res.recipient}`);
      else toast.warning(testReportRefusedText(res.eligibility));
      await fetchAll();
    } catch (e) {
      toast.error(`Test report failed: ${(e as Error).message}`);
    } finally {
      setTesting(null);
    }
  };

  const selected = users.find((u) => u.user_vehicle_id && u.user_vehicle_id === selectedVehicle) ?? null;
  const vehicles = users.filter((u) => u.user_vehicle_id);
  const eligibleCount = vehicles.filter((u) => u.eligibility?.eligible).length;
  const now = new Date();
  // The lists are capped (200 vehicles / 100 reports); the server counts are exact.
  const sentThisMonth = summary?.sent_this_month ?? reports.filter((r) => {
    const d = new Date(r.event_at);
    return !r.is_test && d.getUTCFullYear() === now.getUTCFullYear() && d.getUTCMonth() === now.getUTCMonth();
  }).length;
  const vehiclesTotal = summary?.vehicles_total ?? vehicles.length;
  const eligibilityIsPartial = vehiclesTotal > vehicles.length;
  const visibleReports = showTests ? reports : reports.filter((r) => !r.is_test);

  if (loading && !loaded) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 text-iv-muted animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold text-iv-text flex items-center gap-2">
            <BatteryCharging className="w-5 h-5 text-iv-green" />
            Battery Passport
          </h2>
          <p className="text-sm text-iv-muted mt-1">
            Monthly SoH report by email (1st of the month, 09:00 UTC). Tiers, per-user overrides, who is eligible and why not, and the report history.
          </p>
        </div>
        <button type="button" onClick={refresh} disabled={loading}
          className="flex items-center gap-1.5 text-sm text-iv-muted hover:text-iv-text transition-colors disabled:opacity-50">
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <SummaryCard label="SMTP" value={summary ? (summary.smtp_configured ? "configured" : "not configured") : "—"}
          sub={summary?.smtp_configured ? "reports can be emailed" : "no report can be sent"}
          icon={summary?.smtp_configured ? <Mail className="w-4 h-4" /> : <MailX className="w-4 h-4" />}
          color={summary?.smtp_configured ? "green" : "amber"} />
        <SummaryCard label="Eligible now" value={`${eligibleCount} / ${vehicles.length}`}
          sub={eligibilityIsPartial ? `of the first ${vehicles.length} of ${vehiclesTotal} vehicles` : "vehicles the job would email today"}
          icon={<Check className="w-4 h-4" />} color="blue" />
        <SummaryCard label="Sent this month" value={sentThisMonth} sub={`${summary?.reports_total ?? reports.length} in history`}
          icon={<FileText className="w-4 h-4" />} color="purple" />
        <SummaryCard label="SoH source" value="v2 combined" sub="battery_health_analytics, same as the Battery SoH page"
          icon={<Info className="w-4 h-4" />} color="green" />
      </div>

      {/* Tier configs */}
      <section>
        <h3 className="text-sm font-semibold text-iv-muted uppercase tracking-wide mb-3">Tier Configuration</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {tiers.map((t) => (
            <TierCard key={t.tier} tier={t} isEditing={editingTier === t.tier}
              onEdit={() => setEditingTier(t.tier)} onCancel={() => setEditingTier(null)}
              onSave={(d) => handleSaveTier(t.tier, d)} saving={savingTier} />
          ))}
          {tiers.length === 0 && (
            <p className="text-sm text-amber-400 md:col-span-3">
              No tier rows found. Run <code className="font-mono">python -m app.scripts.init_db</code> once (it seeds free / plus / pro), or restart the API.
            </p>
          )}
        </div>
      </section>

      {/* Users */}
      <section>
        <h3 className="text-sm font-semibold text-iv-muted uppercase tracking-wide mb-3">Users ({users.length})</h3>
        <div className="bg-iv-surface/40 rounded-lg border border-iv-border/50 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-iv-surface/70 text-iv-muted text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left px-3 py-2">User</th>
                <th className="text-left px-3 py-2">Vehicle</th>
                <th className="text-left px-3 py-2">Tier</th>
                <th className="text-left px-3 py-2">PDF</th>
                <th className="text-left px-3 py-2">SoH (v2)</th>
                <th className="text-left px-3 py-2">Eligible</th>
                <th className="text-left px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const summ = eligibilitySummary(u.eligibility);
                const isSelected = !!u.user_vehicle_id && u.user_vehicle_id === selectedVehicle;
                return (
                  <tr key={`${u.user_id}-${u.user_vehicle_id ?? "none"}`}
                    className={`border-t border-iv-border/30 hover:bg-iv-surface/30 ${isSelected ? "bg-iv-surface/40" : ""}`}>
                    <td className="px-3 py-2">
                      <div className="text-iv-text">{u.display_name || u.email}</div>
                      <div className="text-xs text-iv-muted">{u.email}{u.is_superuser ? " · admin" : ""}</div>
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {u.user_vehicle_id ? (
                        <>
                          <div className="text-iv-text">{u.vehicle_name || "(unnamed)"}</div>
                          <div className="text-iv-muted">{u.battery_capacity_kwh ? `${u.battery_capacity_kwh} kWh` : "no capacity"}</div>
                        </>
                      ) : <span className="text-iv-muted">—</span>}
                    </td>
                    <td className="px-3 py-2">
                      <TierBadge tier={u.effective_tier} />
                      {u.tier_override && <div className="text-[10px] text-amber-400 mt-0.5">override</div>}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <span className={u.effective_pdf_enabled ? "text-emerald-400" : "text-iv-muted"}>{u.effective_pdf_enabled ? "on" : "off"}</span>
                      <span className="text-iv-muted"> · {u.pdf_enabled_override === null ? "tier" : "override"}</span>
                      <div className="text-[10px] text-iv-muted">min {u.min_confidence_required}</div>
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {u.user_vehicle_id ? (
                        <>
                          <div className="text-iv-text">{formatSoh({ soh_pct: u.latest_soh_pct, confidence: u.latest_confidence })}</div>
                          <div className="text-iv-muted">{u.latest_computed_at ? fmtDate(u.latest_computed_at) : "no result yet"}</div>
                        </>
                      ) : <span className="text-iv-muted">—</span>}
                    </td>
                    <td className="px-3 py-2">
                      <button type="button" disabled={!u.user_vehicle_id}
                        onClick={() => { setSelectedVehicle(u.user_vehicle_id); setTestResult(null); }}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium disabled:opacity-60 ${
                          summ.tone === "ok" ? "bg-emerald-500/20 text-emerald-400"
                            : summ.tone === "warn" ? "bg-amber-500/20 text-amber-400" : "bg-slate-500/20 text-slate-300"}`}>
                        {summ.label}
                      </button>
                      {u.last_sent_at && <div className="text-[10px] text-iv-muted mt-0.5">last sent {fmtDate(u.last_sent_at)}</div>}
                    </td>
                    <td className="px-3 py-2 text-xs whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => openOverride(u)} title="Set a per-user override"
                          className="text-blue-400 hover:underline">Override</button>
                        {u.has_override && (
                          <button type="button" onClick={() => handleClearOverride(u)} title="Back to the tier defaults"
                            className="text-iv-muted hover:text-iv-text"><Eraser className="w-3.5 h-3.5" /></button>
                        )}
                        {u.user_vehicle_id && (
                          <button type="button" onClick={() => handleTestReport(u)} disabled={testing !== null}
                            title="Run the same eligibility check and email the PDF to your own address"
                            className="flex items-center gap-1 text-iv-muted hover:text-iv-text disabled:opacity-50">
                            {testing === u.user_vehicle_id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                            Test
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {users.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-6 text-center text-iv-muted text-sm">No users.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Override editor */}
      {draft && (() => {
        const u = users.find((x) => x.user_id === draft.userId);
        return (
          <section ref={overrideRef} tabIndex={-1} aria-label="Override editor" className="bg-iv-surface/40 border border-iv-cyan/40 rounded-lg p-4 scroll-mt-20 outline-none">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-iv-text">Override for {u?.email ?? draft.userId}</h3>
              <button type="button" onClick={() => setDraft(null)} className="text-iv-muted hover:text-iv-text"><X className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <Select label="Tier" value={draft.tier} onChange={(v) => setDraft({ ...draft, tier: v as OverrideDraft["tier"] })}
                options={[["", "tier default (free)"], ["free", "free"], ["plus", "plus"], ["pro", "pro"]]} />
              <Select label="PDF report" value={draft.pdf} onChange={(v) => setDraft({ ...draft, pdf: v as OverrideDraft["pdf"] })}
                options={[["", "tier default"], ["on", "on"], ["off", "off"]]} />
              <Select label="Alerts" value={draft.alerts} onChange={(v) => setDraft({ ...draft, alerts: v as OverrideDraft["alerts"] })}
                options={[["", "tier default"], ["on", "on"], ["off", "off"]]} />
              <Field label="Note" value={draft.note} onChange={(v) => setDraft({ ...draft, note: String(v) })} placeholder="e.g. beta tester" />
            </div>
            <p className="text-[11px] text-iv-muted mt-2">&quot;Tier default&quot; clears that field; the tier&apos;s own setting applies again. The eligibility below updates after saving.</p>
            <div className="flex gap-2 mt-3">
              <button type="button" onClick={handleSaveOverride} disabled={savingOverride}
                className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md bg-iv-text/10 text-iv-text hover:bg-iv-text/20 transition-colors disabled:opacity-50">
                {savingOverride ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save override
              </button>
              <button type="button" onClick={() => setDraft(null)} className="text-sm text-iv-muted hover:text-iv-text px-3 py-1.5">Cancel</button>
            </div>
          </section>
        );
      })()}

      {/* Eligibility panel */}
      <section>
        <h3 className="text-sm font-semibold text-iv-muted uppercase tracking-wide mb-3">Eligibility</h3>
        {!selected || !selected.eligibility ? (
          <p className="text-sm text-iv-muted">Pick a vehicle in the table (click its Eligible badge) to see why it would or would not get the monthly report.</p>
        ) : (
          <EligibilityCard user={selected} e={testResult?.vehicleId === selected.user_vehicle_id ? testResult.eligibility : selected.eligibility}
            testResult={testResult?.vehicleId === selected.user_vehicle_id ? testResult : null}
            testing={testing === selected.user_vehicle_id} onTest={() => handleTestReport(selected)} />
        )}
      </section>

      {/* Report history */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-iv-muted uppercase tracking-wide">Report history ({visibleReports.length})</h3>
          <label className="flex items-center gap-1.5 text-xs text-iv-muted">
            <input type="checkbox" checked={showTests} onChange={(e) => setShowTests(e.target.checked)} /> show test sends
          </label>
        </div>
        <div className="bg-iv-surface/40 rounded-lg border border-iv-border/50 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-iv-surface/70 text-iv-muted text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left px-3 py-2">When</th>
                <th className="text-left px-3 py-2">User</th>
                <th className="text-left px-3 py-2">Vehicle</th>
                <th className="text-left px-3 py-2">Tier</th>
                <th className="text-left px-3 py-2">Kind</th>
                <th className="text-left px-3 py-2">PDF</th>
              </tr>
            </thead>
            <tbody>
              {visibleReports.map((r) => (
                <tr key={r.id} className="border-t border-iv-border/30">
                  <td className="px-3 py-2 text-xs text-iv-text whitespace-nowrap">{fmtDate(r.event_at)}</td>
                  <td className="px-3 py-2 text-xs text-iv-muted">{r.email ?? "—"}</td>
                  <td className="px-3 py-2 text-xs text-iv-muted">{r.vehicle_name ?? r.user_vehicle_id ?? "—"}</td>
                  <td className="px-3 py-2">{r.tier ? <TierBadge tier={r.tier as Tier} /> : <span className="text-xs text-iv-muted">—</span>}</td>
                  <td className="px-3 py-2 text-xs">
                    {r.is_test
                      ? <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px]">test → {r.triggered_by_email ?? "admin"}</span>
                      : <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[10px]">owner</span>}
                  </td>
                  <td className="px-3 py-2 text-xs text-iv-muted">
                    {r.pdf_size_bytes ? `${(r.pdf_size_bytes / 1024).toFixed(0)} kB` : "—"}{r.download_url_provided ? " · link" : ""}
                  </td>
                </tr>
              ))}
              {visibleReports.length === 0 && (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-iv-muted text-sm">No reports sent yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function EligibilityCard({ user, e, testResult, testing, onTest }: {
  user: UserRow; e: PassportEligibility; testResult: TestResult | null; testing: boolean; onTest: () => void;
}) {
  return (
    <div className="bg-iv-surface/40 border border-iv-border/50 rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <div className="text-iv-text font-medium">{user.vehicle_name || "(unnamed)"} <span className="text-iv-muted text-xs">· {user.email}</span></div>
          <div className={`text-sm mt-1 ${e.eligible ? "text-emerald-400" : "text-amber-400"}`}>
            {e.eligible ? "Eligible: the monthly job would email this owner." : `Not eligible: ${e.reasons.length} reason${e.reasons.length === 1 ? "" : "s"}.`}
          </div>
        </div>
        <button type="button" onClick={onTest} disabled={testing}
          className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md bg-iv-text/10 text-iv-text hover:bg-iv-text/20 transition-colors disabled:opacity-50"
          title="Runs the same check; the PDF goes to your own email, never the owner's">
          {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Send test report to me
        </button>
      </div>

      {e.reasons.length > 0 && (
        <ul className="space-y-2">
          {e.reasons.map((code, i) => (
            <li key={code} className="flex items-start gap-2 text-sm">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-400" />
              <div>
                <div className="text-iv-text"><span className="font-medium">{reasonLabel(code)}</span> — {e.messages[i]}</div>
                {reasonAction(code) && <div className="text-xs text-iv-muted mt-0.5">{reasonAction(code)}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
        <Row label="Tier" value={`${e.tier} (${e.tier_source})`} />
        <Row label="PDF" value={`${e.pdf_enabled ? "on" : "off"} (${e.pdf_enabled_source})`} />
        <Row label="Min confidence" value={e.min_confidence_required} />
        <Row label="SMTP" value={e.smtp_configured ? "configured" : "missing"} />
        <Row label="SoH" value={formatSoh(e)} />
        <Row label="Computed" value={fmtDate(e.estimated_at)} />
        <Row label="Last sent" value={fmtDate(e.last_sent_at)} />
        <Row label="Source" value={e.soh_source} />
      </div>

      {testResult && (
        <div className={`text-xs rounded px-3 py-2 flex items-start gap-2 ${testResult.sent ? "bg-emerald-500/10 text-emerald-300" : "bg-amber-500/10 text-amber-300"}`}>
          {testResult.sent ? <Check className="w-3.5 h-3.5 mt-0.5 shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
          <span>{testResult.sent
            ? `Test report sent to ${testResult.recipient}. It is listed in the history as a test and does not count as the owner's report.`
            : "Nothing was sent: the vehicle is not eligible. The rules above are the ones the monthly job applies; fix them rather than bypassing them."}</span>
        </div>
      )}
    </div>
  );
}

function SummaryCard({ label, value, sub, icon, color }: {
  label: string; value: string | number; sub: string; icon: React.ReactNode; color: "blue" | "green" | "purple" | "amber";
}) {
  const colors = {
    blue: "text-blue-400 bg-blue-500/10",
    green: "text-emerald-400 bg-emerald-500/10",
    purple: "text-purple-400 bg-purple-500/10",
    amber: "text-amber-400 bg-amber-500/10",
  }[color];
  return (
    <div className="bg-iv-surface/40 border border-iv-border/50 rounded-lg p-3">
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs text-iv-muted uppercase tracking-wide">{label}</span>
        <span className={`p-1.5 rounded-md ${colors}`}>{icon}</span>
      </div>
      <div className="text-xl font-semibold text-iv-text">{value}</div>
      <div className="text-xs text-iv-muted mt-0.5">{sub}</div>
    </div>
  );
}

function TierCard({ tier, isEditing, onEdit, onCancel, onSave, saving }: {
  tier: TierConfig; isEditing: boolean; onEdit: () => void; onCancel: () => void; onSave: (d: TierConfig) => void; saving: boolean;
}) {
  const [draft, setDraft] = useState<TierConfig>(tier);
  const [prevEditing, setPrevEditing] = useState(isEditing);
  if (isEditing && !prevEditing) {
    setPrevEditing(true);
    setDraft(tier);
  } else if (!isEditing && prevEditing) {
    setPrevEditing(false);
  }
  const Icon = tier.tier === "free" ? Sparkles : tier.tier === "plus" ? Crown : Zap;
  const accent = {
    free: "text-slate-400 bg-slate-500/10",
    plus: "text-amber-400 bg-amber-500/10",
    pro: "text-purple-400 bg-purple-500/10",
  }[tier.tier];

  return (
    <div className="bg-iv-surface/40 border border-iv-border/50 rounded-lg p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className={`p-1.5 rounded-md ${accent}`}><Icon className="w-4 h-4" /></span>
          <span className="font-semibold text-iv-text capitalize">{tier.tier}</span>
        </div>
        {!isEditing ? (
          <button type="button" onClick={onEdit} className="text-iv-muted hover:text-iv-text" title="Edit tier"><Edit2 className="w-3.5 h-3.5" /></button>
        ) : (
          <div className="flex gap-1">
            <button type="button" onClick={() => onSave(draft)} disabled={saving} className="text-emerald-400 hover:text-emerald-300" title="Save">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            </button>
            <button type="button" onClick={onCancel} className="text-iv-muted hover:text-iv-text" title="Cancel"><X className="w-3.5 h-3.5" /></button>
          </div>
        )}
      </div>
      {isEditing ? (
        <div className="space-y-2 text-xs">
          <Toggle label="PDF report" checked={draft.pdf_enabled} onChange={(v) => setDraft({ ...draft, pdf_enabled: v })} />
          <Toggle label="Alerts" checked={draft.alerts_enabled} onChange={(v) => setDraft({ ...draft, alerts_enabled: v })} />
          <Toggle label="Resale calculator" checked={draft.resale_calc_enabled} onChange={(v) => setDraft({ ...draft, resale_calc_enabled: v })} />
          <Select label="Minimum confidence for the report" value={draft.min_confidence_required}
            onChange={(v) => setDraft({ ...draft, min_confidence_required: v as Confidence })}
            options={[["low", "low"], ["medium", "medium"], ["high", "high"]]} />
          <Select label="Estimate frequency" value={draft.estimate_frequency}
            onChange={(v) => setDraft({ ...draft, estimate_frequency: v as Frequency })}
            options={[["daily", "daily"], ["weekly", "weekly"], ["monthly", "monthly"]]} />
          <Field label="Price (EUR / month, placeholder)" type="number" step="0.01" value={draft.monthly_price_eur}
            onChange={(v) => setDraft({ ...draft, monthly_price_eur: Number(v) })} />
          <Field label="Description" value={draft.description} onChange={(v) => setDraft({ ...draft, description: String(v) })} />
        </div>
      ) : (
        <div className="space-y-1.5 text-sm">
          <Row label="PDF report" value={tier.pdf_enabled ? "on" : "off"} />
          <Row label="Alerts" value={tier.alerts_enabled ? "on" : "off"} />
          <Row label="Min confidence" value={tier.min_confidence_required} />
          <Row label="Frequency" value={tier.estimate_frequency} />
          <Row label="Price" value={`€${Number(tier.monthly_price_eur).toFixed(2)}/mo`} />
          <p className="text-xs text-iv-muted mt-2 leading-relaxed">{tier.description}</p>
        </div>
      )}
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between">
      <span className="text-iv-muted">{label}</span>
      <button type="button" onClick={() => onChange(!checked)} aria-pressed={checked}
        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors ${checked ? "bg-emerald-500" : "bg-iv-border"}`}>
        <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${checked ? "translate-x-4" : "translate-x-0"}`} />
      </button>
    </label>
  );
}

function Select({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void; options: [string, string][];
}) {
  return (
    <label className="block">
      <span className="text-iv-muted">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}
        className="mt-0.5 w-full bg-iv-charcoal text-iv-text rounded px-2 py-1 border border-iv-border/50 text-xs">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

function Field({ label, value, onChange, type = "text", step, placeholder }: {
  label: string; value: string | number; onChange: (v: string | number) => void;
  type?: "text" | "number"; step?: string; placeholder?: string;
}) {
  return (
    <label className="block">
      <span className="text-iv-muted">{label}</span>
      <input type={type} step={step} placeholder={placeholder} value={value}
        onChange={(e) => onChange(type === "number" ? Number(e.target.value) : e.target.value)}
        className="mt-0.5 w-full bg-iv-charcoal text-iv-text rounded px-2 py-1 border border-iv-border/50 text-xs" />
    </label>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="text-iv-muted shrink-0">{label}</span>
      <span className="text-iv-text text-right truncate" title={typeof value === "string" ? value : undefined}>{value}</span>
    </div>
  );
}

function TierBadge({ tier }: { tier: Tier }) {
  const colors = {
    free: "bg-slate-500/20 text-slate-300",
    plus: "bg-amber-500/20 text-amber-400",
    pro: "bg-purple-500/20 text-purple-400",
  }[tier] ?? "bg-slate-500/20 text-slate-300";
  return <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${colors}`}>{tier}</span>;
}
