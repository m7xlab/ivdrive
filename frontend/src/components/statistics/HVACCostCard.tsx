"use client";

import { useEffect, useState } from "react";
import { ThermometerSnowflake } from "lucide-react";

import { api } from "@/lib/api";
import { useLocale } from "@/lib/locale";
import { DetailCard } from "@/components/statistics/OverviewDetailCards";

interface HVACMetric {
  band: string;
  representative_temp_celsius: number;
  avg_kwh_100km: number;
  reference_kwh_100km: number | null;
  hvac_cost_kwh_100km: number;
  trip_count: number;
  message: string;
}

interface HVACCostResponse {
  metrics: HVACMetric[];
  reference_band: string;
  reference_kwh_100km: number | null;
  summary: string;
}

/** The temperature band where heating or cooling costs the most; null when no band costs anything. */
export function hvacTopMetric(data: HVACCostResponse | null | undefined): HVACMetric | null {
  const costly = (data?.metrics ?? []).filter((m) => m.hvac_cost_kwh_100km > 0);
  if (!costly.length) return null;
  return [...costly].sort((a, b) => b.hvac_cost_kwh_100km - a.hvac_cost_kwh_100km)[0];
}

/**
 * Loads the HVAC cost once per vehicle (GET /analytics/hvac-cost, unchanged) and returns its top
 * band, so the page can leave the card out when there is nothing to show. Nothing is fetched until
 * `enabled` (the Statistics tab is open), as before when the card fetched on mount.
 *
 * A failed request is not cached: `failed` is set so the page can say so (a load error is not
 * "no data"), and the next time the tab opens it is tried again.
 */
export function useHVACTopMetric(
  vehicleId: string,
  enabled = true,
): { loading: boolean; failed: boolean; metric: HVACMetric | null } {
  const [state, setState] = useState<{ metric: HVACMetric | null; id: string | null; failed: boolean }>({ metric: null, id: null, failed: false });
  const settled = state.id === vehicleId;
  const fetched = settled && !state.failed;
  useEffect(() => {
    if (!enabled || fetched) return;
    let alive = true;
    api.getHVACCost(vehicleId)
      .then((res: HVACCostResponse) => { if (alive) setState({ metric: hvacTopMetric(res), id: vehicleId, failed: false }); })
      .catch((err: unknown) => {
        console.error("Failed to fetch HVAC cost", err);
        if (alive) setState({ metric: null, id: vehicleId, failed: true });
      });
    return () => { alive = false; };
  }, [vehicleId, enabled, fetched]);
  return settled ? { loading: false, failed: state.failed, metric: state.metric } : { loading: true, failed: false, metric: null };
}

/** The HVAC cost of the costliest temperature band. Rendered only when there is such a band. */
function HVACCostCard({ metric }: { metric: HVACMetric }) {
  const { formatTemp, consumptionLabel, kwhPer100ToDisplay } = useLocale();
  const cost = metric.hvac_cost_kwh_100km;
  const temp = Number(metric.representative_temp_celsius);
  return (
    <DetailCard
      title="HVAC Cost"
      icon={<ThermometerSnowflake size={14} className="text-iv-cyan" />}
      bgIcon={<ThermometerSnowflake size={72} />}
      bgTone="text-iv-cyan"
      how={`From your latest 100 trips over 2 km with an energy and temperature figure: the average consumption of city and mixed-speed trips in each temperature band, minus the average of the trips in the mild bands (${formatTemp(0)} to ${formatTemp(20)}). The band with the largest extra consumption is shown.`}
      footer={`${metric.trip_count} trip${metric.trip_count === 1 ? "" : "s"} in this band`}
      testId="detail-hvac-cost"
    >
      <div className="flex items-baseline gap-1.5 flex-wrap">
        <span className="iv-stat-value text-xl font-semibold text-iv-cyan">~{kwhPer100ToDisplay(cost).toFixed(1)}</span>
        <span className="text-xs text-iv-muted">{consumptionLabel} at {formatTemp(temp)}</span>
      </div>
      <div className="mt-3 flex justify-between text-xs">
        <span className="text-iv-muted">Band</span>
        <span className="font-mono text-iv-text">{metric.band}</span>
      </div>
    </DetailCard>
  );
}

export { HVACCostCard };
export type { HVACCostResponse, HVACMetric };
