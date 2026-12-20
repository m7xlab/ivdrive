"use client";

import { Thermometer, ThermometerSnowflake, Flame } from "lucide-react";
import type { TimelineRange } from "./StatisticsShell";
import { ClimatePenaltyDashboard } from "./ClimatePenaltyDashboard";
import { HVACIsolationDashboard } from "./HVACIsolationDashboard";
import { ConsumptionByTemperatureSection } from "./ConsumptionByTemperatureSection";
import { StatSection } from "./StatSection";

/** Climate: the climate penalty, the HVAC cost by speed profile, and consumption by temperature. */
export function ClimateDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  return (
    <div className="space-y-8">
      <StatSection id="climate-penalty" title="Climate penalty" icon={Flame}>
        <ClimatePenaltyDashboard vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
      <StatSection id="hvac-isolation" title="HVAC isolation" icon={ThermometerSnowflake}>
        <HVACIsolationDashboard vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
      <StatSection id="consumption-by-temperature" title="Consumption by temperature" icon={Thermometer}>
        <ConsumptionByTemperatureSection vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
    </div>
  );
}
