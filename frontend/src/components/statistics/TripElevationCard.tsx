"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { Loader2, TrendingUp, TrendingDown, Mountain } from "lucide-react";

interface ElevationStats {
  elevation_gain_m: number;
  elevation_loss_m: number;
  net_elevation_m: number;
  message?: string;
}

interface TripElevationCardProps {
  vehicleId: string;
  tripId: number;
  distanceKm: number;
}

export function TripElevationCard({ vehicleId, tripId }: TripElevationCardProps) {
  const [stats, setStats] = useState<ElevationStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!tripId) return;
    const fetchStats = async () => {
      try {
        setLoading(true);
        const res = await api.getTripElevationStats(vehicleId, tripId);
        setStats(res);
      } catch (err) {
        console.error("Failed to fetch elevation stats", err);
      } finally {
        setLoading(false);
      }
    };
    fetchStats();
  }, [vehicleId, tripId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-4">
        <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none text-iv-muted" aria-label="Loading elevation" />
      </div>
    );
  }

  if (!stats) {
    return null;
  }

  if (stats.message) {
    return null;
  }

  return (
    <div className="mt-4 bg-iv-surface/40 rounded-xl p-4 border border-iv-border/40 space-y-3">
      <div className="flex items-center gap-2">
        <Mountain size={14} className="text-iv-cyan" aria-hidden="true" />
        <h4 className="iv-stat-label text-iv-muted">Elevation Stats</h4>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp size={12} className="text-iv-red" aria-hidden="true" />
          <span className="text-xs text-iv-muted">Uphill</span>
          <span className="iv-stat-value text-sm font-semibold text-iv-text ml-auto">
            {stats.elevation_gain_m.toFixed(0)}m
          </span>
        </div>
        <div className="flex items-center gap-2">
          <TrendingDown size={12} className="text-iv-green" aria-hidden="true" />
          <span className="text-xs text-iv-muted">Downhill</span>
          <span className="iv-stat-value text-sm font-semibold text-iv-text ml-auto">
            {stats.elevation_loss_m.toFixed(0)}m
          </span>
        </div>
      </div>

      <div className="pt-2 border-t border-iv-border/40 flex items-center justify-between">
        <span className="text-xs text-iv-muted">Net elevation change</span>
        <span className={`iv-stat-value text-sm font-semibold ${stats.net_elevation_m > 0 ? "text-iv-red" : "text-iv-green"}`}>
          {stats.net_elevation_m > 0 ? "+" : ""}{stats.net_elevation_m.toFixed(1)} m
        </span>
      </div>
    </div>
  );
}