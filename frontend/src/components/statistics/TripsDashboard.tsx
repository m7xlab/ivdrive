

"use client";



import { useEffect, useState, useMemo, useRef } from "react";
import { useMotionPreference } from "@/lib/hooks/use-reduced-motion";
import { resolveSessionAddresses, settledPlaceLabel, syncFailedSet } from "@/lib/sessionAddresses";

import { format, parseISO, getYear, getMonth } from "date-fns";

import { Car, Calendar, ChevronRight, Route, Clock, Gauge, ListOrdered, Hash, RotateCcw, Plus } from "lucide-react";
import { Panel, PanelEmpty, PanelLoading } from "@/components/ui/Panel";
import { StatCard, StatGrid } from "@/components/ui/StatCard";

import { api } from "@/lib/api";

import { MapContainer, TileLayer, useMap } from 'react-leaflet';
import { geometryLineKey, geometryPoints, positionsWindow, tripGeometries, type LatLng, type PositionPoint, type TripGeometry } from "@/lib/tripRoutes";
import { useTheme } from "next-themes";
import { TripElevationCard } from "./TripElevationCard";
import { ActiveTripLayer, BackgroundRouteLayer, DIRECT_DASH, PlacesLayer, TripLayer } from "./TripMapLayers";
import { aggregatePlaces, tripMapMode, type TripPlace } from "@/lib/tripPlaces";
import { TripCreateDialog, TripDeleteDialog, TripEditDialog, TripQualityBadge, type EditableTrip } from "./TripEditDialogs";
import type { TripGap } from "@/lib/api/statistics";
import { getCartoTileUrl } from "@/lib/map-utils";

import "leaflet/dist/leaflet.css";


import { useLocale } from "@/lib/locale";



// --- Types ---

export interface TripsDashboardProps {

  vehicleId: string;

  dateRange?: { from: Date; to: Date }; // Statistics page usage

  summarySubtitle?: string;

}



interface TripAnalyticsItem {

  trip_id: number;

  data_quality?: string | null;

  manually_edited?: boolean;


  start_time: string;

  end_time: string;

  start_latitude: number;

  start_longitude: number;

  destination_latitude: number;

  destination_longitude: number;

  distance_km: number;

  duration_minutes: number;

  average_speed_kmh: number;

  kwh_used: number | null;

  efficiency_kwh_100km: number | null;

}



const MONTHS = [

  "January", "February", "March", "April", "May", "June",

  "July", "August", "September", "October", "November", "December"

];



// --- Helper Components ---

/** Positions per map request; the newest are kept when a long period has more. */
const POSITIONS_LIMIT = 20000;
const EMPTY_POSITIONS: PositionPoint[] = [];

/** Fits every trip; off while a trip is selected, so positions arriving later do not undo its fit. */
function MapAutoBounds({ points, enabled }: { points: LatLng[]; enabled: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (enabled && points.length > 0) map.fitBounds(points, { padding: [30, 30], animate: false });
  }, [points, enabled, map]);
  return null;
}

/**
 * The places, merged for the map's current zoom so they split as it zooms in. It owns the zoom, so a
 * zoom re-renders only this layer, not the dashboard and its list.
 */
function ZoomedPlacesLayer({ geometries, dimmed, onSelect }: {
  geometries: Map<number, TripGeometry>;
  dimmed: boolean;
  onSelect: (place: TripPlace) => void;
}) {
  const map = useMap();
  const [zoom, setZoom] = useState(() => map.getZoom());
  useEffect(() => {
    const update = () => setZoom(map.getZoom());
    update();
    map.on("zoomend", update);
    return () => {
      map.off("zoomend", update);
    };
  }, [map]);
  const places = useMemo(() => aggregatePlaces(geometries, zoom), [geometries, zoom]);
  return <PlacesLayer places={places} dimmed={dimmed} onSelect={onSelect} />;
}

function MapController({ activeTripId, geometries }: { activeTripId: number | null; geometries: Map<number, TripGeometry> }) {
  const map = useMap();
  useEffect(() => {
    if (activeTripId == null) return;
    const pts = geometryPoints(geometries.get(activeTripId));
    if (pts.length === 1) map.flyTo(pts[0], 13, { animate: false });
    else if (pts.length > 1) map.fitBounds(pts, { padding: [40, 40], maxZoom: 15, animate: false });
  }, [activeTripId, geometries, map]);
  return null;
}



function formatDuration(minutes: number): string {

  if (minutes <= 0) return "—";

  const h = Math.floor(minutes / 60);

  const m = Math.round(minutes % 60);

  if (h > 0) return `${h}h ${m}m`;

  return `${m}m`;

}






// --- Main Component ---


/** Energy taken from an estimated boundary (anchored start or a rebuilt row) is shown as "~" (#247). */
function isEstimatedEnergy(t: { data_quality?: string | null }): boolean {
  return t.data_quality === "estimated_start" || t.data_quality === "estimated_end" || t.data_quality === "reconstructed";
}

export function TripsDashboard({ vehicleId, dateRange, summarySubtitle }: TripsDashboardProps) {

  const [allTrips, setAllTrips] = useState<TripAnalyticsItem[]>([]);

  const [loading, setLoading] = useState(true);

  const [reloadKey, setReloadKey] = useState(0);

  const [editing, setEditing] = useState<EditableTrip | null>(null);

  const [deleting, setDeleting] = useState<EditableTrip | null>(null);

  // Gaps between recorded trips a single trip could fill, and the one being filled (#298).
  const [gaps, setGaps] = useState<TripGap[]>([]);

  const [filling, setFilling] = useState<TripGap | null>(null);

  const [activeTripId, setActiveTripId] = useState<number | null>(null);

  /**
   * Bumped by the replay control. With the trip id and its line it keys the selected layer: any
   * change (replay, another trip, a late positions response that redraws the line) remounts it,
   * so playback starts over on the line actually shown.
   */
  const [replayCount, setReplayCount] = useState(0);
  const motion = useMotionPreference();

  const [expandedTripId, setExpandedTripId] = useState<number | null>(null);

  const [locations, setLocations] = useState<Map<string, string>>(new Map());

  

  // Year/Month selection

  const [selectedYear, setSelectedYear] = useState<number | null>(null);

  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);

  const [visibleCount, setVisibleCount] = useState(10);
  const { resolvedTheme } = useTheme();
  const { formatDistance, formatConsumption, consumptionLabel, kwhPer100ToDisplay } = useLocale();
  const isDark = resolvedTheme === "dark";

  // CARTO Basemaps tile URL + API key wiring lives in getCartoTileUrl()
  // (frontend/src/lib/map-utils.ts).
  const tripsTileUrl = getCartoTileUrl(isDark);



  // Geocoding helper

  const [failedPlaces, setFailedPlaces] = useState<Set<string>>(new Set());
  const failedPlacesRef = useRef(new Set<string>());
  const nextPlaceAttemptRef = useRef(new Map<string, number>());



  // Latest locations for async work that must not re-run when they change. Updated after commit; the
  // reader below runs in a later effect, so it always sees the current value.
  const locationsRef = useRef(locations);
  useEffect(() => {
    locationsRef.current = locations;
  }, [locations]);

  /** Resolved name, null while the lookup is pending, "Unknown place" without a position. */
  const getLocationName = (lat: number | null | undefined, lon: number | null | undefined): string | null => {
    if (lat == null || lon == null) return "Unknown place";
    const key = api.coordKey(lat, lon);
    return settledPlaceLabel(locations.get(key) || api.peekReverseGeocode(lat, lon), failedPlaces.has(key));
  };

  // A name still resolving shows a quiet placeholder bar, not the word "Location" (31 rows of
  // "Location → Location" read as broken data while the geocoder worked through them).
  const placeName = (lat: number | null | undefined, lon: number | null | undefined) => {
    const name = getLocationName(lat, lon);
    return name ?? <span aria-label="Resolving place" className="inline-block align-middle h-3 w-24 rounded-full bg-iv-border/60 animate-pulse motion-reduce:animate-none" />;
  };



  // Initial load

  const fromStr = dateRange?.from?.toISOString();
  const toStr = dateRange?.to?.toISOString();
  const hasRange = dateRange !== undefined;
  useEffect(() => {

    const fetchData = async () => {

      setLoading(true);

      try {

        // Summary cards are computed from this list, so it must cover the whole period (backend max).
        const limit = 10000;

        const list = await api.getTripsAnalytics(vehicleId, limit, fromStr, toStr);

        setAllTrips(list ?? []);

        // Gap suggestions are best-effort and fully isolated: neither a rejected request nor a
        // missing method may ever bubble into the trips try/catch and blank the list.
        try {
          Promise.resolve(api.getTripGaps?.(vehicleId, fromStr, toStr))
            .then((g) => setGaps(g ?? []))
            .catch(() => setGaps([]));
        } catch {
          setGaps([]);
        }

        

        if (!hasRange && list && list.length > 0) {

          const latest = list[0];

          const d = parseISO(latest.start_time);

          setSelectedYear(getYear(d));

          setSelectedMonth(getMonth(d));

        }

      } catch {

        setAllTrips([]);

      } finally {

        setLoading(false);

      }

    };

    fetchData();

  }, [vehicleId, fromStr, toStr, hasRange, reloadKey]);



  // Hierarchical Structure

  const structure = useMemo(() => {

    const years: Record<number, Set<number>> = {};

    allTrips.forEach(t => {

      const d = parseISO(t.start_time);

      const y = getYear(d);

      const m = getMonth(d);

      if (!years[y]) years[y] = new Set();

      years[y].add(m);

    });

    return Object.entries(years)

      .map(([year, months]) => ({

        year: parseInt(year),

        months: Array.from(months).sort((a, b) => b - a)

      }))

      .sort((a, b) => b.year - a.year);

  }, [allTrips]);



  // Filtered trips

  const displayTrips = useMemo(() => {

    // A row without distance (ignition on, never moved) is not a trip here; the API already leaves
    // them out, this keeps an older backend honest too.
    const moved = allTrips.filter(t => t.distance_km != null && t.distance_km > 0);

    if (dateRange) return moved;

    if (selectedMonth === null || selectedYear === null) return [];

    return moved.filter(t => {

      const d = parseISO(t.start_time);

      return getYear(d) === selectedYear && getMonth(d) === selectedMonth;

    });

  }, [allTrips, selectedYear, selectedMonth, dateRange]);





  const summary = useMemo(() => {

    const validTrips = displayTrips.filter(t => t.distance_km > 0 && t.kwh_used != null && t.kwh_used > 0);

    const totalDist = validTrips.reduce((acc, t) => acc + (t.distance_km || 0), 0);

    const totalKwh = validTrips.reduce((acc, t) => acc + (t.kwh_used || 0), 0);

    const calculatedEff = totalDist > 0 ? (totalKwh / totalDist) * 100 : 0;



    return {

      totalTrips: displayTrips.length,

      totalDistance: displayTrips.reduce((acc, trip) => acc + (trip.distance_km || 0), 0),

      totalTime: displayTrips.reduce((acc, trip) => acc + (trip.duration_minutes || 0), 0),

      avgEfficiency: calculatedEff,
      efficiencyKm: totalDist,
      estimatedEnergyKm: validTrips.filter(isEstimatedEnergy).reduce((acc, t) => acc + (t.distance_km || 0), 0),
      reconstructedDistance: displayTrips.filter(t => t.data_quality === "reconstructed").reduce((acc, t) => acc + (t.distance_km || 0), 0),

    };

  }, [displayTrips]);

  // Routes: one positions request for the span of the trips on the map, matched to trips locally.
  // A trip with no positions during it gets a dashed straight line between its ends (tripRoutes).
  const posWindow = useMemo(() => positionsWindow(displayTrips), [displayTrips]);
  const posFrom = posWindow?.from;
  const posTo = posWindow?.to;
  const posKey = posFrom && posTo ? `${vehicleId}|${posFrom}|${posTo}` : null;
  const [positions, setPositions] = useState<{ key: string; points: PositionPoint[] } | null>(null);
  useEffect(() => {
    if (!posFrom || !posTo || !posKey) return;
    let cancelled = false;
    (async () => {
      try {
        const list = await api.getPositions(vehicleId, POSITIONS_LIMIT, posFrom, posTo);
        if (!cancelled) setPositions({ key: posKey, points: Array.isArray(list) ? list : [] });
      } catch {
        if (!cancelled) setPositions({ key: posKey, points: [] });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [vehicleId, posFrom, posTo, posKey]);
  const positionPoints = positions && positions.key === posKey ? positions.points : EMPTY_POSITIONS;
  const geometries = useMemo(() => tripGeometries(displayTrips, positionPoints), [displayTrips, positionPoints]);
  // A selection outside the shown period (after a period change) is no selection: its playback stops.
  const selectedId = activeTripId != null && geometries.has(activeTripId) ? activeTripId : null;
  const selectedGeometry = selectedId != null ? geometries.get(selectedId) : undefined;
  const canReplay = motion === "full" && selectedGeometry != null && selectedGeometry.kind !== "endpoints";
  // A long period draws places and recorded routes, not a line per trip (tripPlaces).
  const mapMode = tripMapMode(displayTrips.length);
  // Trips at a clicked place, for the list. Tied to the trips it was made from: a new period (or a
  // reload after an edit) drops it.
  const [placeFilter, setPlaceFilter] = useState<{ ids: Set<number>; from: TripAnalyticsItem[] } | null>(null);
  const placeTripIds = mapMode === "places" && placeFilter && placeFilter.from === displayTrips ? placeFilter.ids : null;
  const listSource = useMemo(
    () => (placeTripIds ? displayTrips.filter((t) => placeTripIds.has(t.trip_id)) : displayTrips),
    [displayTrips, placeTripIds],
  );
  // The month view pages its list (Show More), filtered or not; a statistics period lists it whole.
  const listTrips = useMemo(
    () => (dateRange ? listSource : listSource.slice(0, visibleCount)),
    [listSource, visibleCount, dateRange],
  );
  const selectPlace = (place: TripPlace) => {
    setPlaceFilter({ ids: new Set(place.tripIds), from: displayTrips });
    setVisibleCount(10);
  };
  const mapPoints = useMemo(() => {
    const pts: LatLng[] = [];
    for (const g of geometries.values()) pts.push(...geometryPoints(g));
    return pts;
  }, [geometries]);



  // Lazy geocoding — "Location" is a miss, not a final name. Retry until cached.

  useEffect(() => {

    let isMounted = true;

    let timer: ReturnType<typeof setTimeout> | undefined;

    const resolved = new Map(locationsRef.current);
    // Same tested resolver as the Movement and Charging pages: a failed or unanswerable lookup is
    // marked failed and the row settles on "Unknown place"; only an explicit rate limit retries.
    const points = listTrips.flatMap((t) => [
      { place_name: null, place_manual: false, latitude: t.start_latitude, longitude: t.start_longitude },
      { place_name: null, place_manual: false, latitude: t.destination_latitude, longitude: t.destination_longitude },
    ]);
    const geo = { coordKey: api.coordKey, peek: api.peekReverseGeocode, lookup: api.reverseGeocode };
    const resolve = async () => {
      const { changed, retryMs } = await resolveSessionAddresses(
        points, resolved, failedPlacesRef.current, geo, () => isMounted, nextPlaceAttemptRef.current,
      );
      if (!isMounted) return;
      if (changed) setLocations(new Map(resolved));
      setFailedPlaces((prev) => syncFailedSet(prev, failedPlacesRef.current));
      if (retryMs > 0) timer = setTimeout(resolve, retryMs);
    };
    resolve();



    return () => {

      isMounted = false;

      if (timer) clearTimeout(timer);

    };

  }, [listTrips]);



  if (loading) {
    return <PanelLoading />;
  }

  if (allTrips.length === 0) {
    return <PanelEmpty icon={Route}>No trips recorded for the selected period.</PanelEmpty>;
  }

  return (
    <div className="space-y-6">
      {/* --- STATISTICS MODE: SHOW SUMMARY CARDS --- */}
      {dateRange && (
        <Panel
          title="Trip Summary"
          icon={Route}
          meta={summarySubtitle ? <span className="tabular-nums">({summarySubtitle})</span> : undefined}
        >
          <StatGrid cols={4}>
            <StatCard label="Total Trips" icon={Hash} tone="driving" accent="text-iv-text" value={String(summary.totalTrips)} />
            <StatCard
              label="Total Distance"
              icon={Route}
              tone="driving"
              accent="text-iv-text"
              value={formatDistance(summary.totalDistance, 1)}
              context={summary.reconstructedDistance > 0
                ? `incl. ${formatDistance(summary.reconstructedDistance, 1)} reconstructed from the odometer (no poll saw the car move)`
                : undefined}
            />
            <StatCard label="Total Time" icon={Clock} tone="driving" accent="text-iv-text" value={formatDuration(summary.totalTime)} />
            <StatCard
              label="Avg. Efficiency"
              icon={Gauge}
              tone="driving"
              value={summary.avgEfficiency > 0 ? `${summary.estimatedEnergyKm > 0 ? "~" : ""}${kwhPer100ToDisplay(summary.avgEfficiency).toFixed(2)}` : '—'}
              unit={summary.avgEfficiency > 0 ? consumptionLabel : undefined}
            >
              {summary.avgEfficiency > 0 && summary.estimatedEnergyKm > 0 && (
                <p className="text-xs text-iv-muted leading-snug">{formatDistance(summary.estimatedEnergyKm, 1)} of that with energy inferred at an estimated boundary</p>
              )}
              {summary.avgEfficiency > 0 && summary.efficiencyKm < summary.totalDistance - 0.05 && (
                <p className="text-xs text-iv-muted leading-snug">based on {formatDistance(summary.efficiencyKm, 1)} of {formatDistance(summary.totalDistance, 1)} (energy unknown for the rest)</p>
              )}
            </StatCard>
          </StatGrid>
        </Panel>
      )}

      {/* --- YEAR & MONTH NAVIGATION (Overview Mode) --- */}

      {!dateRange && (

        <div className="space-y-4">

          <div className="flex flex-wrap gap-2">

            {structure.map(({ year }) => (

              <button type="button"

                key={year}

                onClick={() => { setSelectedYear(year); setVisibleCount(10); }}

                className={`px-4 py-2 rounded-xl text-sm font-semibold tabular-nums transition-colors motion-reduce:transition-none border ${selectedYear === year ? 'bg-iv-cyan text-iv-surface border-iv-cyan' : 'bg-iv-surface/40 text-iv-text border-iv-border/50 hover:border-iv-cyan/50'}`}

              >

                {year}

              </button>

            ))}

          </div>

          

          {selectedYear && (

            <div className="flex flex-wrap gap-2 iv-enter">

              {structure.find(s => s.year === selectedYear)?.months.map(m => (

                <button type="button"

                  key={m}

                  onClick={() => { setSelectedMonth(m); setVisibleCount(10); }}

                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors motion-reduce:transition-none ${selectedMonth === m ? 'bg-iv-cyan/20 text-iv-cyan border border-iv-cyan/30' : 'bg-iv-surface/20 text-iv-muted border border-iv-border/30 hover:text-iv-text'}`}

                >

                  {MONTHS[m]}

                </button>

              ))}

            </div>

          )}

        </div>

      )}



      {/* --- MAIN DASHBOARD: MAP + LIST (Only if month selected or in stats mode) --- */}

      {(dateRange || selectedMonth !== null) ? (

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          <div className="relative lg:col-span-2 glass rounded-2xl overflow-hidden h-[400px] lg:h-[500px]">

            <MapContainer 

              center={[54.6872, 25.2797]} 

              zoom={13} 

              className="h-full w-full"

              scrollWheelZoom={true}

              preferCanvas

            >

              <TileLayer

                attribution='&copy; <a href="https://carto.com/attributions">CARTO</a>'
                url={tripsTileUrl}
              />

              {mapMode === "places" && displayTrips.map(trip => {
                const geometry = geometries.get(trip.trip_id);
                if (geometry?.kind !== "route" || trip.trip_id === selectedId) return null;
                return (
                  <BackgroundRouteLayer
                    key={trip.trip_id}
                    path={geometry.path}
                    dimmed={selectedId != null}
                    onSelect={() => setActiveTripId(trip.trip_id)}
                  />
                );
              })}

              {mapMode === "places" && (
                <ZoomedPlacesLayer geometries={geometries} dimmed={selectedId != null} onSelect={selectPlace} />
              )}

              {mapMode === "lines" && displayTrips.map(trip => {
                const geometry = geometries.get(trip.trip_id);
                if (!geometry || trip.trip_id === selectedId) return null;
                return (
                  <TripLayer
                    key={trip.trip_id}
                    geometry={geometry}
                    dimmed={selectedId != null}
                    inferred={trip.data_quality === "inferred"}
                    onSelect={() => setActiveTripId(trip.trip_id)}
                  />
                );
              })}

              {selectedId != null && selectedGeometry && (
                <ActiveTripLayer key={`${selectedId}:${replayCount}:${geometryLineKey(selectedGeometry)}`} geometry={selectedGeometry} animate={motion === "full"} />
              )}

              <MapAutoBounds points={mapPoints} enabled={selectedId == null} />

              <MapController activeTripId={selectedId} geometries={geometries} />


            </MapContainer>

            <div className="absolute left-2 bottom-2 z-[1000] max-w-[75%] rounded-lg bg-iv-surface/85 backdrop-blur px-2.5 py-1.5 text-[11px] text-iv-muted space-y-0.5" data-testid="trip-map-legend">
              <p className="flex items-center gap-1.5">
                <svg width="22" height="6" aria-hidden="true"><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="2" /></svg>
                Recorded route
              </p>
              <p className="flex items-center gap-1.5">
                <svg width="22" height="6" aria-hidden="true"><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray={DIRECT_DASH} /></svg>
                Direct line, not the road (no positions during the trip)
              </p>
              {displayTrips.some((t) => t.data_quality === "inferred") && (
                <p className="flex items-center gap-1.5" data-testid="trip-map-inferred-legend">
                  <svg width="22" height="6" aria-hidden="true"><line x1="0" y1="3" x2="22" y2="3" stroke="#f59e0b" strokeWidth="2" strokeDasharray={DIRECT_DASH} /></svg>
                  Inferred trip you added to fill a gap (estimated, not recorded)
                </p>
              )}
              {mapMode === "places" && (
                <>
                  <p className="flex items-center gap-1.5">
                    <svg width="22" height="10" aria-hidden="true"><circle cx="5" cy="5" r="3" fill="currentColor" fillOpacity="0.6" /><circle cx="15" cy="5" r="5" fill="currentColor" fillOpacity="0.6" /></svg>
                    Place, larger the more trips start or end there
                  </p>
                  <p data-testid="trip-map-places-note">
                    {displayTrips.length} trips: showing places and recorded routes; select a trip to see its line.
                  </p>
                </>
              )}
              {selectedGeometry?.kind === "direct" && (
                <p className="text-iv-cyan" data-testid="trip-map-direct-note">Selected trip: direct line from start to end, not the road taken.</p>
              )}
            </div>

            {canReplay && (
              <button
                type="button"
                onClick={() => setReplayCount((n) => n + 1)}
                aria-label="Replay trip"
                title="Replay trip"
                className="absolute right-2 top-2 z-[1000] inline-flex items-center gap-1.5 rounded-lg bg-iv-surface/85 backdrop-blur px-2.5 py-1.5 text-[11px] font-medium text-iv-cyan border border-iv-cyan/30 hover:bg-iv-cyan/10"
              >
                <RotateCcw size={12} aria-hidden="true" />
                Replay
              </button>
            )}

          </div>



          <div className="glass rounded-2xl p-4 sm:p-5 flex flex-col h-[400px] lg:h-[500px]">

            <h3 className="iv-panel-title text-[15px] font-semibold text-iv-text mb-4 flex items-center gap-2">
              <ListOrdered size={16} className="text-iv-cyan" aria-hidden="true" />
              Trips
            </h3>

            {placeTripIds && (
              <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-iv-cyan/30 bg-iv-cyan/5 px-2.5 py-1.5 text-[11px] text-iv-text" data-testid="trip-place-filter">
                <span className="tabular-nums">{listSource.length === 1 ? "1 trip" : `${listSource.length} trips`} to or from the place selected on the map</span>
                <button type="button" onClick={() => setPlaceFilter(null)} className="font-medium text-iv-cyan hover:underline">Show all</button>
              </div>
            )}

            <div className="flex-1 space-y-2 overflow-y-auto no-scrollbar pr-1">

              {listTrips.map((trip) => {

                const isActive = trip.trip_id === activeTripId;

                // The list is newest-first, so a gap's later trip sits above its earlier one; show
                // the fill affordance under the later trip, i.e. visually between the two (#298).
                const belowGap = gaps.find((g) => g.next_trip_id === trip.trip_id);

                return (

                  <>

                    <div

                      role="button"
                      tabIndex={0}
                      aria-label={`Trip ${trip.trip_id}`}

                      className={`flex items-center gap-3 p-3 rounded-xl bg-iv-surface/60 border transition-colors motion-reduce:transition-none cursor-pointer ${isActive ? 'border-iv-cyan/50 bg-iv-cyan/5' : 'border-iv-border/40 hover:border-iv-border'}`}

                      onClick={() => {

                        setActiveTripId(trip.trip_id);

                        setExpandedTripId(prev => prev === trip.trip_id ? null : trip.trip_id);

                      }}

                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setActiveTripId(trip.trip_id); setExpandedTripId(prev => prev === trip.trip_id ? null : trip.trip_id); } }}

                    >

                      <div className="p-2 rounded-full shrink-0 bg-iv-cyan/10">

                        <Car size={14} className={`text-iv-cyan ${isActive ? 'animate-pulse motion-reduce:animate-none' : ''}`} />

                      </div>

                      <div className="flex-1 min-w-0">

                        <p className="text-sm font-medium text-iv-text truncate">

                          {trip.data_quality === "reconstructed"
                            ? <span className="text-iv-muted">Unseen movement (reconstructed from the odometer, no route)</span>
                            : <>{placeName(trip.start_latitude, trip.start_longitude)} <span className="text-iv-muted">→</span> {placeName(trip.destination_latitude, trip.destination_longitude)}</>}

                        </p>

                        <p className="text-[11px] text-iv-muted tabular-nums">{format(parseISO(trip.start_time), "MMM d, HH:mm")}<TripQualityBadge quality={trip.data_quality} edited={trip.manually_edited} /></p>

                      </div>

                      <div className="text-right shrink-0 tabular-nums">

                        <p className="iv-stat-value text-sm font-semibold text-iv-text">{formatDistance(trip.distance_km, 1)}</p>

                        <p className="text-[11px] text-iv-cyan font-medium" title={isEstimatedEnergy(trip) ? "Energy inferred from the battery level at an estimated boundary" : undefined}>{trip.efficiency_kwh_100km != null ? `${isEstimatedEnergy(trip) ? "~" : ""}${formatConsumption(trip.efficiency_kwh_100km)}` : "—"}</p>

                        {expandedTripId === trip.trip_id && (

                          <ChevronRight className="text-iv-cyan ml-1" size={10} />

                        )}

                      </div>

                    </div>

                    {expandedTripId === trip.trip_id && (

                      <div className="flex justify-end gap-2 px-1 -mt-1">

                        <button type="button" onClick={() => setEditing({ ...trip, start_lat: trip.start_latitude, start_lon: trip.start_longitude, end_lat: trip.destination_latitude, end_lon: trip.destination_longitude })} className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-iv-cyan bg-iv-cyan/10 hover:bg-iv-cyan/20">Edit</button>

                        <button type="button" onClick={() => setDeleting(trip)} className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-red-400 bg-red-500/10 hover:bg-red-500/20">Delete</button>

                      </div>

                    )}

                    {expandedTripId === trip.trip_id && (

                      <TripElevationCard vehicleId={vehicleId} tripId={trip.trip_id} distanceKm={trip.distance_km ?? 0} />

                    )}

                    {belowGap && (

                      <button
                        type="button"
                        onClick={() => setFilling(belowGap)}
                        className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-amber-500/40 bg-amber-500/5 px-3 py-1.5 text-[11px] font-medium text-amber-500 hover:bg-amber-500/10"
                      >
                        <Plus size={12} /> Fill missing trip
                        {belowGap.distance_from_odometer && belowGap.distance_km != null ? ` · ~${belowGap.distance_km} km` : ""}
                      </button>

                    )}

                  </>

                );

              })}



              {!dateRange && selectedMonth !== null && visibleCount < listSource.length && (

                <button type="button"

                  onClick={() => setVisibleCount(prev => prev + 10)}

                  className="w-full py-3 mt-2 rounded-xl border border-dashed border-iv-border hover:border-iv-cyan hover:bg-iv-cyan/5 text-xs font-medium text-iv-muted hover:text-iv-cyan transition-colors motion-reduce:transition-none flex items-center justify-center gap-2"

                >

                  Show More ({listSource.length - visibleCount} remaining)

                </button>

              )}

            </div>

          </div>

        </div>

      ) : (

        <PanelEmpty icon={Calendar} className="py-16">Select a month above to view your trip history</PanelEmpty>

      )}

      {editing && (

        <TripEditDialog vehicleId={vehicleId} trip={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); setReloadKey(k => k + 1); }} />

      )}

      {deleting && (

        <TripDeleteDialog vehicleId={vehicleId} trip={deleting} onClose={() => setDeleting(null)} onDone={() => { setDeleting(null); setExpandedTripId(null); setActiveTripId(null); setReloadKey(k => k + 1); }} />

      )}

      {filling && (

        <TripCreateDialog vehicleId={vehicleId} gap={filling} onClose={() => setFilling(null)} onDone={() => { setFilling(null); setReloadKey(k => k + 1); }} />

      )}

    </div>

  );

}
