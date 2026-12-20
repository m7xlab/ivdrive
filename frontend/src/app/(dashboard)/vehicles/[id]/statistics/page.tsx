import { redirect } from "next/navigation";
import { periodQuerySuffix } from "@/lib/statsPeriod";

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function VehicleStatisticsRedirectPage({ params, searchParams }: PageProps): Promise<never> {
  const { id } = await params;
  // Keep a chosen period (?from=&to=) through the redirect.
  redirect(`/vehicles/${id}/statistics/car-overview${periodQuerySuffix(await searchParams)}`);
}
