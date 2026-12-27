"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { CircleMarker, Polyline, Tooltip } from "react-leaflet";

import { cumulativeLengths, pathUpTo, playbackProgress } from "@/lib/tripPlayback";
import { placeRadius, type TripPlace } from "@/lib/tripPlaces";
import { geometryLine, type LatLng, type TripGeometry } from "@/lib/tripRoutes";

export const TRIP_COLOR = "#475569";
export const ACTIVE_COLOR = "#00f3ff";
/** A manually-added gap-fill trip (#298): amber, so its dashed line reads as inferred, never recorded. */
export const INFERRED_COLOR = "#f59e0b";
/** Dashes for a direct start-to-end line: the direction of the trip, not the road taken. */
export const DIRECT_DASH = "6 6";

/** Hollow start, filled end. */
function EndMarkers({ start, end, color, radius, opacity, onClick }: {
  start: LatLng | null;
  end: LatLng | null;
  color: string;
  radius: number;
  opacity: number;
  onClick?: () => void;
}) {
  const handlers = onClick ? { click: onClick } : undefined;
  return (
    <>
      {start && (
        <CircleMarker center={start} radius={radius} pathOptions={{ color, weight: 2, opacity, fillOpacity: 0 }} eventHandlers={handlers} />
      )}
      {end && (
        <CircleMarker center={end} radius={radius} pathOptions={{ color, weight: 2, opacity, fillColor: color, fillOpacity: opacity }} eventHandlers={handlers} />
      )}
    </>
  );
}

function ends(g: TripGeometry): { start: LatLng | null; end: LatLng | null } {
  if (g.kind === "route") return { start: g.path[0], end: g.path[g.path.length - 1] };
  return { start: g.start, end: g.end };
}

/**
 * One trip that is not selected. `dimmed` when another trip is: it steps back so the selected one
 * reads on top.
 */
export function TripLayer({ geometry, dimmed, onSelect, inferred = false }: { geometry: TripGeometry; dimmed: boolean; onSelect: () => void; inferred?: boolean }) {
  const select = { click: onSelect };
  if (geometry.kind === "route") {
    return (
      <Polyline positions={geometry.path} pathOptions={{ color: TRIP_COLOR, weight: 2, opacity: dimmed ? 0.25 : 0.6 }} eventHandlers={select} />
    );
  }
  // An inferred gap-fill trip is drawn amber so it never reads as a recorded direct line.
  const color = inferred ? INFERRED_COLOR : TRIP_COLOR;
  const markerOpacity = dimmed ? 0.3 : 0.7;
  if (geometry.kind === "direct") {
    return (
      <Fragment>
        <Polyline
          positions={[geometry.start, geometry.end]}
          pathOptions={{ color, weight: 2, opacity: dimmed ? 0.2 : (inferred ? 0.6 : 0.45), dashArray: DIRECT_DASH }}
          eventHandlers={select}
        />
        <EndMarkers start={geometry.start} end={geometry.end} color={color} radius={3} opacity={markerOpacity} onClick={onSelect} />
      </Fragment>
    );
  }
  return <EndMarkers start={geometry.start} end={geometry.end} color={color} radius={4} opacity={markerOpacity} onClick={onSelect} />;
}

/**
 * A recorded route on a long period's map: faint, so many of them read as the roads driven most,
 * and clickable to select its trip.
 */
export function BackgroundRouteLayer({ path, dimmed, onSelect }: { path: LatLng[]; dimmed: boolean; onSelect: () => void }) {
  return (
    <Polyline positions={path} pathOptions={{ color: TRIP_COLOR, weight: 2, opacity: dimmed ? 0.15 : 0.35 }} eventHandlers={{ click: onSelect }} />
  );
}

/**
 * The places a long period's trips start and end at, sized by how many trips touch each one, so the
 * places visited most stand out. Clicking one hands its trips to `onSelect`.
 */
export function PlacesLayer({ places, dimmed, onSelect }: { places: TripPlace[]; dimmed: boolean; onSelect: (place: TripPlace) => void }) {
  const max = places.reduce((m, p) => Math.max(m, p.tripIds.length), 0);
  const opacity = dimmed ? 0.35 : 0.85;
  return (
    <>
      {places.map((place) => {
        const n = place.tripIds.length;
        return (
          <CircleMarker
            key={place.key}
            center={place.center}
            radius={placeRadius(n, max)}
            pathOptions={{ color: TRIP_COLOR, weight: 1.5, opacity, fillColor: TRIP_COLOR, fillOpacity: opacity * 0.6 }}
            eventHandlers={{ click: () => onSelect(place) }}
          >
            <Tooltip>{n === 1 ? "1 trip starts or ends here" : `${n} trips start or end here`}</Tooltip>
          </CircleMarker>
        );
      })}
    </>
  );
}

/**
 * The selected trip, mounted after the others so it is drawn on top. With `animate` a dot travels
 * the line from start to end over PLAYBACK_MS (eased) and the line grows behind it; without, the
 * whole line is shown at once and there is no dot. Remount (change the key) to replay; the parent
 * keys it by trip, replay count and line content, so a redrawn line plays from its start. The frame
 * loop is cancelled on unmount.
 */
export function ActiveTripLayer({ geometry, animate }: { geometry: TripGeometry; animate: boolean }) {
  const line = useMemo(() => geometryLine(geometry), [geometry]);
  const canPlay = animate && line.length >= 2;
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (!canPlay) return;
    let frame = 0;
    let startedAt: number | null = null;
    const step = (now: number) => {
      if (startedAt === null) startedAt = now;
      const p = playbackProgress(now - startedAt);
      setProgress(p);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [canPlay]);

  const lengths = useMemo(() => cumulativeLengths(line), [line]);
  const { start, end } = ends(geometry);
  const dashed = geometry.kind === "direct";
  const shown = canPlay ? pathUpTo(line, progress, lengths) : line;
  const playing = canPlay && progress < 1;
  const head = shown[shown.length - 1];

  return (
    <>
      {shown.length >= 2 && (
        <Polyline
          positions={shown}
          pathOptions={{ color: ACTIVE_COLOR, weight: 4, opacity: dashed ? 0.85 : 1, dashArray: dashed ? DIRECT_DASH : undefined }}
        />
      )}
      <EndMarkers start={start} end={playing ? null : end} color={ACTIVE_COLOR} radius={5} opacity={0.95} />
      {playing && head && (
        <CircleMarker center={head} radius={6} pathOptions={{ color: "#ffffff", weight: 2, fillColor: ACTIVE_COLOR, fillOpacity: 1 }} />
      )}
    </>
  );
}
