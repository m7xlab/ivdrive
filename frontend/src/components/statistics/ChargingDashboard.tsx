"use client";

import { BatteryCharging, Plug } from "lucide-react";
import type { TimelineRange } from "./StatisticsShell";
import { ChargingStatisticsDashboard } from "./ChargingStatisticsDashboard";
import { ChargingCurveSection } from "./ChargingCurveSection";
import { StatSection } from "./StatSection";

/** Charging: sessions, cost and energy first, then the period's charging curve as one section. */
export function ChargingDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  return (
    <div className="space-y-8">
      <StatSection id="sessions" title="Sessions, cost & energy" icon={Plug}>
        <ChargingStatisticsDashboard vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
      <StatSection id="curve" title="Charging curve" icon={BatteryCharging}>
        <ChargingCurveSection vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
    </div>
  );
}
