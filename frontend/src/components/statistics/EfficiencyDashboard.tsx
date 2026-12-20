"use client";

import { Gauge, Mountain, Route } from "lucide-react";
import type { TimelineRange } from "./StatisticsShell";
import { SpeedTempMatrixDashboard } from "./SpeedTempMatrixDashboard";
import { RouteEfficiencyDashboard } from "./RouteEfficiencyDashboard";
import { ElevationPenaltyDashboard } from "./ElevationPenaltyDashboard";
import { StatSection } from "./StatSection";

/** Efficiency: consumption by speed and temperature, by route, and by elevation. */
export function EfficiencyDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  return (
    <div className="space-y-8">
      <StatSection id="speed-temp" title="Speed × temperature" icon={Gauge}>
        <SpeedTempMatrixDashboard vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
      <StatSection id="routes" title="Route efficiency" icon={Route}>
        <RouteEfficiencyDashboard vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
      <StatSection id="elevation" title="Elevation" icon={Mountain}>
        <ElevationPenaltyDashboard vehicleId={vehicleId} dateRange={dateRange} />
      </StatSection>
    </div>
  );
}
