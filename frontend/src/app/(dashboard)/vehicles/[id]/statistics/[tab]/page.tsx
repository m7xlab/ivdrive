import { ReactNode } from "react";
import { redirect } from "next/navigation";
import { periodQuerySuffix } from "@/lib/statsPeriod";
import { resolveStatisticsTab } from "@/lib/statisticsTabs";

interface PageProps {
  params: Promise<{ id: string; tab: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function VehicleStatisticsTabPage({ params, searchParams }: PageProps): Promise<ReactNode> {
  const { id, tab } = await params;
  const canonical = resolveStatisticsTab(tab);
  // Redirects keep a chosen period (?from=&to=), so a shared alias link opens on it.
  const period = periodQuerySuffix(await searchParams);

  if (canonical == null) {
    redirect(`/vehicles/${id}/statistics${period}`);
  }

  if (canonical !== tab) {
    redirect(`/vehicles/${id}/statistics/${canonical}${period}`);
  }

  const { StatisticsShell } = await import("@/components/statistics/StatisticsShell");
  return <StatisticsShell vehicleId={id} initialTab={canonical} />;
}
