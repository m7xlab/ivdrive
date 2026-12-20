import { ReactNode } from "react";
import { redirect } from "next/navigation";
import { periodQuerySuffix } from "@/lib/statsPeriod";

interface PageProps {
  params: Promise<{ id: string; tab: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

const VALID_TABS = [
  "car-overview",
  "trips",
  "movement",
  "driving-stats",
  "charging-stats",
  "charging-curve",
  "hvac-isolation",
  "climate-penalty",
  "charging-curve-integrals",
  "elevation-penalty",
  "speed-temp-matrix",
  "ice-tco",
  "route-efficiency",
  "predictive-soc",
  "mileage",
  "battery-soh",
] as const;

const TAB_ALIASES: Record<string, string> = {
  elevation: "elevation-penalty",
  "speed-temp": "speed-temp-matrix",
  "ice-vs-ev": "ice-tco",
  "arrival-soc": "predictive-soc",
};

export default async function VehicleStatisticsTabPage({ params, searchParams }: PageProps): Promise<ReactNode> {
  const { id, tab } = await params;
  const canonical = TAB_ALIASES[tab] ?? tab;
  // Redirects keep a chosen period (?from=&to=), so a shared alias link opens on it.
  const period = periodQuerySuffix(await searchParams);

  if (!(VALID_TABS as readonly string[]).includes(canonical)) {
    redirect(`/vehicles/${id}/statistics${period}`);
  }

  if (canonical !== tab) {
    redirect(`/vehicles/${id}/statistics/${canonical}${period}`);
  }

  const { StatisticsShell } = await import("@/components/statistics/StatisticsShell");
  return <StatisticsShell vehicleId={id} initialTab={canonical} />;
}
