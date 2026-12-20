"use client";

import type { TimelineRange } from "./StatisticsShell";
import { DrivingStatisticsDashboard } from "./DrivingStatisticsDashboard";
import { MileageKMDashboard } from "./MileageKMDashboard";

/**
 * Driving: the period summary and the daily chart, then the odometer with its forecast, then the
 * history table. Daily distance is charted once (the daily chart); the odometer shows the
 * cumulative reading. Both sections fetch with the shell's period, as they did as separate pages.
 */
export function DrivingDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  return (
    <DrivingStatisticsDashboard
      vehicleId={vehicleId}
      dateRange={dateRange}
      odometer={<MileageKMDashboard vehicleId={vehicleId} dateRange={dateRange} />}
    />
  );
}
