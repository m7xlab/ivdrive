"use client";

import { useEffect, useState } from "react";
import { Thermometer } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import {
  axisLabel,
  BAR_RADIUS,
  chartAxis,
  chartBarTooltip,
  chartGrid,
  chartMargin,
  chartValueAxis,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { useLocale } from "@/lib/locale";
import { cToF, usesFahrenheit } from "@/lib/units";
import type { TimelineRange } from "./StatisticsShell";
import { SectionCollapsed, SectionFailed } from "./StatSection";

interface ConsumptionByTemp {
  cold: number | null;
  mild: number | null;
  optimal: number | null;
  hot: number | null;
}

/**
 * Consumption per outside-temperature bracket. The figures come from the predictive-SoC endpoint
 * (the same call and window the Arrival SoC page makes); the chart moved here from that page.
 */
export function ConsumptionByTemperatureSection({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  const { consumptionLabel, kwhPer100ToDisplay, unitSystem } = useLocale();
  const [byTemp, setByTemp] = useState<ConsumptionByTemp | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    let cancelled = false;
    const fetchData = async () => {
      try {
        setLoading(true);
        const fromStr = dateRange?.from?.toISOString();
        const toStr = dateRange?.to?.toISOString();
        const res = await api.getPredictiveSoc(vehicleId, fromStr, toStr);
        if (!cancelled) {
          setByTemp(res?.consumption_by_temp ?? null);
          setFailed(false);
        }
      } catch (err) {
        console.error("Failed to fetch consumption by temperature", err);
        if (!cancelled) {
          setByTemp(null);
          setFailed(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchData();
    return () => {
      cancelled = true;
    };
  }, [vehicleId, dateRange]);

  if (loading) {
    return <PanelLoading />;
  }

  if (failed) {
    return <SectionFailed title="Consumption by temperature" />;
  }

  const tf = (c: number) => (usesFahrenheit(unitSystem) ? `${Math.round(cToF(c))}°F` : `${c}°C`);
  const rows = byTemp
    ? [
        { temp: `<${tf(5)}`, label: "Cold", consumption: byTemp.cold, color: "#60a5fa" },
        { temp: `${tf(5)}-${tf(15)}`, label: "Mild", consumption: byTemp.mild, color: "var(--iv-cyan)" },
        { temp: `${tf(15)}-${tf(25)}`, label: "Optimal", consumption: byTemp.optimal, color: "var(--iv-green)" },
        { temp: `>${tf(25)}`, label: "Hot", consumption: byTemp.hot, color: "var(--iv-red)" },
      ]
    : [];
  const data = rows
    .filter((t) => t.consumption !== null && t.consumption !== undefined)
    .map((t) => ({ ...t, consumption: kwhPer100ToDisplay(t.consumption as number) }));

  if (data.length === 0) {
    return <SectionCollapsed title="Consumption by temperature" needs="trips with an outside temperature reading in this period" />;
  }

  return (
    <Panel title="Consumption by Temperature" icon={Thermometer} iconClassName="text-iv-cyan">
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={chartMargin({ yLabel: true })}>
            <CartesianGrid {...chartGrid} />
            <XAxis dataKey="temp" {...chartAxis} />
            <YAxis {...chartValueAxis} label={axisLabel(consumptionLabel, "y")} />
            <Tooltip
              {...chartBarTooltip}
              formatter={(value: number) => [`${Number(value).toFixed(1)} ${consumptionLabel}`, "Consumption"]}
            />
            <Bar dataKey="consumption" radius={BAR_RADIUS} {...seriesMotion(reducedMotion)}>
              {data.map((entry) => (
                <Cell key={entry.label} fill={entry.color} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  );
}
