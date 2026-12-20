"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { CircleMarker, Polyline } from "react-leaflet";

import { cumulativeLengths, pathUpTo, playbackProgress } from "@/lib/tripPlayback";
import { geometryLine, type LatLng, type TripGeometry } from "@/lib/tripRoutes";

export const TRIP_COLOR = "#475569";
export const ACTIVE_COLOR = "#00f3ff";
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
export function TripLayer({ geometry, dimmed, onSelect }: { geometry: TripGeometry; dimmed: boolean; onSelect: () => void }) {
  const select = { click: onSelect };
  if (geometry.kind === "route") {
    return (
      <Polyline positions={geometry.path} pathOptions={{ color: TRIP_COLOR, weight: 2, opacity: dimmed ? 0.25 : 0.6 }} eventHandlers={select} />
    );
  }
  const markerOpacity = dimmed ? 0.3 : 0.7;
  if (geometry.kind === "direct") {
    return (
      <Fragment>
        <Polyline
          positions={[geometry.start, geometry.end]}
          pathOptions={{ color: TRIP_COLOR, weight: 2, opacity: dimmed ? 0.2 : 0.45, dashArray: DIRECT_DASH }}
          eventHandlers={select}
        />
        <EndMarkers start={geometry.start} end={geometry.end} color={TRIP_COLOR} radius={3} opacity={markerOpacity} onClick={onSelect} />
      </Fragment>
    );
  }
  return <EndMarkers start={geometry.start} end={geometry.end} color={TRIP_COLOR} radius={4} opacity={markerOpacity} onClick={onSelect} />;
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
