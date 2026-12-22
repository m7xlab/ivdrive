"use client";

import { useEffect, useRef, useState } from "react";
import { MapPin, Search, Loader2 } from "lucide-react";
import { useTheme } from "next-themes";
import "leaflet/dist/leaflet.css";

import { api } from "@/lib/api";
import type { PlaceSearchResult } from "@/lib/api/geo";
import { getCartoTileUrl } from "@/lib/map-utils";
import { settledPlaceLabel } from "@/lib/sessionAddresses";
import { useMounted } from "@/lib/hooks/use-mounted";

interface Geofence {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radius_meters?: number;
}

export interface PlacePickerProps {
  label: string;
  lat: number | null;
  lon: number | null;
  onChange: (lat: number, lon: number) => void;
}

// A quiet default centre for the map when the trip has no coordinate for this end yet, so the user
// can still click a point to place it. Overwritten the moment a coordinate exists.
const DEFAULT_CENTER: [number, number] = [54.6872, 25.2797];
const SEARCH_DEBOUNCE_MS = 350;

type MapParts = Pick<
  typeof import("react-leaflet"),
  "MapContainer" | "TileLayer" | "Marker" | "useMap" | "useMapEvents"
>;

/** Click anywhere on the map to drop the pin there (net-new; no draggable pin existed before). */
function ClickCapture({
  useMapEventsHook,
  onPick,
}: {
  useMapEventsHook: MapParts["useMapEvents"];
  onPick: (lat: number, lon: number) => void;
}) {
  useMapEventsHook({
    click(e) {
      onPick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

/** Recentre the map only when `target` changes — i.e. a search/geofence pick, never a map gesture
 *  (dragging or clicking the pin leaves the view where the user put it). */
function Recenter({
  useMapHook,
  target,
}: {
  useMapHook: MapParts["useMap"];
  target: [number, number] | null;
}) {
  const map = useMapHook();
  useEffect(() => {
    // setView keeps the current zoom, so a pick from a zoomed-out map (no coord yet, zoom 6) would
    // recentre but never zoom in. Zoom to street level, but never zoom further out than the user is.
    if (target) map.setView(target, Math.max(map.getZoom(), 14));
  }, [map, target]);
  return null;
}

export function PlacePicker({ label, lat, lon, onChange }: PlacePickerProps) {
  const mounted = useMounted();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const [MapComponents, setMapComponents] = useState<MapParts | null>(null);
  const [geofences, setGeofences] = useState<Geofence[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [placeLabel, setPlaceLabel] = useState<string | null>(null);
  const [labelFailed, setLabelFailed] = useState(false);
  // Set to a coordinate only when the user picks from search or a saved place, so the map recentres
  // then but not when they drag/click the pin. A fresh array each time re-triggers the recentre.
  const [recenterTarget, setRecenterTarget] = useState<[number, number] | null>(null);
  const geofenceSelectRef = useRef<HTMLSelectElement | null>(null);

  // react-leaflet is client-only (Next.js SSR). Load it after mount, like the other map cards.
  useEffect(() => {
    if (!mounted) return;
    let alive = true;
    import("react-leaflet").then((L) => {
      if (!alive) return;
      setMapComponents({
        MapContainer: L.MapContainer,
        TileLayer: L.TileLayer,
        Marker: L.Marker,
        useMap: L.useMap,
        useMapEvents: L.useMapEvents,
      });
    });
    return () => {
      alive = false;
    };
  }, [mounted]);

  // The user's named places (geofences), for the dropdown. A failure just leaves it empty.
  useEffect(() => {
    let alive = true;
    api
      .getGeofences()
      .then((rows: Geofence[]) => {
        if (alive) setGeofences(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (alive) setGeofences([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Debounced forward search. Under 3 chars the API returns nothing, so we skip it and clear.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) {
      setResults([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api
        .searchPlaces(q, 5)
        .then((rows) => {
          if (alive) setResults(rows);
        })
        .catch(() => {
          if (alive) setResults([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  // Reverse-geocode the current coordinate for a human-readable preview (same client/cache as Trips).
  useEffect(() => {
    if (lat == null || lon == null) {
      setPlaceLabel(null);
      setLabelFailed(false);
      return;
    }
    const cached = api.peekReverseGeocode(lat, lon);
    if (cached) {
      setPlaceLabel(cached);
      setLabelFailed(false);
      return;
    }
    let alive = true;
    setPlaceLabel(null);
    setLabelFailed(false);
    api
      .reverseGeocode(lat, lon)
      .then((r) => {
        if (!alive) return;
        if (r.display_name && r.display_name !== "Location") setPlaceLabel(r.display_name);
        else setLabelFailed(true);
      })
      .catch(() => {
        if (alive) setLabelFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [lat, lon]);

  const pick = (nextLat: number, nextLon: number) => {
    onChange(nextLat, nextLon);
  };

  const onSelectResult = (r: PlaceSearchResult) => {
    pick(r.latitude, r.longitude);
    setRecenterTarget([r.latitude, r.longitude]);
    setQuery("");
    setResults([]);
  };

  const onSelectGeofence = (id: string) => {
    const gf = geofences.find((g) => g.id === id);
    if (gf) {
      pick(gf.latitude, gf.longitude);
      setRecenterTarget([gf.latitude, gf.longitude]);
    }
    // Reset back to the placeholder so the same place can be re-selected.
    if (geofenceSelectRef.current) geofenceSelectRef.current.value = "";
  };

  const hasCoord = lat != null && lon != null;
  const center: [number, number] = hasCoord ? [lat as number, lon as number] : DEFAULT_CENTER;
  const resolved = settledPlaceLabel(placeLabel, labelFailed);
  const tileUrl = getCartoTileUrl(isDark);
  const field =
    "w-full rounded-lg bg-iv-surface/60 border border-iv-border/60 px-3 py-2 text-sm text-iv-text";

  return (
    <div className="space-y-2" data-testid="place-picker">
      <p className="text-[11px] font-semibold text-iv-text">{label}</p>

      {/* Address search */}
      <div className="relative">
        <Search
          size={13}
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-iv-muted"
          aria-hidden="true"
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search an address"
          aria-label={`Search an address for ${label}`}
          className={`${field} pl-8`}
        />
        {searching && (
          <Loader2
            size={13}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-iv-muted motion-reduce:animate-none"
            aria-hidden="true"
          />
        )}
        {results.length > 0 && (
          <ul
            role="listbox"
            aria-label={`Search results for ${label}`}
            className="absolute z-[2100] mt-1 max-h-48 w-full overflow-y-auto rounded-lg border border-iv-border bg-iv-surface shadow-xl"
          >
            {results.map((r, i) => (
              <li key={`${r.latitude},${r.longitude},${i}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  onClick={() => onSelectResult(r)}
                  className="block w-full truncate px-3 py-2 text-left text-xs text-iv-text hover:bg-iv-cyan/10"
                >
                  {r.display_name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Named place (geofence) */}
      {geofences.length > 0 && (
        <select
          ref={geofenceSelectRef}
          defaultValue=""
          aria-label={`Pick a saved place for ${label}`}
          onChange={(e) => onSelectGeofence(e.target.value)}
          className={field}
        >
          <option value="">Pick a saved place…</option>
          {geofences.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      )}

      {/* Map with a draggable pin */}
      <div className="h-44 overflow-hidden rounded-lg border border-iv-border/60">
        {!MapComponents ? (
          <div className="flex h-full items-center justify-center text-xs text-iv-muted">Loading map…</div>
        ) : (
          (() => {
            const { MapContainer, TileLayer, Marker, useMap, useMapEvents } = MapComponents;
            return (
              <MapContainer
                center={center}
                zoom={hasCoord ? 14 : 6}
                zoomControl={false}
                scrollWheelZoom
                style={{ width: "100%", height: "100%" }}
              >
                <TileLayer
                  url={tileUrl}
                  attribution='&copy; <a href="https://carto.com/attributions">CARTO</a>'
                />
                <ClickCapture useMapEventsHook={useMapEvents} onPick={pick} />
                {hasCoord && (
                  <>
                    <Recenter useMapHook={useMap} target={recenterTarget} />
                    <Marker
                      position={center}
                      draggable
                      eventHandlers={{
                        dragend(e) {
                          const m = e.target as { getLatLng: () => { lat: number; lng: number } };
                          const ll = m.getLatLng();
                          pick(ll.lat, ll.lng);
                        },
                      }}
                    />
                  </>
                )}
              </MapContainer>
            );
          })()
        )}
      </div>

      {/* Reverse-geocoded preview of the current coordinate */}
      <p className="flex items-center gap-1 text-[11px] text-iv-muted" data-testid="place-label">
        <MapPin size={12} className="shrink-0 text-iv-cyan" aria-hidden="true" />
        {!hasCoord ? (
          <span>No place set — click the map or search.</span>
        ) : resolved ? (
          <span className="truncate">{resolved}</span>
        ) : (
          <span
            aria-label="Resolving place"
            className="inline-block h-3 w-28 rounded-full bg-iv-border/60 align-middle animate-pulse motion-reduce:animate-none"
          />
        )}
      </p>
    </div>
  );
}
