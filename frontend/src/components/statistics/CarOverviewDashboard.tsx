"use client";

import React, { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { format } from "date-fns";
import {
  Wifi,
  Wind,
  Zap,
  Car,
  Activity,
  Gauge,
  TrendingUp,
  BarChart3,
  BatteryLow,
  Layers,
  Wallet,
} from "lucide-react";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  ReferenceArea,
  CartesianGrid,
  ComposedChart,
  Legend,
} from "recharts";
import { api } from "@/lib/api";
import { Panel, PanelBadge, SectionHeading } from "@/components/ui/Panel";
import { StatCard, StatGrid } from "@/components/ui/StatCard";
import {
  axisLabel,
  CHART_COLORS,
  chartAxis,
  chartGrid,
  chartLegend,
  chartTooltip,
  chartValueAxis,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { Battery, Clock, ThermometerSnowflake, Bolt, MapPin, Cloud } from "lucide-react";
import { cn } from "@/lib/cn";
import type { TimelineRange } from "./StatisticsShell";
import { formatSmartDuration } from "@/lib/format";
import { useLocale } from "@/lib/locale";
import { distanceLabel, kmhToMph, kmToMiles, kwhPer100kmToDisplay, speedLabel, tempLabel, usesFahrenheit, usesMiles, cToF } from "@/lib/units";

export type StateToggleId = "online" | "climatization" | "charging" | "driving";

export type SectionId = "levels" | "consumption" | "efficiency" | "chargingPower";

// ─── Live Pulse ────────────────────────────────────────────────────
interface PulseData {
  status: string;
  battery_pct: number;
  remaining_range_km: number;
  temperature_celsius: number | null;
  weather_code: string | null;
  is_online: boolean;
  charging_power_kw: number;
  remaining_charge_time_min: number;
}

// ─── Winter Efficiency ──────────────────────────────────────────────
interface ClimatePenaltyRow {
  temperature: number;
  states: Record<string, { avg_kwh_100km: number | null; trip_count: number }>;
}
interface ClimatePenaltyData {
  by_temperature: ClimatePenaltyRow[];
  summary: string;
}

// ─── Series colours (shared chart theme) ────────────────────────────
const SERIES = {
  level: CHART_COLORS.driving,
  range: CHART_COLORS.charging,
  efficiency: CHART_COLORS.charging,
  outsideTemp: CHART_COLORS.warning,
  batteryTemp: CHART_COLORS.danger,
  consumption: CHART_COLORS.warning,
  reference: CHART_COLORS.reference,
  chargePower: CHART_COLORS.charging,
  chargeRate: CHART_COLORS.driving,
} as const;

/** Placeholder inside a Panel where a chart will appear once there is data. */
function EmptyChart({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[12rem] flex flex-col items-center justify-center gap-1 px-4 text-center text-iv-muted text-sm border border-dashed border-iv-border rounded-xl">
      {children}
    </div>
  );
}

export interface StateBand {
  from_date: string;
  to_date: string;
  state: string;
}

const STATE_TOGGLES: { id: StateToggleId; label: string; icon: React.ElementType }[] = [
  { id: "online", label: "Online", icon: Wifi },
  { id: "climatization", label: "Climatization", icon: Wind },
  { id: "charging", label: "Charging", icon: Zap },
  { id: "driving", label: "Driving", icon: Car },
];

const STATE_COLORS: Record<string, string> = {
  online: "rgba(74, 168, 46, 0.2)",
  climatization: "rgba(255, 193, 7, 0.2)",
  charging: "rgba(0, 212, 255, 0.2)",
  driving: "rgba(139, 92, 246, 0.2)",
};

const STORAGE_KEY = "ivdrive-car-overview-state-toggles";

function loadGlobalToggles(): Record<StateToggleId, boolean> {
  if (typeof window === "undefined") return { online: false, climatization: false, charging: false, driving: false };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { online: false, climatization: false, charging: false, driving: false };
    const parsed = JSON.parse(raw) as Record<string, boolean>;
    return {
      online: Boolean(parsed.online),
      climatization: Boolean(parsed.climatization),
      charging: Boolean(parsed.charging),
      driving: Boolean(parsed.driving),
    };
  } catch (err) {
      console.error('CarOverview Fetch Error:', err);
    return { online: false, climatization: false, charging: false, driving: false };
  }
}

function saveGlobalToggles(toggles: Record<StateToggleId, boolean>) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toggles));
  } catch (err) {
      console.error('CarOverview Fetch Error:', err);
    /* ignore */
  }
}

interface BatteryPoint {
  timestamp: string;
  level: number;
}
interface RangePoint {
  timestamp: string;
  range_km: number;
}
interface ChargingPoint {
  first_date: string;
  last_date: string;
  charge_power_kw: number | null;
  charge_rate_km_per_hour: number | null;
}

export interface CarOverviewDashboardProps {
  vehicleId: string;
  dateRange: TimelineRange;
  /** Optional period stats for summary section */
  stats?: Array<{
    period: string;
    drives_count: number;
    total_distance_km: number;
    charging_sessions_count: number;
    total_energy_kwh: number;
    avg_energy_per_session_kwh: number;
  }>;
}

function toISO(d: Date) {
  return d.toISOString();
}


type StatTableKey = { key: string; label: string; color: string; unit: string; decimals?: number; convert?: (n: number) => number };

/** Mean / Last / Max / Min per series, in the app font with tabular figures. */
function StatTable({ data, dataKeys }: { data: Array<Record<string, number | string | null | undefined>>, dataKeys: StatTableKey[] }) {
  if (!data || data.length === 0) return null;
  const rows = dataKeys
    .map(({ key, label, color, unit, decimals = 1, convert }) => {
      const valid = data.filter(d => d[key] != null).map(d => Number(d[key]));
      if (valid.length === 0) return null;
      const toDisplay = (n: number) => (convert ? convert(n) : n);
      const mean = toDisplay(valid.reduce((a, b) => a + b, 0) / valid.length);
      const last = toDisplay(valid[valid.length - 1]);
      const max = toDisplay(Math.max(...valid));
      const min = toDisplay(Math.min(...valid));
      return { key, label, color, unit, decimals, cells: [mean, last, max, min] };
    })
    .filter((r): r is NonNullable<typeof r> => r != null);
  if (rows.length === 0) return null;
  const HEAD = ["Mean", "Last *", "Max", "Min"];
  return (
    <div className="w-full mt-5 border-t border-iv-border/60">
      {/* Desktop: table */}
      <table className="hidden sm:table w-full text-xs">
        <thead>
          <tr className="text-iv-muted">
            <th scope="col" className="iv-stat-label text-left font-semibold py-2 pr-3">Name</th>
            {HEAD.map((h) => (
              <th key={h} scope="col" className="iv-stat-label text-right font-semibold py-2 pl-3">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-iv-border/40">
              <td className="py-2 pr-3">
                <span className="flex items-center gap-2 min-w-0">
                  <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: r.color }} aria-hidden="true" />
                  <span className="text-iv-text font-medium truncate">{r.label}</span>
                </span>
              </td>
              {r.cells.map((v, i) => (
                <td key={HEAD[i]} className="py-2 pl-3 text-right tabular-nums text-iv-text whitespace-nowrap">
                  {v.toFixed(r.decimals)} <span className="text-iv-muted">{r.unit}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {/* Mobile: stacked rows */}
      <div className="sm:hidden divide-y divide-iv-border/40">
        {rows.map((r) => (
          <div key={r.key} className="py-3">
            <div className="flex items-center gap-2 mb-2">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: r.color }} aria-hidden="true" />
              <span className="text-iv-text text-xs font-semibold">{r.label}</span>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              {r.cells.map((v, i) => (
                <div key={HEAD[i]} className="flex justify-between gap-2">
                  <span className="iv-stat-label text-iv-muted">{HEAD[i].replace(" *", "")}</span>
                  <span className="text-xs text-iv-text tabular-nums">{v.toFixed(r.decimals)} {r.unit}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Custom tooltip body in the shared chart tooltip style. */
function TooltipCard({ title, rows }: { title: string; rows: { key: string; name: React.ReactNode; value: string; color?: string }[] }) {
  return (
    <div style={chartTooltip.contentStyle}>
      <p className="text-xs font-semibold text-iv-text mb-1">{title}</p>
      {rows.map((r) => (
        <p key={r.key} className="flex items-center gap-2 text-xs text-iv-text tabular-nums leading-5">
          {r.color && <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: r.color }} aria-hidden="true" />}
          <span className="text-iv-muted">{r.name}</span>
          <span className="ml-auto pl-3 font-semibold">{r.value}</span>
        </p>
      ))}
    </div>
  );
}


export function CarOverviewDashboard({

  vehicleId,
  dateRange,
  stats = [],
}: CarOverviewDashboardProps) {
  const { formatDistance, formatSpeed, formatTemp, formatMoneyFromEur, formatConsumption, unitSystem, consumptionLabel } = useLocale();
  const reducedMotion = usePrefersReducedMotion();
  const [globalToggles, setGlobalToggles] = useState<Record<StateToggleId, boolean>>(() => loadGlobalToggles());
  const [battery, setBattery] = useState<BatteryPoint[]>([]);
  const [range, setRange] = useState<RangePoint[]>([]);
  const [charging, setCharging] = useState<ChargingPoint[]>([]);
  const [stateBands, setStateBands] = useState<StateBand[]>([]);
  const [electricConsumption, setElectricConsumption] = useState<Array<{ time: string; consumption: number }>>([]);
  const [rangeAt100, setRangeAt100] = useState<Array<{ time: string; range_estimated_full: number }>>([]);
  const [wltpKm, setWltpKm] = useState<number | null>(null);
  const [efficiencyData, setEfficiencyData] = useState<Array<{ time: string; efficiency_pct: number }>>([]);
  const [loading, setLoading] = useState(true);
  const [vampireDrain, setVampireDrain] = useState<{
    has_data: boolean;
    sample_count: number;
    zero_drop_count: number;
    parked_hours: number;
    avg_drain_pct_per_day: number;
    drain_kwh_per_day: number;
    drain_kwh_per_week: number;
    drain_kwh_per_month: number;
    cost_per_day_eur: number;
    cost_per_week_eur: number;
    cost_per_month_eur: number;
    battery_capacity_kwh: number;
    electricity_price_eur_kwh: number;
  } | null>(null);

  const fromISO = toISO(dateRange.from);
  const toISOVal = toISO(dateRange.to);

  const [levelsStep, setLevelsStep] = useState<Array<{ timestamp: string; level: number }>>([]);
  const [rangesStep, setRangesStep] = useState<Array<{ timestamp: string; range_km: number }>>([]);
  const [batteryTemp, setBatteryTemp] = useState<Array<{ time: string; battery_temperature: number }>>([]);
  const [outsideTemp, setOutsideTemp] = useState<Array<{ time: string; outside_temp_celsius: number }>>([]);
  const [pulse, setPulse] = useState<PulseData | null>(null);
  const [climatePenalty, setClimatePenalty] = useState<ClimatePenaltyData | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchData = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setLoading(true);
    try {
      // 30s timeout — aborts all 13 requests if they hang
      const timeoutId = setTimeout(() => controller.abort(), 30_000);
      try {
        const results = await Promise.allSettled([
          api.getBatteryHistory(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getRangeHistory(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getChargingHistory(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getOverviewStateBands(vehicleId, { fromDate: fromISO, toDate: toISOVal, limit: 10000, signal: controller.signal }),
          api.getOverviewRangeAt100(vehicleId, { fromDate: fromISO, toDate: toISOVal, limit: 10000, signal: controller.signal }),
          api.getOverviewWltp(vehicleId, controller.signal),
          api.getOverviewEfficiency(vehicleId, { fromDate: fromISO, toDate: toISOVal, limit: 10000, signal: controller.signal }),
          api.getLevelsStep(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getRangesStep(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getOutsideTemperature(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getBatteryTemperature(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getElectricConsumption(vehicleId, 10000, fromISO, toISOVal, controller.signal),
          api.getVampireDrain(vehicleId, controller.signal),
          api.getAnalyticsPulse(vehicleId),
          api.getClimatePenalty(vehicleId, { fromDate: fromISO, toDate: toISOVal }),
        ]);
        const [b, r, c, bands, range100, wltp, eff, lStep, rStep, oTemp, bTemp, elecCons, vd, pulseData, climPen] = results.map((res) => res.status === "fulfilled" ? res.value : null);
        setBattery(b ?? []);
        setRange(r ?? []);
        setCharging(c ?? []);
        setStateBands(bands ?? []);
        setRangeAt100(range100 ?? []);
        setElectricConsumption(elecCons ?? []);
        setWltpKm(wltp?.wltp_range_km ?? null);
        setEfficiencyData(eff ?? []);
        setLevelsStep(lStep ?? []);
        setRangesStep(rStep ?? []);
        setOutsideTemp(oTemp ?? []);
        setBatteryTemp(bTemp ?? []);
        setVampireDrain(vd ?? null);
        setPulse(pulseData ?? null);
        setClimatePenalty(climPen ?? null);
      } finally {
        clearTimeout(timeoutId);
        setLoading(false);
      }
    } catch (err) {
      // AbortError is expected when component unmounts or poll ticks — not a real error
      const isAbort = err instanceof Error && err.name === "AbortError";
      if (!isAbort) {
        console.error("CarOverview Fetch Error:", err);
      }
      if (!isAbort) {
        setBattery([]);
        setRange([]);
        setCharging([]);
        setStateBands([]);
        setRangeAt100([]);
        setElectricConsumption([]);
        setWltpKm(null);
        setEfficiencyData([]);
        setLevelsStep([]);
        setRangesStep([]);
        setOutsideTemp([]);
        setBatteryTemp([]);
      }
    }
  }, [vehicleId, fromISO, toISOVal]);

  useEffect(() => {
    fetchData();
    const isLive = !toISOVal || new Date(toISOVal) >= new Date();
    if (!isLive) return;

    const interval = setInterval(fetchData, 60000);
    return () => {
      clearInterval(interval);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [fetchData, toISOVal]);

  const toggle = (id: StateToggleId) => {
    setGlobalToggles((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      saveGlobalToggles(next);
      return next;
    });
  };

  // Levels & Range: prefer step-style (first_date + last_date per segment) when available; else merge battery + range.
  // PERF: O(n+m) instead of O(n·m) — build Maps once and do O(1) lookups while iterating the union of timestamps.
  // MUST stay above the early returns below: hooks (useMemo) must run unconditionally on every render (React #310 fix).
  const useStep = levelsStep.length > 0 || rangesStep.length > 0;
  const levelsRangeData = useMemo(() => {
    const timeSet = new Set<string>();
    if (useStep) {
      levelsStep.forEach((p) => timeSet.add(p.timestamp));
      rangesStep.forEach((p) => timeSet.add(p.timestamp));
    } else {
      battery.forEach((p) => timeSet.add(p.timestamp));
      range.forEach((p) => timeSet.add(p.timestamp));
    }
    outsideTemp.forEach((p) => timeSet.add(p.time));
    batteryTemp.forEach((p) => timeSet.add(p.time));

    // O(1) lookup maps keyed by exact timestamp.
    const levelsStepMap = new Map(levelsStep.map((x) => [x.timestamp, x.level]));
    const batteryMap = new Map(battery.map((x) => [x.timestamp, x.level]));
    const rangesStepMap = new Map(rangesStep.map((x) => [x.timestamp, x.range_km]));
    const rangeMap = new Map(range.map((x) => [x.timestamp, x.range_km]));

    // Temp arrays match on exact time OR on the 19-char prefix (date+time, no fractional seconds).
    // The original used `arr.find(x => x.time === ts || prefix(x.time) === prefix(ts))`. Since `time === ts`
    // implies the prefixes match, the first row in each prefix bucket is exactly the first OR-match for any
    // `ts` sharing that prefix. So a single prefix-keyed, first-wins map reproduces the original result O(1).
    const buildTempMap = <T,>(arr: { time: string }[], pick: (x: { time: string }) => T) => {
      const prefix = new Map<string, T>();
      for (const x of arr) {
        if (!x.time) continue;
        const p = String(x.time).slice(0, 19);
        if (!prefix.has(p)) prefix.set(p, pick(x));
      }
      return prefix;
    };
    const outsideTempMap = buildTempMap(outsideTemp, (x) => (x as unknown as { outside_temp_celsius: number }).outside_temp_celsius);
    const batteryTempMap = buildTempMap(batteryTemp, (x) => (x as unknown as { battery_temperature: number }).battery_temperature);

    return Array.from(timeSet).filter(Boolean)
      .sort()
      .map((ts) => {
        const timeMs = new Date(ts).getTime();
        const level = useStep
          ? (levelsStepMap.get(ts) ?? batteryMap.get(ts) ?? null)
          : (batteryMap.get(ts) ?? null);
        const range_km = useStep
          ? (rangesStepMap.get(ts) ?? rangeMap.get(ts) ?? null)
          : (rangeMap.get(ts) ?? null);
        const tsPrefix = ts ? String(ts).slice(0, 19) : "";
        const otFound = !!ts && outsideTempMap.has(tsPrefix);
        const btFound = !!ts && batteryTempMap.has(tsPrefix);
        const out: { time: string; timeMs: number; label: string; level: number | null; range_km: number | null; outside_temp?: number; battery_temp?: number } = {
          time: ts,
          timeMs,
          label: format(new Date(ts), "d MMM HH:mm"),
          level,
          range_km,
        };
        if (otFound) out.outside_temp = outsideTempMap.get(tsPrefix) as number;
        if (btFound) out.battery_temp = batteryTempMap.get(tsPrefix) as number;
        return out;
      })
      .filter((d) => d.level != null || d.range_km != null || d.outside_temp != null || d.battery_temp != null);
  }, [useStep, levelsStep, rangesStep, battery, range, outsideTemp, batteryTemp]);

  const hasAnyData = battery.length > 0 || range.length > 0 || charging.length > 0 || stateBands.length > 0;

  if (loading && !hasAnyData) {
    return (
      <div className="glass rounded-2xl p-12 flex flex-col items-center justify-center gap-3" role="status">
        <div className="h-8 w-8 animate-spin motion-reduce:animate-none rounded-full border-2 border-iv-border border-t-iv-green" />
        <p className="text-sm text-iv-muted">Loading Car Overview...</p>
      </div>
    );
  }

  if (!hasAnyData) {
    return (
      <div className="glass rounded-2xl p-12 text-center">
        <Activity size={24} className="mx-auto mb-3 text-iv-muted" aria-hidden="true" />
        <p className="text-sm text-iv-muted">No telemetry data for this period yet.</p>
        <p className="text-xs text-iv-muted mt-1">Data appears as the collector syncs your vehicle.</p>
      </div>
    );
  }

  // Avg km/% (range/level) trend for Levels & Range caption
  const kmPerPctSamples = levelsRangeData.filter((d) => d.level != null && d.level > 0 && d.range_km != null);
  const avgKmPerPct =
    kmPerPctSamples.length > 0
      ? kmPerPctSamples.reduce((sum, d) => sum + (d.range_km ?? 0) / (d.level ?? 1), 0) / kmPerPctSamples.length
      : null;

  // Charging chart: points from charging states. Use timeMs for X so ReferenceArea works.
  const timeSetCharging = new Set<string>();
  charging.forEach((c) => {
    timeSetCharging.add(c.first_date);
    if (c.last_date) timeSetCharging.add(c.last_date);
  });
  outsideTemp.forEach((p) => timeSetCharging.add(p.time));
  batteryTemp.forEach((p) => timeSetCharging.add(p.time));

  const chargingChartData = Array.from(timeSetCharging).filter(Boolean).map((ts) => {
    const timeMs = new Date(ts).getTime();
    // Find nearest charging point that wraps this timeMs
    const c = charging.find(x => {
        const from = new Date(x.first_date).getTime();
        const to = new Date(x.last_date || x.first_date).getTime();
        return timeMs >= from && timeMs <= to;
    });
    const ot = outsideTemp.find((x) => x.time && ts && (x.time === ts || String(x.time).slice(0, 19) === String(ts).slice(0, 19)));
    const bt = batteryTemp.find((x) => x.time && ts && (x.time === ts || String(x.time).slice(0, 19) === String(ts).slice(0, 19)));
    return {
      time: ts,
      timeMs,
      label: format(new Date(ts), "d MMM HH:mm"),
      power: c?.charge_power_kw ?? null,
      rate: c?.charge_rate_km_per_hour ?? null,
      outside_temp: ot?.outside_temp_celsius ?? null,
      battery_temp: bt?.battery_temperature ?? null,
    };
  }).filter((d) => d.power != null || d.rate != null || d.outside_temp != null || d.battery_temp != null).sort((a, b) => a.timeMs - b.timeMs);

  // Global state bands: one set of toggles applies to all charts (overlay visibility only)
  const visibleBands = stateBands.filter((b) => globalToggles[b.state as StateToggleId]);
  const bandTimestamps = visibleBands
    .map((b) => {
      const fromMs = new Date(b.from_date).getTime();
      const toMs = new Date(b.to_date).getTime();
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
      return { ...b, fromMs, toMs };
    })
    .filter((x): x is NonNullable<typeof x> => x != null);

  const rangeFromMs = dateRange.from.getTime();
  const rangeToMs = dateRange.to.getTime();

  // Adaptive time domain: fit to data + bands with padding so chart is granular (no empty half)
  const PADDING_MS = 5 * 60 * 1000; // 5 min
  const paddingRatio = 0.02; // 2% on each side
  function adaptiveTimeDomain(
    dataTimes: number[],
    bandTimes: { fromMs: number; toMs: number }[],
    fallback: [number, number]
  ): [number, number] {
    const all = [
      ...dataTimes,
      ...bandTimes.flatMap((b) => [b.fromMs, b.toMs]),
    ].filter(Number.isFinite);
    if (all.length === 0) return fallback;
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const span = hi - lo || 1;
    const pad = Math.max(PADDING_MS, span * paddingRatio);
    return [lo - pad, hi + pad];
  }

  // Range at 100% + WLTP chart (Grafana-style)
  const timeSetCons = new Set<string>();
  rangeAt100.forEach((p) => timeSetCons.add(p.time));
  electricConsumption.forEach((p) => timeSetCons.add(p.time));
  
  const rangeAt100ChartData = Array.from(timeSetCons).filter(Boolean).map((time) => {
    const r100 = rangeAt100.find(r => r.time && time && (r.time === time || String(r.time).slice(0, 19) === String(time).slice(0, 19)));
    const eCons = electricConsumption.find(e => e.time && time && (e.time === time || String(e.time).slice(0, 19) === String(time).slice(0, 19)));
    return {
      time: time,
      timeMs: new Date(time).getTime(),
      label: format(new Date(time), "d MMM HH:mm"),
      range_estimated_full: r100 ? r100.range_estimated_full : null,
      consumption: eCons ? eCons.consumption : null,
    };
  }).sort((a, b) => a.timeMs - b.timeMs);
  // Efficiency chart (Grafana-style) + 100% reference
  const efficiencyChartData = efficiencyData.map((p) => ({
    time: p.time,
    timeMs: new Date(p.time).getTime(),
    label: format(new Date(p.time), "d MMM HH:mm"),
    efficiency_pct: p.efficiency_pct,
  })).sort((a, b) => a.timeMs - b.timeMs);

  // Adaptive domain: fit to data + state bands so chart fills the space (no empty half)
  const levelsDataTimes = levelsRangeData.map((d) => d.timeMs);
  const levelsDomain: [number, number] = adaptiveTimeDomain(
    levelsDataTimes,
    bandTimestamps,
    [rangeFromMs, rangeToMs]
  );
  const chargingDomain: [number, number] = adaptiveTimeDomain(
    chargingChartData.map((d) => d.timeMs),
    bandTimestamps,
    [rangeFromMs, rangeToMs]
  );
  const rangeAt100Domain: [number, number] = adaptiveTimeDomain(
    rangeAt100ChartData.map((d) => d.timeMs),
    bandTimestamps,
    [rangeFromMs, rangeToMs]
  );
  const efficiencyDomain: [number, number] = adaptiveTimeDomain(
    efficiencyChartData.map((d) => d.timeMs),
    bandTimestamps,
    [rangeFromMs, rangeToMs]
  );

  const timeTooltipTitle = (label: unknown) => (label != null ? format(new Date(label as number), "d MMM HH:mm") : "");
  const toDistanceNumber = (km: number) => (usesMiles(unitSystem) ? kmToMiles(km) : km);
  const toTempNumber = (c: number) => (usesFahrenheit(unitSystem) ? cToF(c) : c);
  const toSpeedNumber = (kmh: number) => (usesMiles(unitSystem) ? kmhToMph(kmh) : kmh);
  const motion = seriesMotion(reducedMotion);

  return (
    <div className="space-y-6">
      {/* ── Live Pulse Hero ── */}
      <Panel
        title="Live Pulse Telemetry"
        icon={Bolt}
        iconClassName="text-iv-green"
        subtitle="Real-time status updates"
        meta={
          pulse ? (
            <PanelBadge tone={pulse.is_online ? "good" : "danger"}>
              {pulse.is_online ? "● ONLINE" : "OFFLINE"}
            </PanelBadge>
          ) : undefined
        }
      >
        {!pulse ? (
          <div className="h-32 flex items-center justify-center" role="status" aria-label="Loading live pulse">
            <div className="h-8 w-8 animate-spin motion-reduce:animate-none rounded-full border-2 border-iv-border border-t-iv-green" />
          </div>
        ) : (
          <StatGrid cols={4}>
            <StatCard label="State of Charge" icon={Bolt} tone="charging" accent="text-iv-text" value={pulse.battery_pct} unit="%">
              <div className="w-full bg-iv-border/50 h-1.5 rounded-full overflow-hidden">
                <div className="bg-iv-green h-full rounded-full" style={{ width: `${pulse.battery_pct}%` }} />
              </div>
            </StatCard>

            <StatCard
              label="Est. Full Range"
              icon={MapPin}
              tone="driving"
              accent="text-iv-text"
              value={formatDistance(pulse.remaining_range_km)}
              context={
                pulse.battery_pct > 0 ? (
                  <>Calculated Max: <span className="text-iv-text">{formatDistance((pulse.remaining_range_km / pulse.battery_pct) * 100)}</span></>
                ) : undefined
              }
            />

            {(pulse.status === "CHARGING" || pulse.status === "READY_FOR_CHARGING") ? (
              <StatCard
                label="Charging Speed"
                icon={Clock}
                tone="charging"
                accent="text-iv-text"
                value={pulse.charging_power_kw}
                unit="kW"
                context={<span className="text-iv-green">{formatSmartDuration(pulse.remaining_charge_time_min)} to target</span>}
              />
            ) : (
              <StatCard label="Motion Status" icon={MapPin} value={pulse.status} />
            )}

            <StatCard
              label="Local Weather"
              icon={<Cloud size={14} className="shrink-0 text-iv-warning" aria-hidden="true" />}
              bgIcon={<Cloud size={72} strokeWidth={1.25} aria-hidden="true" />}
              value={pulse.temperature_celsius !== null ? formatTemp(pulse.temperature_celsius) : "--"}
              context="Ambient Temp"
            />
          </StatGrid>
        )}
      </Panel>

      {/* ── Efficiency Profile Metrics ── */}
      <SectionHeading icon={Layers}>Efficiency Profile Metrics</SectionHeading>
      <div className="flex flex-wrap items-center gap-2">
        {STATE_TOGGLES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => toggle(id)}
            aria-pressed={globalToggles[id]}
            className={cn(
              "inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors motion-reduce:transition-none",
              globalToggles[id]
                ? "border-iv-green/50 bg-iv-green/15 text-iv-green"
                : "border-iv-border bg-iv-surface/60 text-iv-muted hover:text-iv-text"
            )}
          >
            <Icon size={14} aria-hidden="true" />
            {label}
          </button>
        ))}
        {stateBands.length === 0 && (
          <span className="text-xs text-iv-muted ml-1">No state periods in range.</span>
        )}
      </div>

      {/* ── Levels & Range ── */}
      {levelsRangeData.length > 0 && (
        <Panel title="Levels & Range" icon={Gauge}>
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={levelsRangeData}
                margin={{ top: 8, right: 8, left: 8, bottom: 8 }}
              >
                <XAxis
                  {...chartAxis}
                  dataKey="timeMs"
                  type="number"
                  domain={levelsDomain}
                  tickFormatter={(v) => {
                    const span = levelsDomain[1] - levelsDomain[0];
                    return span <= 24 * 60 * 60 * 1000
                      ? format(new Date(v), "HH:mm")
                      : format(new Date(v), "d MMM HH:mm");
                  }}
                  minTickGap={32}
                />
                <CartesianGrid {...chartGrid} />
                {/* State bands behind the data so they are visible */}
                {bandTimestamps.map((band, i) => (
                  <ReferenceArea
                    key={`${band.from_date}-${i}`}
                    yAxisId="level"
                    x1={band.fromMs}
                    x2={band.toMs}
                    fill={STATE_COLORS[band.state] ?? "rgba(128,128,128,0.2)"}
                    strokeOpacity={0}
                  />
                ))}
                <YAxis
                  {...chartValueAxis}
                  yAxisId="level"
                  orientation="left"
                  tickFormatter={(v) => `${v}`}
                  domain={['auto', 'auto']}
                  label={axisLabel("%", "y")}
                />
                <YAxis
                  {...chartValueAxis}
                  yAxisId="range"
                  orientation="right"
                  tickFormatter={(v) => toDistanceNumber(Number(v)).toFixed(0)}
                  label={axisLabel(distanceLabel(unitSystem), "y-right")}
                />
                {levelsRangeData.some((d) => d.outside_temp != null) && (
                  <YAxis
                    {...chartValueAxis}
                    yAxisId="temp"
                    orientation="right"
                    tickFormatter={(v) => toTempNumber(Number(v)).toFixed(0)}
                    label={axisLabel(tempLabel(unitSystem), "y-right")}
                  />
                )}
                <Tooltip
                  cursor={chartTooltip.cursor}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    return (
                      <TooltipCard
                        title={timeTooltipTitle(label)}
                        rows={payload.map((p) => ({
                          key: String(p.dataKey),
                          name: p.name,
                          color: p.color,
                          value: p.value != null ? (p.dataKey === "level" ? `${Number(p.value).toFixed(1)}%` : p.dataKey === "outside_temp" || p.dataKey === "battery_temp" ? formatTemp(Number(p.value)) : formatDistance(Number(p.value))) : "—",
                        }))}
                      />
                    );
                  }}
                />
                {levelsRangeData.some((d) => d.range_km != null) && (
                  <Area
                    {...motion}
                    yAxisId="range"
                    type="monotone"
                    dataKey="range_km"
                    name="Range"
                    stroke={SERIES.range}
                    fill={SERIES.range}
                    fillOpacity={0.18}
                    strokeWidth={2}
                    connectNulls
                  />
                )}
                {levelsRangeData.some((d) => d.level != null) && (
                  <Area
                    {...motion}
                    yAxisId="level"
                    type="monotone"
                    dataKey="level"
                    name="Level %"
                    stroke={SERIES.level}
                    fill={SERIES.level}
                    fillOpacity={0.12}
                    strokeWidth={2}
                    connectNulls
                  />
                )}
                {levelsRangeData.some((d) => d.outside_temp != null) && (
                  <Line
                    {...motion}
                    yAxisId="temp"
                    type="monotone"
                    dataKey="outside_temp"
                    name="Outside temp"
                    stroke={SERIES.outsideTemp}
                    strokeWidth={1.5}
                    dot={false}
                    connectNulls
                  />
                )}

                {levelsRangeData.some((d) => d.battery_temp != null) && (
                  <Line
                    {...motion}
                    yAxisId="temp"
                    type="monotone"
                    dataKey="battery_temp"
                    name="Battery temp"
                    stroke={SERIES.batteryTemp}
                    strokeWidth={1.5}
                    dot={false}
                    connectNulls
                  />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <StatTable data={levelsRangeData} dataKeys={[
            { key: "level", label: "Level %", color: SERIES.level, unit: "%", decimals: 0 },
            { key: "range_km", label: "Range", color: SERIES.range, unit: distanceLabel(unitSystem), decimals: 0, convert: (v: number) => usesMiles(unitSystem) ? kmToMiles(v) : v },
            { key: "outside_temp", label: "Outside Temperature", color: SERIES.outsideTemp, unit: tempLabel(unitSystem), decimals: 1, convert: (v: number) => usesFahrenheit(unitSystem) ? cToF(v) : v },
            { key: "battery_temp", label: "Battery Temperature", color: SERIES.batteryTemp, unit: tempLabel(unitSystem), decimals: 1, convert: (v: number) => usesFahrenheit(unitSystem) ? cToF(v) : v }
          ]} />
          {(avgKmPerPct != null || useStep) && (
            <p className="text-xs text-iv-muted mt-3 leading-relaxed">
              {useStep && <span>Step-style (first/last date per segment). </span>}
              {avgKmPerPct != null && (
                <span>Avg {distanceLabel(unitSystem)}/% (range per SoC): <span className="tabular-nums">{formatDistance(avgKmPerPct)}</span>/% — trend of how range drops with level.</span>
              )}
            </p>
          )}
        </Panel>
      )}

      {/* ── Consumption & Range at 100% SoC ── */}
      <Panel title="Consumption & Range extrapolated to 100% SoC" icon={TrendingUp}>
        {rangeAt100ChartData.length > 0 || wltpKm != null ? (
          <>
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={
                  rangeAt100ChartData.length > 0
                    ? rangeAt100ChartData.map((d) => ({
                        ...d,
                        wltp: wltpKm ?? undefined,
                      }))
                    : [
                        { timeMs: rangeFromMs, range_estimated_full: undefined, wltp: wltpKm ?? undefined },
                        { timeMs: rangeToMs, range_estimated_full: undefined, wltp: wltpKm ?? undefined },
                      ]
                }
                margin={{ top: 8, right: 8, left: 8, bottom: 8 }}
              >
                <XAxis
                  {...chartAxis}
                  dataKey="timeMs"
                  type="number"
                  domain={rangeAt100Domain}
                  tickFormatter={(v) => {
                    const span = rangeAt100Domain[1] - rangeAt100Domain[0];
                    return span <= 24 * 60 * 60 * 1000
                      ? format(new Date(v), "HH:mm")
                      : format(new Date(v), "d MMM");
                  }}
                />
                <CartesianGrid {...chartGrid} />
                {bandTimestamps.map((band, i) => (
                  <ReferenceArea
                    key={`ra100-${band.from_date}-${i}`}
                    yAxisId="range100"
                    x1={band.fromMs}
                    x2={band.toMs}
                    fill={STATE_COLORS[band.state] ?? "rgba(128,128,128,0.2)"}
                    strokeOpacity={0}
                  />
                ))}
                <YAxis
                  {...chartValueAxis}
                  yAxisId="range100"
                  tickFormatter={(v) => toDistanceNumber(Number(v)).toFixed(0)}
                  label={axisLabel(distanceLabel(unitSystem), "y")}
                />
                <YAxis
                  {...chartValueAxis}
                  yAxisId="cons"
                  orientation="right"
                  tickFormatter={(v) => kwhPer100kmToDisplay(v, unitSystem).toFixed(1)}
                  label={axisLabel(consumptionLabel, "y-right")}
                  width={72}
                />
                <Tooltip
                  cursor={chartTooltip.cursor}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    return (
                      <TooltipCard
                        title={timeTooltipTitle(label)}
                        rows={payload.map((p) => ({
                          key: String(p.dataKey),
                          name: p.name,
                          color: p.color,
                          value: p.value != null ? (p.dataKey === "consumption" ? formatConsumption(Number(p.value)) : formatDistance(Number(p.value))) : "—",
                        }))}
                      />
                    );
                  }}
                />
                <Area
                  {...motion}
                  yAxisId="range100"
                  type="step"
                  dataKey="range_estimated_full"
                  name="Range at 100% primary"
                  stroke={SERIES.range}
                  fill={SERIES.range}
                  fillOpacity={0.15}
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                />
                {wltpKm != null && (
                  <Line
                    {...motion}
                    yAxisId="range100"
                    type="step"
                    dataKey="wltp"
                    name="WLTP"
                    stroke={SERIES.reference}
                    strokeWidth={1}
                    strokeDasharray="4 4"
                    dot={false}
                  />
                )}

                <Line
                  {...motion}
                  yAxisId="cons"
                  type="monotone"
                  dataKey="consumption"
                  name="Electric Consumption"
                  stroke={SERIES.consumption}
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <StatTable data={rangeAt100ChartData.length > 0 ? rangeAt100ChartData.map(d => ({ ...d, wltp: wltpKm ?? undefined })) : [{wltp: wltpKm ?? undefined}]} dataKeys={[
            { key: "range_estimated_full", label: "Range at 100% primary", color: SERIES.range, unit: distanceLabel(unitSystem), decimals: 0, convert: (v: number) => usesMiles(unitSystem) ? kmToMiles(v) : v },
            { key: "consumption", label: "Electric Consumption primary", color: SERIES.consumption, unit: consumptionLabel, decimals: 2, convert: (v: number) => kwhPer100kmToDisplay(v, unitSystem) },
            { key: "wltp", label: "WLTP primary", color: SERIES.reference, unit: distanceLabel(unitSystem), decimals: 0, convert: (v: number) => usesMiles(unitSystem) ? kmToMiles(v) : v }
          ]} />
          </>
        ) : (
          <EmptyChart>
            <p>Range at 100% and WLTP will appear as the collector stores drive data.</p>
            <p className="text-xs">Electric consumption ({consumptionLabel}) will be added when derived from drive data.</p>
          </EmptyChart>
        )}
      </Panel>

      {/* ── Efficiency ── */}
      <Panel title="Efficiency" icon={BarChart3}>
        {efficiencyChartData.length > 0 ? (
          <>
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={efficiencyChartData.map((d) => ({
                  ...d,
                  ref100: 100,
                }))}
                margin={{ top: 8, right: 8, left: 8, bottom: 8 }}
              >
                <XAxis
                  {...chartAxis}
                  dataKey="timeMs"
                  type="number"
                  domain={efficiencyDomain}
                  tickFormatter={(v) => {
                    const span = efficiencyDomain[1] - efficiencyDomain[0];
                    return span <= 24 * 60 * 60 * 1000
                      ? format(new Date(v), "HH:mm")
                      : format(new Date(v), "d MMM");
                  }}
                />
                <CartesianGrid {...chartGrid} />
                {bandTimestamps.map((band, i) => (
                  <ReferenceArea
                    key={`eff-${band.from_date}-${i}`}
                    x1={band.fromMs}
                    x2={band.toMs}
                    fill={STATE_COLORS[band.state] ?? "rgba(128,128,128,0.2)"}
                    strokeOpacity={0}
                  />
                ))}
                <YAxis
                  {...chartValueAxis}
                  tickFormatter={(v) => `${v}`}
                  domain={['auto', 'auto']}
                  label={axisLabel("%", "y")}
                />
                <Tooltip
                  cursor={chartTooltip.cursor}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    return (
                      <TooltipCard
                        title={timeTooltipTitle(label)}
                        rows={payload.map((p) => ({
                          key: String(p.dataKey),
                          name: p.name,
                          color: p.color,
                          value: p.value != null ? `${Number(p.value).toFixed(1)}%` : "—",
                        }))}
                      />
                    );
                  }}
                />
                <Area
                  {...motion}
                  type="step"
                  dataKey="efficiency_pct"
                  name="Efficiency primary"
                  stroke={SERIES.efficiency}
                  fill={SERIES.efficiency}
                  fillOpacity={0.15}
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                />
                <Line
                  {...motion}
                  type="monotone"
                  dataKey="ref100"
                  name="100% = WLTP Range"
                  stroke={SERIES.reference}
                  strokeWidth={1}
                  strokeDasharray="4 4"
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <StatTable data={efficiencyChartData.map(d => ({...d, ref100: 100}))} dataKeys={[
            { key: "efficiency_pct", label: "Efficiency primary", color: SERIES.efficiency, unit: "%", decimals: 1 },
            { key: "ref100", label: "100% = WLTP Range", color: SERIES.reference, unit: "%", decimals: 0 }
          ]} />
          </>
        ) : (
          <EmptyChart>Efficiency vs WLTP will appear as drive data and WLTP are available.</EmptyChart>
        )}
      </Panel>

      {/* ── Charging Power & Rate ── */}
      {chargingChartData.length > 0 && (
        <Panel title="Charging Power & Rate" icon={Zap} iconClassName="text-iv-green">
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={chargingChartData}
                margin={{ top: 8, right: 8, left: 8, bottom: 8 }}
              >
                <XAxis
                  {...chartAxis}
                  dataKey="timeMs"
                  type="number"
                  domain={chargingDomain}
                  tickFormatter={(v) => {
                    const span = chargingDomain[1] - chargingDomain[0];
                    return span <= 24 * 60 * 60 * 1000
                      ? format(new Date(v), "HH:mm")
                      : format(new Date(v), "d MMM");
                  }}
                />
                <CartesianGrid {...chartGrid} />
                {bandTimestamps.map((band, i) => (
                  <ReferenceArea
                    key={`ch-${band.from_date}-${i}`}
                    yAxisId="power"
                    x1={band.fromMs}
                    x2={band.toMs}
                    fill={STATE_COLORS[band.state] ?? "rgba(128,128,128,0.2)"}
                    strokeOpacity={0}
                  />
                ))}
                <YAxis
                  {...chartValueAxis}
                  yAxisId="power"
                  tickFormatter={(v) => `${v}`}
                  label={axisLabel("kW", "y")}
                />
                <YAxis
                  {...chartValueAxis}
                  yAxisId="rate"
                  orientation="right"
                  tickFormatter={(v) => toSpeedNumber(Number(v)).toFixed(0)}
                  label={axisLabel(speedLabel(unitSystem), "y-right")}
                />
                {(chargingChartData.some((d) => d.outside_temp != null || d.battery_temp != null)) && (
                  <YAxis
                    {...chartValueAxis}
                    yAxisId="temp"
                    orientation="right"
                    tickFormatter={(v) => toTempNumber(Number(v)).toFixed(0)}
                    label={axisLabel(tempLabel(unitSystem), "y-right")}
                  />
                )}
                <Tooltip
                  cursor={chartTooltip.cursor}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    return (
                      <TooltipCard
                        title={timeTooltipTitle(label)}
                        rows={payload.map((p) => ({
                          key: String(p.dataKey),
                          name: p.name,
                          color: p.color,
                          value: p.value != null ? (p.dataKey === "power" ? `${p.value} kW` : p.dataKey === "rate" ? formatSpeed(Number(p.value)) : formatTemp(Number(p.value))) : "—",
                        }))}
                      />
                    );
                  }}
                />
                <Line
                  {...motion}
                  yAxisId="power"
                  type="monotone"
                  dataKey="power"
                  name="Charging Power"
                  stroke={SERIES.chargePower}
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                />
                <Line
                  {...motion}
                  yAxisId="rate"
                  type="monotone"
                  dataKey="rate"
                  name="Charging Rate"
                  stroke={SERIES.chargeRate}
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                />

              </LineChart>
            </ResponsiveContainer>
          </div>
          <StatTable data={chargingChartData} dataKeys={[
            { key: "power", label: "Charging Power", color: SERIES.chargePower, unit: "kW", decimals: 1 },
            { key: "rate", label: "Charging Rate", color: SERIES.chargeRate, unit: speedLabel(unitSystem), decimals: 0, convert: (v: number) => usesMiles(unitSystem) ? kmhToMph(v) : v },
            { key: "outside_temp", label: "Outside Temperature", color: SERIES.outsideTemp, unit: tempLabel(unitSystem), decimals: 1, convert: (v: number) => usesFahrenheit(unitSystem) ? cToF(v) : v },
            { key: "battery_temp", label: "Battery Temperature", color: SERIES.batteryTemp, unit: tempLabel(unitSystem), decimals: 1, convert: (v: number) => usesFahrenheit(unitSystem) ? cToF(v) : v }
          ]} />
        </Panel>
      )}

      {/* ── States Timeline ── */}
      <Panel title="States Timeline" icon={Activity}>
        <div className="space-y-3">
          {STATE_TOGGLES.map(({ id, label, icon: Icon }) => {
            const bands = stateBands.filter((b) => b.state === id);
            const spanMs = rangeToMs - rangeFromMs || 1;

            return (
              <div key={id} className="grid grid-cols-[7rem_1fr] items-center gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Icon size={14} aria-hidden="true" className={cn("shrink-0",
                    id === "online" ? "text-iv-green" :
                    id === "climatization" ? "text-amber-400" :
                    id === "charging" ? "text-iv-cyan" : "text-purple-500"
                  )} />
                  <span className="text-xs font-medium text-iv-text truncate">{label}</span>
                </div>
                <div className="relative h-5 w-full bg-iv-border/30 rounded-full overflow-hidden">
                  {bands.map((b, i) => {
                    const fromMs = new Date(b.from_date).getTime();
                    const toMs = new Date(b.to_date).getTime();
                    // Clamp to visible range
                    const leftMs = Math.max(rangeFromMs, fromMs);
                    const rightMs = Math.min(rangeToMs, toMs);
                    if (leftMs > rightMs) return null; // Outside range entirely

                    const leftPct = ((leftMs - rangeFromMs) / spanMs) * 100;
                    const widthPct = ((rightMs - leftMs) / spanMs) * 100;

                    return (
                      <div
                        key={i}
                        className={cn("absolute h-full rounded-full opacity-85",
                          id === "online" ? "bg-iv-green" :
                          id === "climatization" ? "bg-amber-400" :
                          id === "charging" ? "bg-iv-cyan" : "bg-purple-500"
                        )}
                        style={{ left: `${leftPct}%`, width: `${Math.max(widthPct, 0.5)}%` }}
                        title={`${format(new Date(fromMs), "d MMM HH:mm")} - ${format(new Date(toMs), "HH:mm")}`}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div className="grid grid-cols-[7rem_1fr] gap-3 pt-1">
            <span />
            <div className="flex justify-between text-[11px] text-iv-muted tabular-nums">
              <span>{format(new Date(rangeFromMs), "d MMM HH:mm")}</span>
              <span>{format(new Date(rangeToMs), "d MMM HH:mm")}</span>
            </div>
          </div>
        </div>
      </Panel>

      {/* Period summary (existing stats table + bar charts when available) */}
      {/* ── Climate Penalty ── */}
      <SectionHeading icon={ThermometerSnowflake}>Climate Penalty</SectionHeading>
      <Panel
        title="Climate Penalty"
        icon={ThermometerSnowflake}
        subtitle={climatePenalty?.summary || "Analyzing climate data..."}
      >
        {climatePenalty?.by_temperature && climatePenalty.by_temperature.length > 0 ? (
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={climatePenalty.by_temperature.map(row => ({
                  temperature: row.temperature,
                  HEATING: row.states.HEATING?.avg_kwh_100km != null ? kwhPer100kmToDisplay(row.states.HEATING.avg_kwh_100km, unitSystem) : null,
                  COOLING: row.states.COOLING?.avg_kwh_100km != null ? kwhPer100kmToDisplay(row.states.COOLING.avg_kwh_100km, unitSystem) : null,
                  OFF: row.states.OFF?.avg_kwh_100km != null ? kwhPer100kmToDisplay(row.states.OFF.avg_kwh_100km, unitSystem) : null,
                }))}
                margin={{ top: 8, right: 8, left: 8, bottom: 16 }}
              >
                <XAxis
                  {...chartAxis}
                  dataKey="temperature"
                  tickFormatter={(v) => toTempNumber(Number(v)).toFixed(0)}
                  label={axisLabel(`Outside ${tempLabel(unitSystem)}`, "x")}
                />
                <YAxis
                  {...chartValueAxis}
                  tickFormatter={(v) => Number(v).toFixed(0)}
                  domain={["auto", "auto"]}
                  label={axisLabel(consumptionLabel, "y")}
                  width={64}
                />
                <CartesianGrid {...chartGrid} />
                <Tooltip
                  {...chartTooltip}
                  labelFormatter={(label) => formatTemp(Number(label))}
                />
                <Legend {...chartLegend} />
                <Line {...motion} type="monotone" dataKey="HEATING" stroke={CHART_COLORS.heating} strokeWidth={2} dot={{ r: 2 }} connectNulls name="Heating" />
                <Line {...motion} type="monotone" dataKey="COOLING" stroke={CHART_COLORS.cooling} strokeWidth={2} dot={{ r: 2 }} connectNulls name="Cooling" />
                <Line {...motion} type="monotone" dataKey="OFF" stroke={CHART_COLORS.charging} strokeWidth={2} strokeDasharray="4 4" dot={{ r: 1 }} connectNulls name="Climate Off" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <EmptyChart>No climate penalty data available for this period.</EmptyChart>
        )}
      </Panel>

      {/* ── Vampire Drain ── */}
      <SectionHeading icon={BatteryLow}>Vampire Drain</SectionHeading>
      <Panel title="Vampire Drain (Parked Standby)" icon={Battery}>
        {vampireDrain == null ? (
          <p className="text-sm text-iv-muted">Vampire drain will appear once parked samples are loaded.</p>
        ) : vampireDrain.has_data ? (
          <>
          {/* Summary cards */}
          <StatGrid cols={4} className="mb-6">
            <StatCard size="sm" label="Drain Rate" icon={BatteryLow} accent="text-iv-yellow" value={`${vampireDrain.avg_drain_pct_per_day.toFixed(2)}%`} context="per 24 h parked" />
            <StatCard size="sm" label="Daily Loss" icon={Zap} value={`${vampireDrain.drain_kwh_per_day.toFixed(3)} kWh`} context="per 24 h parked" />
            <StatCard size="sm" label="Weekly Cost" icon={Wallet} value={formatMoneyFromEur(vampireDrain.cost_per_week_eur)} context={`${vampireDrain.drain_kwh_per_week.toFixed(2)} kWh lost`} />
            <StatCard size="sm" label="Monthly Cost" icon={Wallet} accent="text-iv-red" value={formatMoneyFromEur(vampireDrain.cost_per_month_eur)} context={`${vampireDrain.drain_kwh_per_month.toFixed(2)} kWh lost`} />
          </StatGrid>

          {/* Cost breakdown */}
          <div className="grid grid-cols-3 gap-4 sm:gap-6 text-center">
            {([
              { label: "Per 24 h parked", value: formatMoneyFromEur(vampireDrain.cost_per_day_eur), sub: `${vampireDrain.drain_kwh_per_day.toFixed(3)} kWh lost`, color: "text-iv-text" },
              { label: "Per Week", value: formatMoneyFromEur(vampireDrain.cost_per_week_eur), sub: `${vampireDrain.drain_kwh_per_week.toFixed(2)} kWh lost`, color: "text-iv-cyan" },
              { label: "Per Month", value: formatMoneyFromEur(vampireDrain.cost_per_month_eur), sub: `${vampireDrain.drain_kwh_per_month.toFixed(2)} kWh lost`, color: "text-iv-red" },
            ] as const).map((item) => (
              <div key={item.label}>
                <p className="iv-stat-label text-iv-muted mb-1.5">{item.label}</p>
                <p className={cn("iv-stat-value text-2xl font-semibold", item.color)}>{item.value}</p>
                <p className="text-xs text-iv-muted mt-1 tabular-nums">{item.sub}</p>
              </div>
            ))}
          </div>
          <div className="mt-6 pt-4 border-t border-iv-border/60">
            <p className="text-sm text-iv-muted leading-relaxed">
              While parked, <span className="font-semibold text-iv-text">{vampireDrain.avg_drain_pct_per_day.toFixed(2)}% of your {vampireDrain.battery_capacity_kwh} kWh battery</span> is lost
              per 24 hours to standby systems.
              Based on {vampireDrain.sample_count} parked interval{vampireDrain.sample_count === 1 ? "" : "s"}
              {vampireDrain.zero_drop_count > 0 ? ` (${vampireDrain.zero_drop_count} with no displayed SoC drop)` : ""}
              {` over ${vampireDrain.parked_hours} parked hours`}.
              Electricity {formatMoneyFromEur(vampireDrain.electricity_price_eur_kwh, 4)}/kWh.
              If parked around the clock for a year, this costs approximately <span className="text-iv-yellow">{formatMoneyFromEur(vampireDrain.cost_per_month_eur * 12)}</span>.
            </p>
          </div>
          </>
        ) : (
          <p className="text-sm text-iv-muted">
            Not enough parked samples yet. Vampire drain is measured between trips
            that stay still, with SoC at both ends and no charging in between.
          </p>
        )}
      </Panel>

      {/* ── Period Summary ── */}
      {stats.length > 0 && (
        <Panel title="Period summary" icon={BarChart3}>
          <div className="overflow-x-auto -mx-5 sm:-mx-6">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-iv-border/60 text-left text-iv-muted">
                  <th scope="col" className="iv-stat-label px-5 sm:px-6 py-2.5">Period</th>
                  <th scope="col" className="iv-stat-label px-4 py-2.5 text-right">Drives</th>
                  <th scope="col" className="iv-stat-label px-4 py-2.5 text-right">Distance</th>
                  <th scope="col" className="iv-stat-label px-4 py-2.5 text-right">Charges</th>
                  <th scope="col" className="iv-stat-label px-4 py-2.5 text-right">Energy</th>
                  <th scope="col" className="iv-stat-label px-5 sm:px-6 py-2.5 text-right">Avg/Session</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {stats.map((s, i) => (
                  <tr key={i} className="border-b border-iv-border/40 last:border-0 hover:bg-iv-surface/50">
                    <td className="px-5 sm:px-6 py-2.5 text-iv-text">{new Date(s.period).toLocaleDateString()}</td>
                    <td className="px-4 py-2.5 text-right text-iv-green font-medium">{s.drives_count}</td>
                    <td className="px-4 py-2.5 text-right text-iv-text">{formatDistance(s.total_distance_km)}</td>
                    <td className="px-4 py-2.5 text-right text-iv-cyan font-medium">{s.charging_sessions_count}</td>
                    <td className="px-4 py-2.5 text-right text-iv-text">{s.total_energy_kwh.toFixed(1)} kWh</td>
                    <td className="px-5 sm:px-6 py-2.5 text-right text-iv-muted">{s.avg_energy_per_session_kwh.toFixed(1)} kWh</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}
