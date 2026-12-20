"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as Tabs from "@radix-ui/react-tabs";
import {
  ArrowLeft,
  BatteryMedium,
  Car,
  Fuel,
  Gauge,
  LayoutDashboard,
  Map as MapIcon,
  Plug,
  Target,
  Thermometer,
  TrendingUp,
} from "lucide-react";
import { DateRangePicker, type DateRangeValue } from "@/components/ui/DateRangePicker";
import { TabGroupBar, type TabDef } from "./TabGroupBar";
import {
  parsePeriod,
  periodStorageKey,
  resolvePeriod,
  samePeriod,
  serializePeriod,
  serializeStoredPeriod,
  withPeriodQuery,
  withoutPeriodQuery,
  type StatsPeriod,
} from "@/lib/statsPeriod";

import { CarOverviewDashboard } from "./CarOverviewDashboard";
import { TripsDashboard } from "./TripsDashboard";
import { MovementDashboard } from "./MovementDashboard";
import { DrivingDashboard } from "./DrivingDashboard";
import { ChargingDashboard } from "./ChargingDashboard";
import { BatterySoHDashboard } from "./BatterySoHDashboard";
import { ClimateDashboard } from "./ClimateDashboard";
import { EfficiencyDashboard } from "./EfficiencyDashboard";
import { IceTcoDashboard } from "./IceTcoDashboard";
import { PredictiveSocDashboard } from "./PredictiveSocDashboard";

export interface TimelineRange {
  from: Date;
  to: Date;
}


const TAB_GROUPS: { id: string; label: string; hint: string; tabs: TabDef[] }[] = [
  {
    id: "daily",
    label: "Daily",
    hint: "What you check after a drive",
    tabs: [
      { id: "car-overview", label: "Overview", icon: LayoutDashboard },
      { id: "trips", label: "Trips", icon: MapIcon },
      { id: "movement", label: "Movement", icon: Car },
      { id: "driving", label: "Driving", icon: Gauge },
      { id: "charging", label: "Charging", icon: Plug },
      { id: "battery-soh", label: "Battery", icon: BatteryMedium },
    ],
  },
  {
    id: "analysis",
    label: "Analysis",
    hint: "Deeper breakdowns",
    tabs: [
      { id: "climate", label: "Climate", icon: Thermometer },
      { id: "efficiency", label: "Efficiency", icon: TrendingUp },
      { id: "ice-tco", label: "EV vs ICE", icon: Fuel },
      { id: "predictive-soc", label: "Arrival SoC", icon: Target },
    ],
  },
];

export const ALL_TABS = TAB_GROUPS.flatMap((g) => g.tabs);

function isKnownTab(tab: string | undefined): tab is string {
  return !!tab && ALL_TABS.some((t) => t.id === tab);
}

function readStoredPeriod(vehicleId: string): string | null {
  try {
    return window.sessionStorage.getItem(periodStorageKey(vehicleId));
  } catch {
    // Storage can be disabled (private mode, blocked cookies); the URL still carries the period.
    return null;
  }
}

function rememberPeriod(vehicleId: string, period: StatsPeriod): void {
  try {
    window.sessionStorage.setItem(periodStorageKey(vehicleId), serializeStoredPeriod(period));
  } catch {
    // See readStoredPeriod.
  }
}

export function StatisticsShell({
  vehicleId,
  initialTab,
}: {
  vehicleId: string;
  initialTab?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? "";
  const urlFrom = searchParams?.get("from") ?? null;
  const urlTo = searchParams?.get("to") ?? null;
  const [activeTab, setActiveTab] = useState<string>(
    isKnownTab(initialTab) ? initialTab : "car-overview",
  );
  // `chosen`: the period was picked or arrived by URL or storage. The default (last 7 days) is
  // not chosen: it stays out of the URL and storage, so it is "the last 7 days" again next time.
  const [selection, setSelection] = useState<{ period: StatsPeriod; chosen: boolean } | null>(null);
  const dateRange: DateRangeValue | null = selection?.period ?? null;
  const chosen = selection?.chosen ?? false;

  // One period per vehicle for every tab. Resolved after mount (sessionStorage and "now" exist
  // only in the browser), so the server render and the first client render match. Runs again
  // when back/forward changes the period in the URL.
  useEffect(() => {
    const { period, source } = resolvePeriod({
      urlFrom,
      urlTo,
      stored: readStoredPeriod(vehicleId),
      now: new Date(),
    });
    if (source === "url") rememberPeriod(vehicleId, period);
    const isChosen = source !== "default";
    setSelection((prev) =>
      prev && prev.chosen === isChosen && samePeriod(prev.period, period) ? prev : { period, chosen: isChosen },
    );
  }, [vehicleId, urlFrom, urlTo]);

  useEffect(() => {
    if (isKnownTab(initialTab)) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const selectTab = useCallback(
    (tabId: string) => {
      if (!isKnownTab(tabId) || tabId === activeTab) return;
      setActiveTab(tabId);
      // Each tab is its own route, so the shell remounts: a chosen period has to travel in the URL.
      const query = dateRange && chosen ? withPeriodQuery(search, dateRange) : withoutPeriodQuery(search);
      router.replace(`/vehicles/${vehicleId}/statistics/${tabId}${query ? `?${query}` : ""}`, { scroll: false });
    },
    [activeTab, chosen, dateRange, router, search, vehicleId],
  );

  const changePeriod = useCallback(
    (next: DateRangeValue) => {
      // Same validation as a link: whole local days, at most MAX_PERIOD_DAYS.
      const { from, to } = serializePeriod(next);
      const period = parsePeriod(from, to);
      if (!period) return;
      setSelection({ period, chosen: true });
      rememberPeriod(vehicleId, period);
      router.replace(`/vehicles/${vehicleId}/statistics/${activeTab}?${withPeriodQuery(search, period)}`, {
        scroll: false,
      });
    },
    [activeTab, router, search, vehicleId],
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const idx = ALL_TABS.findIndex((t) => t.id === activeTab);
      if (e.key === "ArrowRight" && idx < ALL_TABS.length - 1) selectTab(ALL_TABS[idx + 1].id);
      if (e.key === "ArrowLeft" && idx > 0) selectTab(ALL_TABS[idx - 1].id);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [activeTab, selectTab]);

  const activeLabel = useMemo(
    () => ALL_TABS.find((t) => t.id === activeTab)?.label ?? "Advanced",
    [activeTab],
  );

  if (!dateRange) {
    return (
      <div className="mx-auto max-w-6xl space-y-6 overflow-x-hidden">
        <div className="flex items-center justify-center py-24">
          <div className="text-iv-muted text-sm">Loading period…</div>
        </div>
      </div>
    );
  }

  const range: TimelineRange = { from: dateRange.from, to: dateRange.to };

  return (
    <div className="mx-auto max-w-6xl space-y-6 overflow-x-hidden">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href={`/vehicles/${vehicleId}`}
          className="iv-press flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg border border-iv-border bg-iv-surface text-iv-muted hover:text-iv-text hover:border-iv-green/40"
          aria-label="Back to vehicle"
        >
          <ArrowLeft size={18} />
        </Link>
        <div className="min-w-0">
          <p className="iv-stat-label text-iv-muted">Advanced statistics</p>
          <h1 className="text-xl font-semibold tracking-[-0.015em] text-iv-text truncate">{activeLabel}</h1>
        </div>
      </div>

      {/* The groups sit side by side when they fit (each grows by its tab count, so the row is
          full) and wrap to one full-width row each when they do not. Every group has a divider on
          its left; the wrapper is pulled 17 px left into the overflow-hidden padding, so the
          divider of the first group in each row is clipped and only the one between groups shows. */}
      <nav aria-label="Statistics pages" className="glass overflow-hidden rounded-2xl p-3 sm:p-4">
        <div className="-ml-[17px] flex flex-wrap gap-x-4 gap-y-3">
          {TAB_GROUPS.map((group) => (
            <TabGroupBar
              key={group.id}
              label={group.label}
              hint={group.hint}
              tabs={group.tabs}
              activeTab={activeTab}
              onSelect={selectTab}
              className="basis-full border-l border-iv-border/70 pl-4 sm:basis-auto"
              style={{ flexGrow: group.tabs.length }}
            />
          ))}
        </div>
      </nav>

      <div className="flex items-center gap-3">
        <span className="iv-stat-label text-iv-muted whitespace-nowrap hidden sm:inline-block">
          Period
        </span>
        <DateRangePicker value={dateRange} onChange={changePeriod} />
      </div>

      {/* Keyed by tab: the new view fades in once when it is selected (not on data refreshes). */}
      <div key={activeTab} className="iv-fade">
        <Tabs.Root value={activeTab} onValueChange={selectTab}>
          <Tabs.Content value="car-overview">
            <CarOverviewDashboard vehicleId={vehicleId} dateRange={range} />
          </Tabs.Content>
          <Tabs.Content value="trips">
            <TripsDashboard vehicleId={vehicleId} dateRange={range} />
          </Tabs.Content>
          <Tabs.Content value="movement">
            <MovementDashboard vehicleId={vehicleId} dateRange={range} />
          </Tabs.Content>
          <Tabs.Content value="driving">
            <DrivingDashboard vehicleId={vehicleId} dateRange={dateRange} />
          </Tabs.Content>
          <Tabs.Content value="charging">
            <ChargingDashboard vehicleId={vehicleId} dateRange={dateRange} />
          </Tabs.Content>
          <Tabs.Content value="battery-soh">
            <BatterySoHDashboard vehicleId={vehicleId} dateRange={dateRange} />
          </Tabs.Content>
          <Tabs.Content value="climate">
            <ClimateDashboard vehicleId={vehicleId} dateRange={dateRange} />
          </Tabs.Content>
          <Tabs.Content value="efficiency">
            <EfficiencyDashboard vehicleId={vehicleId} dateRange={dateRange} />
          </Tabs.Content>
          <Tabs.Content value="ice-tco">
            <IceTcoDashboard vehicleId={vehicleId} dateRange={dateRange} />
          </Tabs.Content>
          <Tabs.Content value="predictive-soc">
            <PredictiveSocDashboard vehicleId={vehicleId} dateRange={dateRange} />
          </Tabs.Content>
        </Tabs.Root>
      </div>
    </div>
  );
}
