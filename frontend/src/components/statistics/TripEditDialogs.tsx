"use client";

import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Loader2, X } from "lucide-react";

import { api } from "@/lib/api";
import type { TripGap } from "@/lib/api/statistics";
import { PlacePicker } from "./PlacePicker";

export interface EditableTrip {
  trip_id: number;
  start_time: string;
  end_time: string;
  distance_km: number;
  kwh_used?: number | null;
  start_lat?: number | null;
  start_lon?: number | null;
  end_lat?: number | null;
  end_lon?: number | null;
}

// --- Data-quality badge --------------------------------------------------------------------

const QUALITY: Record<string, { label: string; tip: string; cls: string }> = {
  estimated_start: {
    label: "Est. start",
    tip: "The departure fell between two polls, so the start time is approximate.",
    cls: "bg-amber-500/10 text-amber-500",
  },
  estimated_end: {
    label: "Est. end",
    tip: "The distance was completed from a later odometer reading.",
    cls: "bg-amber-500/10 text-amber-500",
  },
  estimated_times: {
    label: "Est. times",
    tip: "MyŠkoda had no usable times for this drive. The end is when the odometer first showed the new value and the start is a typical drive time earlier, so both can be off by several minutes. Battery and energy come from your own records.",
    cls: "bg-amber-500/10 text-amber-500",
  },
  reconstructed: {
    label: "Reconstructed",
    tip: "No poll saw the car move: this distance was reconstructed from two odometer readings. The times are those readings, so the drive happened somewhere in between, and there is no route.",
    cls: "bg-amber-500/10 text-amber-500",
  },
  skoda_history: {
    label: "MyŠkoda",
    tip: "Taken from MyŠkoda's journey history.",
    cls: "bg-iv-cyan/10 text-iv-cyan",
  },
  inferred: {
    label: "Inferred",
    tip: "You added this trip to fill a gap between two recorded trips. Its endpoints and distance are estimated from the neighbouring trips — there is no recorded route, so the map shows a dashed direct line.",
    cls: "bg-amber-500/10 text-amber-500",
  },
  manually_corrected: {
    label: "Edited",
    tip: "You corrected this trip. Automatic syncs leave it as it is.",
    cls: "bg-iv-cyan/10 text-iv-cyan",
  },
};

export function TripQualityBadge({ quality, edited }: { quality?: string | null; edited?: boolean }) {
  const key = edited ? "manually_corrected" : quality ?? "";
  const q = QUALITY[key];
  if (!q) return null; // measured: nothing to explain
  return (
    <span title={q.tip} className={`ml-2 px-1.5 py-0.5 rounded text-[9px] font-semibold align-middle ${q.cls}`}>
      {q.label}
    </span>
  );
}

// --- Dialog shell --------------------------------------------------------------------------

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div
      className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      {/* Cap to the viewport and scroll inside — with two map pickers the Edit dialog is tall and
          must never run off the top/bottom of the screen on small devices (dvh handles mobile chrome). */}
      <div
        // vh caps the dialog on every browser (dvh isn't universal); the body scrolls inside, so
        // the content always fits and the fields stay reachable on phones and short windows.
        className="glass rounded-2xl w-full max-w-md bg-iv-surface flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-4 shrink-0">
          <h3 className="text-sm font-semibold text-iv-text">{title}</h3>
          <button type="button" aria-label="Close" onClick={onClose} className="text-iv-muted hover:text-iv-text">
            <X size={16} />
          </button>
        </div>
        <div className="overflow-y-auto px-5 pb-5">{children}</div>
      </div>
    </div>
  );
}

// --- Edit ----------------------------------------------------------------------------------

const toLocalInput = (iso: string) => format(parseISO(iso), "yyyy-MM-dd'T'HH:mm");
/** A datetime-local value back to a UTC ISO string, or null when the input is empty/invalid. */
const isoFromLocal = (local: string): string | null => {
  const ms = new Date(local).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export function TripEditDialog({
  vehicleId,
  trip,
  onClose,
  onDone,
}: {
  vehicleId: string;
  trip: EditableTrip;
  onClose: () => void;
  onDone: () => void;
}) {
  const initial = {
    start: toLocalInput(trip.start_time),
    end: toLocalInput(trip.end_time),
    km: String(trip.distance_km ?? ""),
    kwh: trip.kwh_used != null ? String(Math.round(trip.kwh_used * 100) / 100) : "",
  };
  const initialStartLat = trip.start_lat ?? null;
  const initialStartLon = trip.start_lon ?? null;
  const initialEndLat = trip.end_lat ?? null;
  const initialEndLon = trip.end_lon ?? null;
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [km, setKm] = useState(initial.km);
  const [kwh, setKwh] = useState(initial.kwh);
  const [startLat, setStartLat] = useState<number | null>(initialStartLat);
  const [startLon, setStartLon] = useState<number | null>(initialStartLon);
  const [endLat, setEndLat] = useState<number | null>(initialEndLat);
  const [endLon, setEndLon] = useState<number | null>(initialEndLon);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    // Send only what changed, so untouched times keep their seconds.
    const body: {
      start_date?: string;
      end_date?: string;
      distance_km?: number;
      kwh_consumed?: number;
      start_lat?: number;
      start_lon?: number;
      end_lat?: number;
      end_lon?: number;
    } = {};
    if (start !== initial.start) body.start_date = new Date(start).toISOString();
    if (end !== initial.end) body.end_date = new Date(end).toISOString();
    if (km !== initial.km && km.trim() !== "") body.distance_km = Number(km);
    if (kwh !== initial.kwh && kwh.trim() !== "") body.kwh_consumed = Number(kwh);
    // Endpoint coordinates move as a pair; send them only when the user moved this end. Correcting
    // a place improves the endpoint, it never fabricates a route — the dashed/direct decision is
    // still made from position samples in tripGeometry().
    if ((startLat !== initialStartLat || startLon !== initialStartLon) && startLat != null && startLon != null) {
      body.start_lat = startLat;
      body.start_lon = startLon;
    }
    if ((endLat !== initialEndLat || endLon !== initialEndLon) && endLat != null && endLon != null) {
      body.end_lat = endLat;
      body.end_lon = endLon;
    }
    if (Object.values(body).some((v) => typeof v === "number" && !Number.isFinite(v))) {
      setError("Enter numbers for distance and energy.");
      return;
    }
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.editTrip(vehicleId, trip.trip_id, body);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the trip.");
      setBusy(false);
    }
  };

  const field = "w-full rounded-lg bg-iv-surface/60 border border-iv-border/60 px-3 py-2 text-sm text-iv-text";
  return (
    <Shell title="Edit trip" onClose={onClose}>
      <div className="space-y-3">
        <label className="block text-[11px] text-iv-muted">
          Start
          <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className={field} />
        </label>
        <label className="block text-[11px] text-iv-muted">
          End
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} className={field} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-[11px] text-iv-muted">
            Distance (km)
            <input inputMode="decimal" value={km} onChange={(e) => setKm(e.target.value)} className={field} />
          </label>
          <label className="block text-[11px] text-iv-muted">
            Energy used (kWh)
            <input inputMode="decimal" value={kwh} onChange={(e) => setKwh(e.target.value)} className={field} />
          </label>
        </div>
        <PlacePicker
          label="Start place"
          lat={startLat}
          lon={startLon}
          onChange={(la, lo) => { setStartLat(la); setStartLon(lo); }}
        />
        <PlacePicker
          label="Destination place"
          lat={endLat}
          lon={endLon}
          onChange={(la, lo) => { setEndLat(la); setEndLon(lo); }}
        />
        <p className="text-[10px] text-iv-muted">
          The original values are kept in the trip&apos;s history. Automatic syncs will not change an edited trip.
        </p>
        <p className="text-[10px] text-iv-muted">
          Correcting a place improves the endpoint label and position. It does not turn a dashed direct line into a
          recorded route.
        </p>
        {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded-lg text-xs text-iv-muted hover:text-iv-text">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={busy}
            className="px-3 py-2 rounded-lg text-xs font-semibold bg-iv-cyan/20 text-iv-cyan hover:bg-iv-cyan/30 disabled:opacity-50 flex items-center gap-2"
          >
            {busy && <Loader2 size={12} className="animate-spin" />} Save
          </button>
        </div>
      </div>
    </Shell>
  );
}

// --- Create (fill a gap) -------------------------------------------------------------------

/**
 * Fill a gap between two recorded trips with one user-confirmed trip (#298). The suggestion comes
 * from the neighbours (start = previous trip's end, end = next trip's start, distance = odometer
 * delta when known); the user confirms or edits every field before saving. The created trip has no
 * position samples, so it stays a dashed direct line — this never fabricates a recorded route.
 */
export function TripCreateDialog({
  vehicleId,
  gap,
  onClose,
  onDone,
}: {
  vehicleId: string;
  gap: TripGap;
  onClose: () => void;
  onDone: () => void;
}) {
  // datetime-local is minute-precision, so the gap boundaries (which carry seconds/micros) must be
  // sent VERBATIM when the field is untouched — reformatting an untouched start to :00 would land it
  // before prev.end_date and overlap the neighbour (409). Same pattern as the edit dialog.
  const initialStart = toLocalInput(gap.start_date);
  const initialEnd = toLocalInput(gap.end_date);
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [km, setKm] = useState(gap.distance_km != null ? String(gap.distance_km) : "");
  const [kwh, setKwh] = useState("");
  const [startLat, setStartLat] = useState<number | null>(gap.start_lat);
  const [startLon, setStartLon] = useState<number | null>(gap.start_lon);
  const [endLat, setEndLat] = useState<number | null>(gap.end_lat);
  const [endLon, setEndLon] = useState<number | null>(gap.end_lon);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const distance = Number(km.replace(",", "."));
    if (km.trim() === "" || !Number.isFinite(distance) || distance <= 0) {
      setError("Enter the trip distance in km (greater than zero).");
      return;
    }
    // Keep the gap's exact boundary (full precision) while the field is untouched; only reparse the
    // minute-precision input when the user actually changed it. A cleared input is an Invalid Date,
    // whose comparisons are all false and whose toISOString() would throw outside the try/catch.
    const startIso = start === initialStart ? gap.start_date : isoFromLocal(start);
    const endIso = end === initialEnd ? gap.end_date : isoFromLocal(end);
    if (startIso == null || endIso == null) {
      setError("Enter a start and end time.");
      return;
    }
    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      setError("The trip must end after it starts.");
      return;
    }
    // Energy is optional, but a value that is typed must be a positive number — never silently
    // dropped (e.g. a comma decimal), and never stored as 0 (unknown energy stays omitted/NULL).
    let energy: number | undefined;
    if (kwh.trim() !== "") {
      energy = Number(kwh.replace(",", "."));
      if (!Number.isFinite(energy) || energy <= 0) {
        setError("Energy used must be a positive number, or leave it blank.");
        return;
      }
    }
    const body: {
      start_date: string;
      end_date: string;
      distance_km: number;
      kwh_consumed?: number;
      start_lat?: number;
      start_lon?: number;
      end_lat?: number;
      end_lon?: number;
    } = {
      start_date: startIso,
      end_date: endIso,
      distance_km: distance,
    };
    if (energy !== undefined) body.kwh_consumed = energy;
    // Coordinates move as a pair; only send an end when both axes are set.
    if (startLat != null && startLon != null) { body.start_lat = startLat; body.start_lon = startLon; }
    if (endLat != null && endLon != null) { body.end_lat = endLat; body.end_lon = endLon; }
    setBusy(true);
    setError(null);
    try {
      await api.createTrip(vehicleId, body);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the trip.");
      setBusy(false);
    }
  };

  const field = "w-full rounded-lg bg-iv-surface/60 border border-iv-border/60 px-3 py-2 text-sm text-iv-text";
  return (
    <Shell title="Add missing trip" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-[10px] text-iv-muted">
          Suggested from the trips before and after the gap. Confirm or edit every field. This adds a
          dashed direct line between the two places — it does not record the actual road route.
        </p>
        <label className="block text-[11px] text-iv-muted">
          Start
          <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className={field} />
        </label>
        <label className="block text-[11px] text-iv-muted">
          End
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} className={field} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-[11px] text-iv-muted">
            Distance (km){gap.distance_from_odometer ? " · from odometer" : ""}
            <input inputMode="decimal" value={km} onChange={(e) => setKm(e.target.value)} className={field} />
          </label>
          <label className="block text-[11px] text-iv-muted">
            Energy used (kWh)
            <input inputMode="decimal" value={kwh} onChange={(e) => setKwh(e.target.value)} className={field} />
          </label>
        </div>
        <PlacePicker
          label="Start place"
          lat={startLat}
          lon={startLon}
          onChange={(la, lo) => { setStartLat(la); setStartLon(lo); }}
        />
        <PlacePicker
          label="Destination place"
          lat={endLat}
          lon={endLon}
          onChange={(la, lo) => { setEndLat(la); setEndLon(lo); }}
        />
        {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded-lg text-xs text-iv-muted hover:text-iv-text">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={busy}
            className="px-3 py-2 rounded-lg text-xs font-semibold bg-iv-cyan/20 text-iv-cyan hover:bg-iv-cyan/30 disabled:opacity-50 flex items-center gap-2"
          >
            {busy && <Loader2 size={12} className="animate-spin" />} Add trip
          </button>
        </div>
      </div>
    </Shell>
  );
}

// --- Delete --------------------------------------------------------------------------------

export function TripDeleteDialog({
  vehicleId,
  trip,
  onClose,
  onDone,
}: {
  vehicleId: string;
  trip: EditableTrip;
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteTrip(vehicleId, trip.trip_id);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the trip.");
      setBusy(false);
    }
  };

  return (
    <Shell title="Delete trip?" onClose={onClose}>
      <p className="text-xs text-iv-muted mb-4">
        {format(parseISO(trip.start_time), "MMM d, HH:mm")} · {trip.distance_km} km. The trip is removed from your
        history and statistics, and the MyŠkoda sync will not bring it back. This cannot be undone.
      </p>
      {error && <p role="alert" className="text-xs text-red-400 mb-3">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-3 py-2 rounded-lg text-xs text-iv-muted hover:text-iv-text">
          Cancel
        </button>
        <button
          type="button"
          onClick={remove}
          disabled={busy}
          className="px-3 py-2 rounded-lg text-xs font-semibold bg-red-500/20 text-red-400 hover:bg-red-500/30 disabled:opacity-50 flex items-center gap-2"
        >
          {busy && <Loader2 size={12} className="animate-spin" />} Delete
        </button>
      </div>
    </Shell>
  );
}
