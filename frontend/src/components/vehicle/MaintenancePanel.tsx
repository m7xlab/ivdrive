"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { endOfDay, format, startOfDay, subDays } from "date-fns";
import { ArrowRight, CalendarClock, Droplets, Gauge, Route, TrendingUp, Wrench } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Panel, PanelEmpty, PanelLoading } from "@/components/ui/Panel";
import { StatCard } from "@/components/ui/StatCard";
import { api } from "@/lib/api";
import { CHART_COLORS, chartAxis, chartGrid, chartTooltip, chartValueAxis, lineSeries, seriesMotion } from "@/lib/chartTheme";
import { cn } from "@/lib/cn";
import { fillSpanClasses } from "@/lib/gridFill";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { useLocale } from "@/lib/locale";
import {
  calendarDaysBetween,
  chartTimeDomain,
  dailyOdometer,
  kmLeftNow,
  PACE_WINDOW_DAYS,
  projectService,
  recentPace,
  roundProjected,
  serviceDueDate,
  trackingStartInWindow,
  visibleMaintenanceTiles,
  type MaintenanceReport,
  type MaintenanceTile,
  type RecentPace,
  type ServiceProjection,
} from "@/lib/maintenance";
import type { OdometerReading } from "@/lib/mileageForecast";
import { calculateStatisticsLimit } from "@/lib/periodLimit";

/** Days of odometer history the chart shows. */
export const CHART_DAYS = 90;
/** Odometer rows asked for; readings come once per poll, so a full answer may not reach back 90 days. */
export const ODOMETER_LIMIT = 10_000;
/** The tab's data is kept this long; switching tabs inside it does not ask again. */
export const MAINTENANCE_STALE_MS = 5 * 60_000;

export interface MaintenanceData {
  /** The newest maintenance report; null when there is none or it could not be loaded. */
  report: MaintenanceReport | null;
  /** One odometer reading per day, oldest first. */
  odometer: Array<{ t: number; km: number }>;
  /** The recent driving pace; null when there is too little data to project from. */
  pace: RecentPace | null;
  /** When the answer was put together (epoch ms): "now" for every figure derived from it. */
  fetchedAt: number;
}

/**
 * Loads what the tab shows and nothing more: the newest maintenance report (limit 1; the endpoint
 * returns newest first), the last 90 days of odometer readings for the chart (one per day kept)
 * and the daily distances of the last 30 complete days for the pace. A failed part leaves its
 * section out; only when everything fails does the request fail.
 */
export async function fetchMaintenanceData(vehicleId: string, now: Date = new Date()): Promise<MaintenanceData> {
  const chartFrom = startOfDay(subDays(now, CHART_DAYS - 1));
  const paceFrom = startOfDay(subDays(now, PACE_WINDOW_DAYS));
  const paceTo = endOfDay(subDays(now, 1));
  const paceLimit = calculateStatisticsLimit("day", paceFrom.toISOString(), paceTo.toISOString());

  const [m, o, s, before] = await Promise.allSettled([
    api.getMaintenance(vehicleId, 1),
    api.getOdometer(vehicleId, ODOMETER_LIMIT, chartFrom.toISOString()),
    api.getStatistics(vehicleId, "day", paceLimit, paceFrom.toISOString(), paceTo.toISOString()),
    // The newest reading before the pace window, if any: proves tracking began before it.
    api.getOdometer(vehicleId, 1, undefined, paceFrom.toISOString()),
  ]);
  if (m.status === "rejected" && o.status === "rejected" && s.status === "rejected") throw m.reason;

  const reports: MaintenanceReport[] = m.status === "fulfilled" && Array.isArray(m.value) ? m.value : [];
  const readings: OdometerReading[] = o.status === "fulfilled" && Array.isArray(o.value) ? o.value : [];
  const rows: Array<{ total_distance_km: number | null }> = s.status === "fulfilled" && Array.isArray(s.value) ? s.value : [];
  const odometer = dailyOdometer(readings);

  const trackedSince = trackingStartInWindow({
    readingBeforeWindow: before.status === "fulfilled" ? (Array.isArray(before.value) ? before.value.length > 0 : null) : null,
    windowReadings: o.status === "fulfilled" ? readings.length : null,
    limit: ODOMETER_LIMIT,
    firstWindowReadingT: odometer.length ? odometer[0].t : null,
  });
  const pace =
    s.status === "fulfilled"
      ? recentPace(rows.map((r) => r.total_distance_km), { from: paceFrom, to: paceTo }, trackedSince)
      : null;

  return { report: reports[0] ?? null, odometer, pace, fetchedAt: now.getTime() };
}

/** The tab's data, cached per vehicle so a tab switch inside MAINTENANCE_STALE_MS does not refetch. */
export function useMaintenanceData(vehicleId: string) {
  return useQuery({
    queryKey: ["vehicle-maintenance", vehicleId],
    queryFn: () => fetchMaintenanceData(vehicleId),
    staleTime: MAINTENANCE_STALE_MS,
  });
}

/** The Maintenance tab of the vehicle page. */
export function MaintenancePanel({ vehicleId }: { vehicleId: string }) {
  const { data, isPending, isError } = useMaintenanceData(vehicleId);
  return <MaintenanceView vehicleId={vehicleId} data={data ?? null} loading={isPending} failed={isError && !data} />;
}

const TILE_COLS = { base: 2, md: 3, xl: 4 } as const;

export function MaintenanceView({
  vehicleId,
  data,
  loading,
  failed = false,
}: {
  vehicleId: string;
  data: MaintenanceData | null;
  loading: boolean;
  failed?: boolean;
}) {
  const { formatDistance, kmToDisplay, distanceLabel } = useLocale();
  const reducedMotion = usePrefersReducedMotion();

  if (loading) {
    return (
      <div className="space-y-4" data-testid="maintenance-loading">
        <PanelLoading label="Loading maintenance status" className="min-h-[9rem]" />
        <PanelLoading label="Loading mileage chart" />
      </div>
    );
  }
  if (failed || !data) {
    return <PanelEmpty icon={Wrench}>Could not load the maintenance data. Try again in a moment.</PanelEmpty>;
  }

  const { report, odometer, pace } = data;
  const now = new Date(data.fetchedAt);
  const latestKm = odometer.length ? odometer[odometer.length - 1].km : null;
  const tiles = visibleMaintenanceTiles(report, latestKm);

  if (tiles.length === 0 && odometer.length === 0) {
    return <PanelEmpty icon={Wrench}>No maintenance data yet</PanelEmpty>;
  }

  const inspectionDate = report ? serviceDueDate(report.captured_at, report.inspection_due_in_days) : null;
  const inspectionDaysLeft = inspectionDate ? calendarDaysBetween(now, inspectionDate) : null;
  const oilDate = report ? serviceDueDate(report.captured_at, report.oil_service_due_in_days) : null;
  const oilDaysLeft = oilDate ? calendarDaysBetween(now, oilDate) : null;
  const inspectionKmLeft = report ? kmLeftNow(report, report.inspection_due_in_km, latestKm) : null;
  const oilKmLeft = report ? kmLeftNow(report, report.oil_service_due_in_km, latestKm) : null;

  const inspection = projectService({ daysLeft: inspectionDaysLeft, kmLeft: inspectionKmLeft, pace }, now);
  const oil = projectService({ daysLeft: oilDaysLeft, kmLeft: oilKmLeft, pace }, now);

  const day = (d: Date) => format(d, "d MMM yyyy");
  const dueTone = (n: number | null) => (n == null ? "neutral" : n < 0 ? "danger" : n <= 30 ? "warning" : "neutral");
  const kmTone = (km: number | null) => (km == null ? "neutral" : km <= 0 ? "danger" : km <= 1000 ? "warning" : "neutral");

  const TILE: Record<MaintenanceTile, ReactNode> = {
    odometer: (
      <StatCard
        label="Odometer"
        icon={Gauge}
        value={formatDistance(report?.mileage_in_km ?? latestKm, 0)}
        context={report?.mileage_in_km == null ? "newest odometer reading" : null}
        countUp={false}
      />
    ),
    inspectionDays: (
      <StatCard
        label="Inspection due"
        icon={CalendarClock}
        tone={dueTone(inspectionDaysLeft)}
        value={inspectionDaysLeft != null ? String(Math.abs(inspectionDaysLeft)) : null}
        unit={inspectionDaysLeft != null ? (inspectionDaysLeft < 0 ? "days overdue" : "days") : undefined}
        context={inspectionDate ? `on ${day(inspectionDate)}` : null}
        countUp={false}
      />
    ),
    inspectionKm: (
      <StatCard
        label={`Inspection ${distanceLabel}`}
        icon={Route}
        tone={kmTone(inspectionKmLeft)}
        value={inspectionKmLeft != null ? formatDistance(Math.abs(inspectionKmLeft), 0) : null}
        context={inspectionKmLeft != null && inspectionKmLeft <= 0 ? "past the limit" : "left until the inspection"}
        countUp={false}
      />
    ),
    oilDays: (
      <StatCard
        label="Oil service"
        icon={Droplets}
        tone={dueTone(oilDaysLeft)}
        value={oilDaysLeft != null ? String(Math.abs(oilDaysLeft)) : null}
        unit={oilDaysLeft != null ? (oilDaysLeft < 0 ? "days overdue" : "days") : undefined}
        context={oilDate ? `on ${day(oilDate)}` : null}
        countUp={false}
      />
    ),
    oilKm: (
      <StatCard
        label={`Oil service ${distanceLabel}`}
        icon={Droplets}
        tone={kmTone(oilKmLeft)}
        value={oilKmLeft != null ? formatDistance(Math.abs(oilKmLeft), 0) : null}
        context={oilKmLeft != null && oilKmLeft <= 0 ? "past the limit" : "left until the oil service"}
        countUp={false}
      />
    ),
  };
  const spans = fillSpanClasses(tiles.length, TILE_COLS);

  const paceText = pace ? formatDistance(pace.kmPerDay, pace.kmPerDay < 10 ? 1 : 0) : "";
  const projectionLines = (name: string, p: ServiceProjection | null, dueDate: Date | null): string[] => {
    if (!p || !pace) return [];
    const out: string[] = [];
    if (p.kmByDueDate != null && dueDate) {
      out.push(
        `At your recent pace (~${paceText}/day) you'll have driven ~${roundProjected(kmToDisplay(p.kmByDueDate)).toLocaleString()} ${distanceLabel} by the ${name} date (${day(dueDate)}).`,
      );
    }
    if (p.first === "km" && p.kmLimitDate) {
      out.push(`The ${name} ${distanceLabel} limit comes first: around ${day(p.kmLimitDate)}, before the ${name} date.`);
    } else if (p.first === "date") {
      out.push(`The ${name} date comes first; its ${distanceLabel} limit would follow around ${p.kmLimitDate ? day(p.kmLimitDate) : "later"}.`);
    } else if (p.first === "same") {
      out.push(`The ${name} date and its ${distanceLabel} limit fall within a day of each other.`);
    } else if (p.kmByDueDate == null && p.kmLimitDate) {
      out.push(`At your recent pace (~${paceText}/day) the ${name} ${distanceLabel} limit is reached around ${day(p.kmLimitDate)}.`);
    }
    return out;
  };
  const inspectionLines = projectionLines("inspection", inspection, inspectionDate);
  const oilLines = projectionLines("oil service", oil, oilDate);
  const hasProjection = inspectionLines.length > 0 || oilLines.length > 0;

  const inspectionOverdue = inspectionDaysLeft != null && inspectionDaysLeft < 0 && inspectionDate != null;
  const chartData = odometer.map((p) => ({ t: p.t, km: kmToDisplay(p.km) }));

  return (
    <div className="space-y-4" data-testid="maintenance-panel">
      {tiles.length > 0 && (
        <Panel
          title="Maintenance status"
          icon={Wrench}
          meta={report ? <span>Reported {day(new Date(report.captured_at))}</span> : null}
          data-testid="maintenance-status"
        >
          <div className="iv-stagger grid grid-cols-12 gap-3 sm:gap-4 auto-rows-fr">
            {tiles.map((key, i) => (
              <div key={key} className={cn("min-w-0 grid", spans[i])} data-tile={key}>
                {TILE[key]}
              </div>
            ))}
          </div>
          {hasProjection && pace && (
            <div className="mt-4 flex gap-2 text-sm text-iv-muted leading-relaxed" data-testid="maintenance-projection">
              <TrendingUp size={16} className="mt-0.5 shrink-0 text-iv-cyan" aria-hidden="true" />
              <div className="space-y-1">
                {[...inspectionLines.map((line, i) => ({ key: `inspection-${i}`, line })), ...oilLines.map((line, i) => ({ key: `oil-${i}`, line }))].map(
                  ({ key, line }) => (
                    <p key={key} className="text-iv-text">{line}</p>
                  ),
                )}
                <p className="text-xs">
                  Pace: average daily distance over the last {pace.days} days, idle days included. A projection, not a promise.
                </p>
              </div>
            </div>
          )}
        </Panel>
      )}

      {odometer.length > 0 && (
        <Panel
          title={`Mileage, last ${CHART_DAYS} days`}
          icon={Gauge}
          meta={
            <Link
              href={`/vehicles/${vehicleId}/statistics/driving`}
              className="inline-flex items-center gap-1 text-iv-cyan hover:underline"
              data-testid="maintenance-driving-link"
            >
              Odometer history and forecast
              <ArrowRight size={12} aria-hidden="true" />
            </Link>
          }
          subtitle="One reading per day. The full history and its forecast are in Advanced statistics, Driving."
          data-testid="maintenance-chart"
        >
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="maintenanceMileageFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={CHART_COLORS.driving} stopOpacity={0.25} />
                    <stop offset="100%" stopColor={CHART_COLORS.driving} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid {...chartGrid} />
                <XAxis
                  {...chartAxis}
                  dataKey="t"
                  type="number"
                  scale="time"
                  domain={chartTimeDomain(chartData.map((p) => p.t), inspectionOverdue ? inspectionDate!.getTime() : null)}
                  tickFormatter={(v: number) => format(new Date(v), "d MMM")}
                />
                <YAxis
                  {...chartValueAxis}
                  domain={["auto", "auto"]}
                  tickFormatter={(v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`)}
                />
                <Tooltip
                  cursor={chartTooltip.cursor}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const p = payload[0].payload as { t: number; km: number };
                    return (
                      <div className="rounded-xl bg-iv-charcoal border border-iv-border px-3 py-2 shadow-xl tabular-nums">
                        <p className="text-xs text-iv-muted">{format(new Date(p.t), "d MMM yyyy")}</p>
                        <p className="text-sm font-semibold text-iv-text">
                          {Math.round(p.km).toLocaleString()} {distanceLabel}
                        </p>
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="km"
                  stroke={CHART_COLORS.driving}
                  fill="url(#maintenanceMileageFill)"
                  {...lineSeries}
                  {...seriesMotion(reducedMotion)}
                />
                {inspectionOverdue && (
                  <ReferenceLine
                    x={inspectionDate!.getTime()}
                    stroke={CHART_COLORS.danger}
                    strokeDasharray="4 4"
                    label={{ value: "Inspection due", position: "insideTopLeft", fill: CHART_COLORS.danger, fontSize: 10 }}
                  />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      )}
    </div>
  );
}
