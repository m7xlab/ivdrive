import { apiFetch } from "./core";
import type { TimeBudget } from "@/lib/time-budget";
import type { UserProvider } from "@/lib/providerNames";

/** A gap between two recorded trips a single trip could fill (#298). Endpoints come from the
 *  neighbours; distance_km is the odometer delta when known, else null for the user to supply. */
export interface TripGap {
  prev_trip_id: number;
  next_trip_id: number;
  start_date: string;
  end_date: string;
  start_lat: number | null;
  start_lon: number | null;
  end_lat: number | null;
  end_lon: number | null;
  distance_km: number | null;
  distance_from_odometer: boolean;
}

export const statisticsApi = {
  async getBatteryHistory(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/battery?${params.toString()}`, {}, signal);return res.json();
  },

  async getRangeHistory(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/range?${params.toString()}`, {}, signal);return res.json();
  },

  async getLevelsStep(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal): Promise<Array<{ timestamp: string; level: number }>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/levels-step?${params.toString()}`, {}, signal);return res.json();
  },

  async getRangesStep(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal): Promise<Array<{ timestamp: string; range_km: number }>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/ranges-step?${params.toString()}`, {}, signal);return res.json();
  },

  async getBatteryTemperature(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal): Promise<Array<{ time: string; battery_temperature: number }>> {
    let url = `/api/v1/vehicles/${id}/overview/battery-temperature?limit=${limit}`;
    if (fromDate) url += `&from_date=${encodeURIComponent(fromDate)}`;
    if (toDate) url += `&to_date=${encodeURIComponent(toDate)}`;
    const res = await apiFetch(url, {}, signal);return res.json();
  },

  async getChargingPower(id: string, limit = 10000, fromDate?: string, toDate?: string): Promise<Array<{ time: string; power: number }>> {
    let url = `/api/v1/vehicles/${id}/overview/charging-power?limit=${limit}`;
    if (fromDate) url += `&from_date=${encodeURIComponent(fromDate)}`;
    if (toDate) url += `&to_date=${encodeURIComponent(toDate)}`;
    const res = await apiFetch(url);return res.json();
  },

  async getElectricConsumption(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal): Promise<Array<{ time: string; consumption: number }>> {
    let url = `/api/v1/vehicles/${id}/overview/electric-consumption?limit=${limit}`;
    if (fromDate) url += `&from_date=${encodeURIComponent(fromDate)}`;
    if (toDate) url += `&to_date=${encodeURIComponent(toDate)}`;
    const res = await apiFetch(url, {}, signal);return res.json();
  },

  async getOutsideTemperature(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal): Promise<Array<{ time: string; outside_temp_celsius: number }>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/outside-temperature?${params.toString()}`, {}, signal);return res.json();
  },

  async getChargingHistory(id: string, limit = 10000, fromDate?: string, toDate?: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/charging?${params.toString()}`, {}, signal);return res.json();
  },

  async getChargingSessions(id: string, limit = 10000, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/charging/sessions?${params.toString()}`);return res.json();
  },

  async getTrips(id: string, limit = 10000, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/trips?${params.toString()}`);return res.json();
  },

  async editTrip(
    vehicleId: string,
    tripId: number,
    body: {
      start_date?: string;
      end_date?: string;
      distance_km?: number;
      kwh_consumed?: number;
      start_lat?: number;
      start_lon?: number;
      end_lat?: number;
      end_lon?: number;
    },
  ) {
    const res = await apiFetch(`/api/v1/vehicles/${vehicleId}/trips/${tripId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    return res.json();
  },

  async deleteTrip(vehicleId: string, tripId: number) {
    await apiFetch(`/api/v1/vehicles/${vehicleId}/trips/${tripId}`, { method: "DELETE" });
  },

  // Create a user-entered trip to fill a gap between two recorded trips (#298). The backend stores
  // it with no position samples, so it stays a dashed/direct line and never becomes a route.
  async createTrip(
    vehicleId: string,
    body: {
      start_date: string;
      end_date: string;
      distance_km: number;
      kwh_consumed?: number;
      start_lat?: number;
      start_lon?: number;
      end_lat?: number;
      end_lon?: number;
    },
  ) {
    const res = await apiFetch(`/api/v1/vehicles/${vehicleId}/trips`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return res.json();
  },

  // Gaps between consecutive recorded trips a single trip could fill (#298).
  async getTripGaps(vehicleId: string, fromDate?: string, toDate?: string): Promise<TripGap[]> {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const q = params.toString();
    const res = await apiFetch(`/api/v1/vehicles/${vehicleId}/trips/gaps${q ? `?${q}` : ""}`);
    return res.json();
  },

  async getTripsAnalytics(id: string, limit = 1000, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/trips-analytics?${params.toString()}`);return res.json();
  },

  async getPositions(id: string, limit = 10000, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/positions?${params.toString()}`);return res.json();
  },

  async getAirConditioning(id: string, limit = 50) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/air-conditioning?limit=${limit}`);return res.json();
  },

  async getMaintenance(id: string, limit = 50, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/maintenance?${params.toString()}`);return res.json();
  },

  async getOdometer(id: string, limit = 10000, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/odometer?${params.toString()}`);return res.json();
  },

  async getConnectionStates(id: string, limit = 50) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/connection-states?limit=${limit}`);return res.json();
  },

  async getStatistics(id: string, period = "day", limit = 30, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams({ period, limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/statistics?${params.toString()}`);return res.json();
  },

  async getOverviewStateBands(id: string, opts?: { fromDate?: string; toDate?: string; limit?: number; signal?: AbortSignal }) {
    const params = new URLSearchParams();
    if (opts?.fromDate) params.set("from_date", opts.fromDate);
    if (opts?.toDate) params.set("to_date", opts.toDate);
    if (opts?.limit != null) params.set("limit", String(opts.limit));
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/state-bands?${params.toString()}`, {}, opts?.signal);return res.json();
  },

  async getOverviewRangeAt100(id: string, opts?: { fromDate?: string; toDate?: string; limit?: number; signal?: AbortSignal }): Promise<Array<{ time: string; range_estimated_full: number }>> {
    const params = new URLSearchParams();
    if (opts?.fromDate) params.set("from_date", opts.fromDate);
    if (opts?.toDate) params.set("to_date", opts.toDate);
    if (opts?.limit != null) params.set("limit", String(opts.limit));
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/range-at-100?${params.toString()}`, {}, opts?.signal);return res.json();
  },

  async getOverviewWltp(id: string, signal?: AbortSignal): Promise<{ wltp_range_km: number | null }> {
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/wltp`, {}, signal);
    return res.json();
  },

  async getOverviewEfficiency(id: string, opts?: { fromDate?: string; toDate?: string; limit?: number; signal?: AbortSignal }): Promise<Array<{ time: string; efficiency_pct: number }>> {
    const params = new URLSearchParams();
    if (opts?.fromDate) params.set("from_date", opts.fromDate);
    if (opts?.toDate) params.set("to_date", opts.toDate);
    if (opts?.limit != null) params.set("limit", String(opts.limit));
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/efficiency?${params.toString()}`, {}, opts?.signal);return res.json();
  },

  async getAnalyticsPulse(id: string) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/pulse`);
    return res.json();
  },

  async getAnalyticsEfficiency(id: string) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/efficiency`);
    return res.json();
  },

  async getAnalyticsChargingSessions(id: string, limit: number = 10) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/charging-sessions?limit=${limit}`);
    return res.json();
  },

  async getChargingPlanUsage(id: string) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/charging-plan-usage`);
    return res.json();
  },

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async createChargingSession(id: string, body: any) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/charging-sessions`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return res.json();
  },

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async updateChargingSession(id: string, sessionId: string | number, data: any) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/charging-sessions/${sessionId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return res.json();
  },

  async deleteChargingSession(id: string, sessionId: string | number) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/charging-sessions/${sessionId}`, {
      method: "DELETE",
    });
    return res.json();
  },

  /** The user's charging providers (all their vehicles), most used first, with counts. */
  async getChargingProviders(id: string): Promise<UserProvider[]> {
    const res = await apiFetch(`/api/v1/vehicles/${id}/charging/providers`);
    return res.json();
  },

  /** Rename every charge of provider `source` (all its spellings) to `target`, for this user only. */
  async mergeChargingProviders(id: string, source: string, target: string): Promise<{ name: string; sessions_updated: number }> {
    const res = await apiFetch(`/api/v1/vehicles/${id}/charging/providers`, {
      method: "PATCH",
      body: JSON.stringify({ source, target }),
    });
    return res.json();
  },

  /** Pin the charging place of a session by hand (null = Unknown). Matching never overwrites it. */
  async setChargingSessionPlace(id: string, sessionId: string | number, geofenceId: string | null) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/charging/sessions/${sessionId}/place`, {
      method: "PUT",
      body: JSON.stringify({ geofence_id: geofenceId }),
    });
    return res.json();
  },

  /** Drop the manual place choice and let matching pick the place again. */
  async resetChargingSessionPlace(id: string, sessionId: string | number) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/charging/sessions/${sessionId}/place`, {
      method: "DELETE",
    });
    return res.json();
  },

  async getTimeBudget(id: string, fromDate?: string, toDate?: string): Promise<TimeBudget> {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    const url = qs ? `/api/v1/vehicles/${id}/analytics/movement-stats?${qs}` : `/api/v1/vehicles/${id}/analytics/movement-stats`;
    const res = await apiFetch(url);return res.json();
  },

  async getMovementStats(id: string, fromDate: string, toDate: string): Promise<TimeBudget> {
    const params = new URLSearchParams({ from_date: fromDate, to_date: toDate });
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/movement-stats?${params.toString()}`);return res.json();
  },

  async getVisitedLocations(id: string, limit = 2000, fromDate?: string, toDate?: string): Promise<Array<{ latitude: number; longitude: number; timestamp: string; source: string }>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/visited?${params.toString()}`);
    return res.json();
  },

  async getTopPlaces(id: string, limit = 5, fromDate?: string, toDate?: string): Promise<Array<{ geofence_id: string | null; place_name: string; latitude: number; longitude: number; total_seconds: number; stay_count: number }>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/overview/top-places?${params.toString()}`);
    return res.json();
  },

  /** Period KPI panel. Without a range the backend uses the last 30 days ending now. */
  async getAdvancedAnalyticsOverview(id: string, opts?: { fromDate?: string; toDate?: string }) {
    const params = new URLSearchParams();
    if (opts?.fromDate) params.set("from_date", opts.fromDate);
    if (opts?.toDate) params.set("to_date", opts.toDate);
    const qs = params.toString();
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/advanced-overview${qs ? `?${qs}` : ""}`);
    return res.json();
  },

  async getHVACCost(id: string) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/hvac-cost`);
    return res.json();
  },

  async getHVACIsolation(id: string, opts?: { fromDate?: string; toDate?: string; limit?: number }) {
    const params = new URLSearchParams();
    if (opts?.fromDate) params.set("from_date", opts.fromDate);
    if (opts?.toDate) params.set("to_date", opts.toDate);
    if (opts?.limit != null) params.set("limit", String(opts.limit));
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/hvac-isolation?${params.toString()}`);
    return res.json();
  },

  async getClimatePenalty(id: string, opts?: { fromDate?: string; toDate?: string }) {
    const params = new URLSearchParams();
    if (opts?.fromDate) params.set("from_date", opts.fromDate);
    if (opts?.toDate) params.set("to_date", opts.toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/climate-penalty?${params.toString()}`);
    return res.json();
  },

  async getChargingCurveIntegralsV2(id: string, opts?: { sessionId?: string | number; fromDate?: string; toDate?: string }) {
    const params = new URLSearchParams();
    if (opts?.sessionId != null) params.set("session_id", String(opts.sessionId));
    if (opts?.fromDate) params.set("from_date", opts.fromDate);
    if (opts?.toDate) params.set("to_date", opts.toDate);
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/charging-curve-integrals-v2?${params.toString()}`);
    return res.json();
  },

  async getElevationPenalty(id: string, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    const url = `/api/v1/vehicles/${id}/analytics/elevation-penalty${qs ? `?${qs}` : ""}`;
    const res = await apiFetch(url);
    return res.json();
  },

  async getTripElevationStats(vehicleId: string, tripId: number) {
    const res = await apiFetch(`/api/v1/vehicles/${vehicleId}/trips/${tripId}/elevation-stats`);
    return res.json();
  },

  async getSpeedTempMatrix(id: string, queryString = "") {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/speed-temp-matrix${queryString}`);
    return res.json();
  },

  async getVampireDrain(id: string, signal?: AbortSignal) {
    const res = await apiFetch(`/api/v1/vehicles/${id}/analytics/vampire-drain`, {}, signal);
    return res.json();
  },

  async getIceTco(id: string, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    const url = `/api/v1/vehicles/${id}/analytics/ice-tco${qs ? `?${qs}` : ""}`;
    const res = await apiFetch(url);
    return res.json();
  },

  async getChargingEconomics(id: string, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    const url = `/api/v1/vehicles/${id}/analytics/charging-economics${qs ? `?${qs}` : ""}`;
    const res = await apiFetch(url);
    return res.json();
  },

  async suggestChargingSessionCost(
    id: string,
    sessionId: string | number,
    planId?: string | null,
    energyKwh?: number | null
  ) {
    const params = new URLSearchParams();
    if (planId) params.set("plan_id", planId);
    if (energyKwh != null && Number.isFinite(energyKwh)) params.set("energy_kwh", String(energyKwh));
    const qs = params.toString();
    const url = `/api/v1/vehicles/${id}/analytics/charging-sessions/${sessionId}/suggest-cost${qs ? `?${qs}` : ""}`;
    const res = await apiFetch(url);
    return res.json();
  },

  async getRouteEfficiency(id: string, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    const url = `/api/v1/vehicles/${id}/analytics/route-efficiency${qs ? `?${qs}` : ""}`;
    const res = await apiFetch(url);
    return res.json();
  },

  async getPredictiveSoc(id: string, fromDate?: string, toDate?: string) {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    const url = `/api/v1/vehicles/${id}/analytics/predictive-soc${qs ? `?${qs}` : ""}`;
    const res = await apiFetch(url);
    return res.json();
  },

  async getBatterySoH(vehicleId: string, fromDate?: string, toDate?: string): Promise<{
    skoda_soh_pct: number | null;
    derived_soh_pct: number | null;
    factory_capacity_kwh: number | null;
    derived_capacity_kwh: number | null;
    total_soh_estimates: number;
    curve: Array<{ date: string; capacity_kwh: number; soh_pct: number }>;
  }> {
    const params = new URLSearchParams();
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    const qs = params.toString();
    const res = await apiFetch(`/api/v1/vehicles/${vehicleId}/analytics/battery-health${qs ? `?${qs}` : ""}`);
    return res.json();
  },

  async getBatteryHealthAnalytics(vehicleId: string): Promise<{
    user_vehicle_id: string;
    soh_pct: number | null;
    confidence: string;
    estimated_kwh: number | null;
    computed_at: string;
    cached: boolean;
    methods: Array<{
      method: string;
      soh_pct: number | null;
      estimated_kwh: number | null;
      sample_count: number;
      confidence: string;
      inputs: Record<string, unknown>;
      extra: Record<string, unknown>;
      reason?: string | null;
    }>;
    anomalies: string[];
  }> {
    const res = await apiFetch(`/api/v1/vehicles/${vehicleId}/battery-health-analytics`);
    return res.json();
  },
  /** Run all SoH methods now and store the result (the GET reuses a result for 24 h). */
  async recomputeBatteryHealthAnalytics(vehicleId: string) {
    const res = await apiFetch(`/api/v1/vehicles/${vehicleId}/battery-health-analytics/recompute`, { method: "POST" });
    return res.json();
  },
};
