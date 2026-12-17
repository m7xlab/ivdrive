/**
 * What the Charging Stats "energy" panel shows.
 *
 * A donut with a single 100 % "Untagged" slice says nothing. The plan donut is drawn only when at
 * least two plans (tagged or not) carry energy. Otherwise the panel splits the energy by charger
 * type (AC / DC) when the sessions name more than one, and else shows just the total. Every number
 * comes from the sessions the API returned; nothing is estimated.
 */

export interface PlanTotals {
  plan_id: string | null;
  plan_name: string;
  total_kwh: number;
  total_paid: number;
}

export interface SessionEnergy {
  charging_type?: string | null;
  energy_kwh?: number | null;
}

export interface Slice {
  name: string;
  kwh: number;
  sessions: number;
}

export type ChargerType = "AC" | "DC" | "Unknown";

export type PlanState =
  /** No session in the range is tagged with a plan. */
  | { kind: "none" }
  /** Every session with energy is on this one plan. */
  | { kind: "single"; name: string }
  /** Several plans, or tagged and untagged sessions together. */
  | { kind: "mixed" };

export type EnergyBreakdown =
  | { kind: "plans"; slices: Array<Slice & { paid: number }>; totalKwh: number }
  | { kind: "type"; slices: Slice[]; totalKwh: number; plan: PlanState }
  | { kind: "total"; totalKwh: number; sessions: number; chargerType: ChargerType | null; plan: PlanState }
  | { kind: "empty" };

/** AC/DC from the session's charging_type; anything else (null, "OFF", "") is Unknown. */
export function chargerType(raw: string | null | undefined): ChargerType {
  const t = (raw ?? "").trim().toUpperCase();
  if (t.startsWith("AC")) return "AC";
  if (t.startsWith("DC")) return "DC";
  return "Unknown";
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

export function planState(plans: PlanTotals[]): PlanState {
  const used = plans.filter((p) => positive(p.total_kwh));
  const tagged = used.filter((p) => p.plan_id != null);
  if (tagged.length === 0) return { kind: "none" };
  if (tagged.length === 1 && used.length === 1) return { kind: "single", name: tagged[0].plan_name };
  return { kind: "mixed" };
}

export function energyBreakdown(plans: PlanTotals[] | undefined, sessions: SessionEnergy[] | undefined): EnergyBreakdown {
  const usedPlans = (plans ?? []).filter((p) => positive(p.total_kwh));
  if (usedPlans.length >= 2) {
    const slices = usedPlans
      .map((p) => ({ name: p.plan_name, kwh: p.total_kwh, paid: p.total_paid, sessions: 0 }))
      .sort((a, b) => b.kwh - a.kwh);
    return { kind: "plans", slices, totalKwh: slices.reduce((s, x) => s + x.kwh, 0) };
  }

  const plan = planState(plans ?? []);
  const byType = new Map<ChargerType, Slice>();
  for (const s of sessions ?? []) {
    if (!positive(s.energy_kwh)) continue;
    const type = chargerType(s.charging_type);
    const slice = byType.get(type) ?? { name: type, kwh: 0, sessions: 0 };
    slice.kwh += s.energy_kwh;
    slice.sessions += 1;
    byType.set(type, slice);
  }
  const typeSlices = [...byType.values()].sort((a, b) => {
    // AC, DC, then Unknown last.
    const order = (n: string) => (n === "AC" ? 0 : n === "DC" ? 1 : 2);
    return order(a.name) - order(b.name);
  });
  const totalKwh = typeSlices.reduce((s, x) => s + x.kwh, 0);
  if (typeSlices.length === 0) {
    // No per-session energy, but the plan totals may still carry the period's energy.
    const planKwh = usedPlans.reduce((s, p) => s + p.total_kwh, 0);
    return planKwh > 0 ? { kind: "total", totalKwh: planKwh, sessions: 0, chargerType: null, plan } : { kind: "empty" };
  }
  if (typeSlices.length >= 2) return { kind: "type", slices: typeSlices, totalKwh, plan };
  const only = typeSlices[0];
  return {
    kind: "total",
    totalKwh,
    sessions: only.sessions,
    chargerType: only.name === "Unknown" ? null : (only.name as ChargerType),
    plan,
  };
}
