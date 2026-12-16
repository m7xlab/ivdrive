"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { MapPin, Loader2, Zap, Car, Clock, Home, Briefcase, WifiOff, KeyRound, Hourglass, ListTree, Map as MapIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import "leaflet/dist/leaflet.css";
import { api } from "@/lib/api";
import { useTheme } from "next-themes";
import { formatSmartDuration } from "@/lib/format";
import { getCartoTileUrl } from "@/lib/map-utils";
import { buildTimeBudgetCards, type BudgetCardKey, type TimeBudget } from "@/lib/time-budget";
import type { TimelineRange } from "./StatisticsShell";
import { useMounted } from "@/lib/hooks/use-mounted";
import { groupByDayNewestFirst } from "@/lib/timelineDays";
import { resolveSessionAddresses, settledPlaceLabel, syncFailedSet } from "@/lib/sessionAddresses";
import { boundsKey, pointsBounds } from "@/lib/mapBounds";
import { Panel, PanelBadge, SectionHeading } from "@/components/ui/Panel";
import { StatCard, StatGrid } from "@/components/ui/StatCard";

export interface MovementDashboardProps {
  vehicleId: string;
  dateRange: TimelineRange;
}

interface VisitedLocation {
  latitude: number;
  longitude: number;
  timestamp: string;
  source: string;
}

interface Geofence {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radius_meters: number;
}

interface StayEvent {
  label: string;
  geofenceId: string | null;  // stable identifier for geofence-based grouping
  latitude: number;
  longitude: number;
  arrivalTime: Date;
  departureTime: Date;
  durationMs: number;
  isCharging: boolean;
  pointCount: number;
}

interface MoveEvent {
  startTime: Date;
  endTime: Date;
  durationMs: number;
}

type ActivityEvent =
  | { type: "stay"; data: StayEvent }
  | { type: "move"; data: MoveEvent };

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function matchGeofence(lat: number, lon: number, geofences: Geofence[]): Geofence | null {
  for (const gf of geofences) {
    if (haversineMeters(lat, lon, gf.latitude, gf.longitude) <= gf.radius_meters + 50) return gf;
  }
  return null;
}

function buildActivityTimeline(locations: VisitedLocation[], geofences: Geofence[]): ActivityEvent[] {
  if (locations.length === 0) return [];
  const sorted = locations.toSorted((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  const STAY_RADIUS_M = 80;
  const MIN_STAY_MS = 5 * 60 * 1000;
  const MAX_GAP_MS = 30 * 60 * 1000; // 30 min — break cluster on longer gaps
  const events: ActivityEvent[] = [];
  let i = 0;


  while (i < sorted.length) {
    const anchor = sorted[i];
    const anchorTime = new Date(anchor.timestamp);
    let j = i + 1;
    let latSum = anchor.latitude, lonSum = anchor.longitude, count = 1;
    let hasCharging = anchor.source === "charging";

    while (j < sorted.length) {
      const pt = sorted[j];
      const prevPt = sorted[j - 1];
      const dist = haversineMeters(pt.latitude, pt.longitude, latSum / count, lonSum / count);
      const gapMs = new Date(pt.timestamp).getTime() - new Date(prevPt.timestamp).getTime();
      // Break cluster if: moved too far away OR time gap is too large (was driving elsewhere)
      if (dist > STAY_RADIUS_M || gapMs > MAX_GAP_MS) break;
      latSum += pt.latitude; lonSum += pt.longitude; count++;
      if (pt.source === "charging") hasCharging = true;
      j++;
    }

    const clusterLat = latSum / count;
    const clusterLon = lonSum / count;
    const departureTime = new Date(sorted[j - 1]?.timestamp ?? anchor.timestamp);
    const durationMs = departureTime.getTime() - anchorTime.getTime();

    if (count >= 2 && durationMs >= MIN_STAY_MS) {
      const gf = matchGeofence(clusterLat, clusterLon, geofences);
      events.push({
        type: "stay",
        data: {
          label: gf ? gf.name : hasCharging ? "Charging Stop" : "Location",
          geofenceId: gf ? gf.id : null,  // stable ID; null for non-geofence stays
          latitude: clusterLat,
          longitude: clusterLon,
          arrivalTime: anchorTime,
          departureTime,
          durationMs,
          isCharging: hasCharging,
          pointCount: count,
        },
      });
    } else {
      const last = events[events.length - 1];
      if (last?.type === "move") {
        (last.data as MoveEvent).endTime = new Date(anchor.timestamp);
        (last.data as MoveEvent).durationMs = (last.data as MoveEvent).endTime.getTime() - (last.data as MoveEvent).startTime.getTime();
      } else {
        events.push({ type: "move", data: { startTime: anchorTime, endTime: anchorTime, durationMs: 0 } });
      }
    }
    i = j;
  }
  return events;
}

function formatDurationMs(ms: number): string {
  return formatSmartDuration(ms / 60000);
}

/** Safe time formatter — avoids SSR/client hydration mismatch from toLocaleTimeString. */
function formatTime(date: Date): string {
  const h = date.getHours();
  const m = date.getMinutes().toString().padStart(2, "0");
  const ampm = h >= 12 ? "PM" : "AM";
  const hour = h % 12 || 12;
  return `${hour}:${m} ${ampm}`;
}

/** Safe datetime formatter for map popups. */
function formatDateTime(date: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${formatTime(date)}`;
}

function StayIcon({ label, isCharging }: { label: string; isCharging: boolean }) {
  if (isCharging) return <Zap size={15} className="text-iv-green" />;
  const l = label.toLowerCase();
  if (l.includes("home")) return <Home size={15} className="text-iv-cyan" />;
  if (l.includes("work")) return <Briefcase size={15} className="text-iv-cyan" />;
  return <MapPin size={15} className="text-iv-muted" />;
}

/** Card styling per time-budget bucket. No "Parked" and no "No data" card: only observed activity. */
const BUDGET_STYLES: Record<BudgetCardKey, { barColor: string; textColor: string; Icon: LucideIcon }> = {
  driving:  { barColor: "bg-iv-cyan",    textColor: "text-iv-cyan",    Icon: Car },
  charging: { barColor: "bg-iv-green",   textColor: "text-iv-green",   Icon: Zap },
  ignition: { barColor: "bg-iv-warning", textColor: "text-iv-warning", Icon: KeyRound },
  offline:  { barColor: "bg-iv-border",  textColor: "text-iv-muted",   Icon: WifiOff },
};

/** Shared fixed height for Top Places + Activity Timeline cards (scroll inside body). */
const MOVEMENT_PANEL_CLASS =
  "glass rounded-2xl p-5 sm:p-6 flex flex-col min-h-0 h-[570px] max-h-[70vh] overflow-hidden";

/** Same title row as ui/Panel; these two cards need their own flex column so the body can scroll. */
function MovementPanelTitle({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
  return (
    <h3 className="iv-panel-title shrink-0 text-[15px] font-semibold text-iv-text flex items-center gap-2 leading-snug">
      <Icon size={16} className="shrink-0 text-iv-cyan" aria-hidden="true" />
      {children}
    </h3>
  );
}

export function MovementDashboard({ vehicleId, dateRange }: MovementDashboardProps) {
  const [locations, setLocations] = useState<VisitedLocation[]>([]);
  const [geofences, setGeofences] = useState<Geofence[]>([]);
  const [timeBudget, setTimeBudget] = useState<TimeBudget | null>(null);
  const [topPlacesApi, setTopPlacesApi] = useState<Array<{ place_name: string; latitude: number; longitude: number; total_seconds: number; stay_count: number; geofence_id: string | null }>>([]);
  const [loadingBudget, setLoadingBudget] = useState(true);
  const [, setLoadingPeriod] = useState(true);

  const fromISO = dateRange.from.toISOString();
  const toISO = dateRange.to.toISOString();

  // Period-based time budget — refetches when date range or vehicle changes
  useEffect(() => {
    setLoadingBudget(true);
    api.getTimeBudget(vehicleId, fromISO, toISO)
      .then(setTimeBudget)
      .finally(() => setLoadingBudget(false));
  }, [vehicleId, fromISO, toISO]);

  // Period-based location data + Top Places — refetches when date range changes
  const fetchPeriodData = useCallback(async () => {
    setLoadingPeriod(true);
    try {
      const [locs, gfs, places] = await Promise.all([
        api.getVisitedLocations(vehicleId, 5000, fromISO, toISO),
        api.getGeofences().catch(() => []),
        api.getTopPlaces(vehicleId, 20, fromISO, toISO).catch(() => []),
      ]);
      setLocations(locs ?? []);
      setGeofences(gfs ?? []);
      setTopPlacesApi(places ?? []);
    } catch {
      setLocations([]);
    } finally {
      setLoadingPeriod(false);
    }
  }, [vehicleId, fromISO, toISO]);

  useEffect(() => { fetchPeriodData(); }, [fetchPeriodData]);

  const timeline = buildActivityTimeline(locations, geofences);
  const stayEvents = timeline.filter((e) => e.type === "stay").map((e) => e.data as StayEvent);
  const timelineDays = groupByDayNewestFirst(timeline, (e) => (e.type === "stay" ? (e.data as StayEvent).arrivalTime : (e.data as MoveEvent).startTime));

  // Stops outside a geofence get the street address (same reverse-geocode client and cache as Trips),
  // instead of the bare word "Location".
  const [stopNames, setStopNames] = useState<Map<string, string>>(new Map());
  const [failedStops, setFailedStops] = useState<Set<string>>(new Set());
  const failedStopsRef = useRef(new Set<string>());
  const nextStopAttemptRef = useRef(new Map<string, number>());
  const unnamedStops = stayEvents.filter((st) => !st.geofenceId);
  const unnamedKey = unnamedStops.map((st) => api.coordKey(st.latitude, st.longitude)).join("|");
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const resolved = new Map(stopNames);
    const points = unnamedStops.map((st) => ({ place_name: null, place_manual: false, latitude: st.latitude, longitude: st.longitude }));
    const geo = { coordKey: api.coordKey, peek: api.peekReverseGeocode, lookup: api.reverseGeocode };
    const run = async () => {
      const { changed, retryMs } = await resolveSessionAddresses(points, resolved, failedStopsRef.current, geo, () => alive, nextStopAttemptRef.current);
      if (!alive) return;
      if (changed) setStopNames(new Map(resolved));
      setFailedStops((prev) => syncFailedSet(prev, failedStopsRef.current));
      if (retryMs > 0) timer = setTimeout(run, retryMs);
    };
    run();
    return () => { alive = false; if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the set of unnamed stops; stopNames is the cache this fills
  }, [unnamedKey]);
  // Geofence name; else the address; "Unknown place" once the lookup failed; a placeholder bar while it runs.
  const stopLabel = (st: StayEvent) => {
    if (st.geofenceId) return st.label;
    const key = api.coordKey(st.latitude, st.longitude);
    const label = settledPlaceLabel(stopNames.get(key), failedStops.has(key), st.isCharging ? "Charging stop" : "Unknown place");
    if (label) return label;
    return <span aria-label="Resolving place" className="inline-block align-middle h-3 w-28 rounded-full bg-iv-border/60 animate-pulse motion-reduce:animate-none" />;
  };

  // Top Places from /overview/top-places: stays built poll by poll (geofence-matched, period-clamped)
  const topPlaceStats = topPlacesApi.map((p) => ({
    label: p.place_name,
    lat: p.latitude,
    lon: p.longitude,
    ms: p.total_seconds * 1000,
    charging: false,
    stayCount: p.stay_count,
  }));

  // Shares are over the active time (the sum of the buckets); parked time is not budgeted.
  const budget = timeBudget ? buildTimeBudgetCards(timeBudget) : null;
  const allBuckets = budget ? budget.cards.map((c) => ({ ...c, ...BUDGET_STYLES[c.key] })) : [];
  const visibleBuckets = allBuckets.filter((b) => b.seconds > 60);
  const activeHours = budget ? budget.totalSeconds / 3600 : 0;

  return (
    <div className="space-y-6">

      {/* ── Period Time Budget ── */}
      <Panel title="Time Budget" icon={Hourglass} meta={<PanelBadge>Period</PanelBadge>}>
        {loadingBudget ? (
          <div className="flex items-center gap-2 text-iv-muted text-sm py-4" role="status">
            <Loader2 size={16} className="animate-spin motion-reduce:animate-none" /> Loading…
          </div>
        ) : (
          <div className="space-y-4">
            <StatGrid cols={4}>
              {allBuckets.map((b) => {
                const hours = b.seconds / 3600;
                return (
                  <StatCard
                    key={b.key}
                    label={b.label}
                    icon={<b.Icon size={14} className={`shrink-0 ${b.textColor}`} aria-hidden="true" />}
                    bgIcon={<b.Icon size={72} strokeWidth={1.25} className={b.textColor} />}
                    value={formatSmartDuration(b.seconds / 60)}
                    accent={b.textColor}
                    context={`${b.pct.toFixed(1)}% of active time`}
                  >
                    <p className="text-xs text-iv-muted/70 tabular-nums">{hours.toFixed(1)}h total</p>
                  </StatCard>
                );
              })}
            </StatGrid>

            {budget && (
              <div className="space-y-2">
                <div className="flex rounded-full overflow-hidden h-2 gap-px bg-iv-border/30"
                  title={`Active time: ${activeHours.toFixed(1)}h (driving, charging, ignition, offline)`}>
                  {visibleBuckets.map((b) => (
                    <div key={b.key} className={`${b.barColor} transition-all motion-reduce:transition-none`}
                      style={{ width: `${b.pct}%` }}
                      title={`${b.label}: ${formatSmartDuration(b.seconds / 60)} (${b.pct.toFixed(1)}%)`} />
                  ))}
                </div>
                <div className="flex gap-4 flex-wrap items-center tabular-nums">
                  {visibleBuckets.map((b) => (
                    <span key={b.key} className="flex items-center gap-1.5 text-xs text-iv-muted">
                      <span className={`inline-block w-2 h-2 rounded-full ${b.barColor}`} />
                      {b.label} · {formatSmartDuration(b.seconds / 60)}
                    </span>
                  ))}
                  <span className="ml-auto text-xs text-iv-muted" data-testid="active-time-line">
                    {activeHours.toFixed(1)} h active in the period
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </Panel>

      {/* Period heading for lower sections */}
      <SectionHeading icon={Clock}>Selected period</SectionHeading>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">

        {/* Top Places — fixed 570px card height; list scrolls */}
        <div className={MOVEMENT_PANEL_CLASS}>
          <MovementPanelTitle icon={MapPin}>Top Places</MovementPanelTitle>
          {topPlaceStats.length === 0 ? (
            <div className="flex-1 min-h-0 flex items-center justify-center mt-3">
              <p className="text-sm text-iv-muted text-center px-2">No distinct places detected</p>
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar space-y-2 mt-4 pr-1">
              {topPlaceStats.map((place) => (
                <div key={place.label} className="flex items-center gap-3 p-3 rounded-xl bg-iv-surface/60 border border-iv-border/50">
                  <div className={`p-2 rounded-full shrink-0 ${place.charging ? "bg-iv-green/10" : "bg-iv-cyan/10"}`}>
                    {place.charging ? <Zap size={14} className="text-iv-green" /> : <MapPin size={14} className="text-iv-cyan" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-iv-text truncate">{place.label}</p>
                    <p className="text-xs text-iv-muted tabular-nums">{place.lat.toFixed(5)}, {place.lon.toFixed(5)}</p>
                  </div>
                  <div className="flex flex-col items-end gap-0.5 shrink-0">
                    <span className="iv-stat-value text-sm font-semibold text-iv-text">{formatDurationMs(place.ms)}</span>
                    <span className="text-xs text-iv-muted tabular-nums">{place.stayCount ?? 0} stays</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Activity Timeline — same fixed height as Top Places */}
        <div className={MOVEMENT_PANEL_CLASS}>
          <MovementPanelTitle icon={ListTree}>Activity Timeline</MovementPanelTitle>
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar space-y-0.5 mt-4 pr-1">
            {timeline.length === 0 ? (
              <div className="flex items-center justify-center min-h-[120px]">
                <p className="text-sm text-iv-muted text-center px-2">No activity detected</p>
              </div>
            ) : timelineDays.map((day) => (
              <div key={day.key}>
                <p className="sticky top-0 z-10 bg-iv-charcoal/95 backdrop-blur-sm px-2.5 pt-3 pb-1.5 iv-stat-label text-iv-muted">{day.label}</p>
                {day.items.map((event) => {
                  if (event.type === "stay") {
                    const s = event.data as StayEvent;
                    return (
                      <div key={`stay-${s.arrivalTime.getTime()}`} className="flex items-start gap-3 p-2.5 rounded-lg hover:bg-iv-surface/60 transition-colors motion-reduce:transition-none">
                        <div className={`mt-0.5 p-1.5 rounded-full shrink-0 ${s.isCharging ? "bg-iv-green/10" : "bg-iv-surface"}`}>
                          <StayIcon label={s.label} isCharging={s.isCharging} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-iv-text truncate">{stopLabel(s)}</p>
                          <p className="text-xs text-iv-muted tabular-nums">
                            {formatTime(s.arrivalTime)} → {formatTime(s.departureTime)}
                          </p>
                        </div>
                        <span className="iv-stat-value text-xs font-semibold text-iv-text shrink-0">{formatDurationMs(s.durationMs)}</span>
                      </div>
                    );
                  }
                  return (
                    <div key={`move-${(event.data as MoveEvent).startTime.getTime()}`} className="flex items-center gap-3 px-2.5 py-1.5 text-iv-muted">
                      <div className="p-1.5 rounded-full bg-iv-surface/40 shrink-0"><Car size={13} className="text-iv-cyan" /></div>
                      <p className="text-xs flex-1 text-iv-cyan">Driving</p>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Map */}
      <MovementMap locations={locations} stayEvents={stayEvents} />
    </div>
  );
}

type MapParts = Pick<typeof import("react-leaflet"), "MapContainer" | "TileLayer" | "CircleMarker" | "Popup" | "ZoomControl">;

function MovementMap({ locations, stayEvents }: { locations: VisitedLocation[]; stayEvents: StayEvent[] }) {
  const [MapComponents, setMapComponents] = useState<MapParts | null>(null);
  const mounted = useMounted();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  useEffect(() => {
    if (!mounted) return;
    import("react-leaflet").then((L) => {
      setMapComponents({ MapContainer: L.MapContainer, TileLayer: L.TileLayer, CircleMarker: L.CircleMarker, Popup: L.Popup, ZoomControl: L.ZoomControl });
    });
  }, [mounted]);

  if (!MapComponents || locations.length === 0) {
    return (
      <div className="glass rounded-2xl h-64 flex items-center justify-center text-iv-muted text-sm">
        {!MapComponents ? "Loading map…" : "No location data"}
      </div>
    );
  }

  const { MapContainer, TileLayer, CircleMarker, Popup, ZoomControl } = MapComponents;
  // Fit every point instead of centring on their mean: a week with one long trip put the mean in an
  // empty field between two towns and nothing was on screen at zoom 11.
  const bounds = pointsBounds(locations)!;   // locations is non-empty here
  const maxMs = Math.max(...stayEvents.map((s) => s.durationMs), 1);

  // Tile URLs matching app theme. CARTO Basemaps API key wiring lives in
  // getCartoTileUrl() (frontend/src/lib/map-utils.ts).
  const tileUrl = getCartoTileUrl(isDark);

  return (
    <div className="glass rounded-2xl overflow-hidden">
      <div className="px-5 py-3 border-b border-iv-border/60 text-xs text-iv-muted flex flex-wrap items-center gap-4">
        <span className="iv-panel-title text-[15px] font-semibold text-iv-text flex items-center gap-2 mr-auto">
          <MapIcon size={16} className="text-iv-cyan" aria-hidden="true" /> Map
        </span>
        <span className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-full bg-blue-400/70" /> Position trail</span>
        <span className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-full bg-[#00D4FF]" /> Stay</span>
        <span className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-full bg-[#4BA82E]" /> Charging stay</span>
      </div>
      <div className="h-[420px]">
        {/* MapContainer props are read once at mount: the key remounts it when the period's points change. */}
        <MapContainer key={boundsKey(bounds)} bounds={bounds} boundsOptions={{ padding: [32, 32], maxZoom: 15 }} scrollWheelZoom zoomControl={false}
          style={{ width: "100%", height: "100%" }}>
          <TileLayer url={tileUrl} attribution='&copy; <a href="https://carto.com/attributions">CARTO</a>' />
          <ZoomControl position="bottomleft" />

          {/* Position trail */}
          {locations.map((loc) => (
            <CircleMarker key={`p-${loc.timestamp}`}
              center={[loc.latitude, loc.longitude]}
              radius={2.5}
              pathOptions={{ color: "#60a5fa", fillColor: "#60a5fa", fillOpacity: 0.45, weight: 0 }} />
          ))}

          {/* Stay clusters — radius proportional to time */}
          {stayEvents.map((s) => {
            const radius = 12 + (s.durationMs / maxMs) * 28;
            const color = s.isCharging ? "#4BA82E" : "#00D4FF";
            return (
              <CircleMarker key={`s-${s.arrivalTime.getTime()}-${s.latitude.toFixed(4)}`}
                center={[s.latitude, s.longitude]}
                radius={radius}
                pathOptions={{ color, fillColor: color, fillOpacity: 0.2, weight: 2 }}>
                <Popup>
                  <div style={{ fontSize: 12, lineHeight: 1.5 }}>
                    <strong>{s.label}</strong><br />
                    {formatDurationMs(s.durationMs)}<br />
                    <span style={{ color: "#888" }}>{formatDateTime(s.arrivalTime)}</span>
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}
        </MapContainer>
      </div>
    </div>
  );
}
