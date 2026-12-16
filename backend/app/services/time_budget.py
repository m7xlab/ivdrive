"""Movement time budget and place stays, computed poll by poll.

`vehicle_states` PARKED/DRIVING/IGNITION_ON rows are duration bands that the collector closes
whenever the next poll is more than `max(3 x active_interval, 300 s)` later. A parked car is
polled every 15-30 min, so nearly every parked band is one poll long and the sums are nonsense
(20 h parked in a 720 h window). This module walks the raw polls instead:

* each interval from one `connection_states` poll to the next is attributed to the *earlier*
  poll's state: charging > driving (in_motion) > ignition (ignition_on, not moving) > offline
  (is_online = false) > parked;
* "charging" means a `charging_states` row that `analytics.is_actively_charging` accepts covers
  the poll;
* an interval longer than the cap `max(2 x parked_interval_seconds, 3600)` is **no data**
  (`unknown_seconds`), never parked;
* the budget is clamped to the window; total = window length; `coverage_pct` = observed / total.

Stays (for Top Places) come from the same polls: consecutive non-moving polls at one place
(a geofence within radius + 50 m, else a 4-decimal lat/lon grid cell) form one stay, tolerant to
silences up to the same cap; a stay ends at the first moving poll.
"""

from __future__ import annotations

import math
import uuid
from bisect import bisect_right
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Sequence

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.geofence import Geofence
from app.models.telemetry import ChargingState, ConnectionState, VehiclePosition
from app.models.vehicle import UserVehicle
from app.services.analytics import is_actively_charging

MIN_CAP_SECONDS = 3600
GEOFENCE_SLACK_M = 50.0
GRID_DECIMALS = 4
UNKNOWN_PLACE = "Unknown Location"

STATE_KEYS = ("parked", "driving", "charging", "ignition", "offline", "unknown")


def gap_cap_seconds(parked_interval_seconds: int | None) -> int:
    """Longest poll-to-poll silence still attributed to the earlier poll's state."""
    return max(2 * int(parked_interval_seconds or 0), MIN_CAP_SECONDS)


def _utc(ts: datetime) -> datetime:
    return ts if ts.tzinfo is not None else ts.replace(tzinfo=timezone.utc)


# ── samples ────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class PollSample:
    ts: datetime
    is_online: bool | None
    in_motion: bool | None
    ignition_on: bool | None


@dataclass(frozen=True)
class ChargeSpan:
    first: datetime
    last: datetime
    state: str | None
    power_kw: float | None


@dataclass(frozen=True)
class PositionSample:
    ts: datetime
    lat: float
    lon: float


@dataclass(frozen=True)
class GeofenceRef:
    id: uuid.UUID
    name: str
    address: str | None
    latitude: float
    longitude: float
    radius_meters: float


# ── time budget ────────────────────────────────────────────────────────────────


@dataclass
class TimeBudget:
    window_from: datetime
    window_to: datetime
    parked: float = 0.0
    driving: float = 0.0
    charging: float = 0.0
    ignition: float = 0.0
    offline: float = 0.0
    unknown: float = 0.0

    @property
    def window_seconds(self) -> float:
        return max(0.0, (self.window_to - self.window_from).total_seconds())

    @property
    def observed_seconds(self) -> float:
        return max(0.0, self.window_seconds - self.unknown)

    @property
    def coverage_pct(self) -> float:
        w = self.window_seconds
        return round(self.observed_seconds / w * 100.0, 1) if w > 0 else 0.0

    def add(self, state: str, seconds: float) -> None:
        setattr(self, state, getattr(self, state) + seconds)

    def as_dict(self) -> dict:
        window = round(self.window_seconds)
        return {
            "parked_seconds": round(self.parked),
            "driving_seconds": round(self.driving),
            "charging_seconds": round(self.charging),
            "ignition_seconds": round(self.ignition),
            "offline_seconds": round(self.offline),
            "unknown_seconds": round(self.unknown),
            # total is the window, not the sum of what happened to be recorded
            "total_seconds": window,
            "window_seconds": window,
            "coverage_pct": self.coverage_pct,
        }


def _active_intervals(spans: Sequence[ChargeSpan]) -> tuple[list[datetime], list[datetime]]:
    """Union of actively-charging spans as two parallel sorted lists (starts, ends)."""
    pairs = sorted((_utc(s.first), _utc(s.last)) for s in spans if is_actively_charging(s.state, s.power_kw))
    starts: list[datetime] = []
    ends: list[datetime] = []
    for a, b in pairs:
        if ends and a <= ends[-1]:
            ends[-1] = max(ends[-1], b)
        else:
            starts.append(a)
            ends.append(b)
    return starts, ends


def _is_charging_at(ts: datetime, starts: list[datetime], ends: list[datetime]) -> bool:
    i = bisect_right(starts, ts) - 1
    return i >= 0 and ts <= ends[i]


def classify(poll: PollSample, charging: bool) -> str:
    """State of the interval that starts at `poll`. Both motion flags NULL (the collector stores an
    omitted motion block as unknown since v1.4.3) is unknown, not parked: it is not observed data."""
    if charging:
        return "charging"
    if poll.in_motion:
        return "driving"
    if poll.ignition_on:
        return "ignition"
    if poll.is_online is False:
        return "offline"
    if poll.in_motion is None and poll.ignition_on is None:
        return "unknown"
    return "parked"


def compute_time_budget(
    polls: Sequence[PollSample],
    charge_spans: Sequence[ChargeSpan],
    window_from: datetime,
    window_to: datetime,
    *,
    cap_seconds: int,
) -> TimeBudget:
    """Pure budget over [window_from, window_to]. `polls` may include one poll before the window
    (it owns the lead-in) and must be sorted by time."""
    window_from, window_to = _utc(window_from), _utc(window_to)
    budget = TimeBudget(window_from, window_to)
    if window_to <= window_from:
        return budget
    starts, ends = _active_intervals(charge_spans)
    polls = sorted((PollSample(_utc(p.ts), p.is_online, p.in_motion, p.ignition_on) for p in polls), key=lambda p: p.ts)
    if not polls:
        budget.unknown = budget.window_seconds
        return budget

    def attribute(prev: PollSample, next_ts: datetime) -> None:
        start, end = max(prev.ts, window_from), min(next_ts, window_to)
        if end <= start:
            return
        raw_gap = (next_ts - prev.ts).total_seconds()
        state = "unknown" if raw_gap > cap_seconds else classify(prev, _is_charging_at(prev.ts, starts, ends))
        budget.add(state, (end - start).total_seconds())

    if polls[0].ts > window_from:  # nothing observed before the first poll
        budget.unknown += (min(polls[0].ts, window_to) - window_from).total_seconds()
    for prev, nxt in zip(polls, polls[1:]):
        attribute(prev, nxt.ts)
    attribute(polls[-1], window_to)  # tail: the last poll's state holds until the window end, within the cap
    return budget


# ── stays ──────────────────────────────────────────────────────────────────────


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dlat, dlon = math.radians(lat2 - lat1), math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlon / 2) ** 2
    return r * 2 * math.asin(math.sqrt(a))


def match_geofence(lat: float, lon: float, geofences: Sequence[GeofenceRef]) -> GeofenceRef | None:
    """Nearest geofence whose radius + 50 m covers the point (same rule as v_place_stay_durations)."""
    best, best_d = None, 0.0
    for g in geofences:
        d = haversine_m(lat, lon, g.latitude, g.longitude)
        if d <= g.radius_meters + GEOFENCE_SLACK_M and (best is None or d < best_d):
            best, best_d = g, d
    return best


def place_key(lat: float, lon: float, geofence: GeofenceRef | None) -> tuple:
    if geofence is not None:
        return ("geofence", geofence.id)
    return ("cell", round(lat, GRID_DECIMALS), round(lon, GRID_DECIMALS))


@dataclass
class Stay:
    start: datetime
    end: datetime
    poll_count: int
    latitude: float
    longitude: float
    key: tuple
    geofence_id: uuid.UUID | None = None
    geofence_name: str | None = None
    geofence_address: str | None = None
    last_poll_ts: datetime | None = None

    @property
    def duration_seconds(self) -> float:
        return max(0.0, (self.end - self.start).total_seconds())


def build_stays(
    polls: Sequence[PollSample],
    positions: Sequence[PositionSample],
    geofences: Sequence[GeofenceRef],
    window_from: datetime,
    window_to: datetime,
    *,
    cap_seconds: int,
) -> list[Stay]:
    """Stays from consecutive non-moving polls at one place, clamped to the window.

    A poll is placed at the latest position captured at or before it (the collector writes the
    position in the same cycle; parked cycles that write no position keep the last one).
    """
    window_from, window_to = _utc(window_from), _utc(window_to)
    polls = sorted((PollSample(_utc(p.ts), p.is_online, p.in_motion, p.ignition_on) for p in polls), key=lambda p: p.ts)
    positions = sorted((PositionSample(_utc(p.ts), p.lat, p.lon) for p in positions), key=lambda p: p.ts)
    stays: list[Stay] = []
    current: Stay | None = None
    matched: dict[tuple[float, float], GeofenceRef | None] = {}
    pos_i = 0
    pos: PositionSample | None = None

    def close(end: datetime) -> None:
        nonlocal current
        if current is None:
            return
        start, stop = max(current.start, window_from), min(end, window_to)
        if stop > start:
            current.start, current.end = start, stop
            stays.append(current)
        current = None

    def within_cap(ts: datetime) -> bool:
        assert current is not None and current.last_poll_ts is not None
        return (ts - current.last_poll_ts).total_seconds() <= cap_seconds

    def presumed_end(bound: datetime) -> datetime:
        """End of a stay whose next poll is beyond the cap (or missing): the car was there at its last
        poll and is presumed to have stayed up to half a cap longer, never past `bound`. Closing at the
        last poll itself erased every single-poll stay (a 30-60 min stop is typically one poll)."""
        assert current is not None and current.last_poll_ts is not None
        return min(current.last_poll_ts + timedelta(seconds=cap_seconds / 2), bound)

    for p in polls:
        while pos_i < len(positions) and positions[pos_i].ts <= p.ts:
            pos = positions[pos_i]
            pos_i += 1
        if p.in_motion:
            if current is not None:
                # The car left between its last parked poll and this moving poll (the first poll after
                # a departure is often already a moving one); the midpoint is the same split as for a
                # poll at another place, so a parked interval of driving is not credited to the place.
                close(current.last_poll_ts + (p.ts - current.last_poll_ts) / 2 if within_cap(p.ts) else presumed_end(p.ts))
            continue
        if pos is None:
            continue  # cannot place this poll
        cell = (round(pos.lat, 4), round(pos.lon, 4))
        if cell not in matched:          # one haversine pass per ~11 m cell, not per poll
            matched[cell] = match_geofence(pos.lat, pos.lon, geofences)
        gf = matched[cell]
        key = place_key(pos.lat, pos.lon, gf)
        if current is not None and current.key == key and within_cap(p.ts):
            current.poll_count += 1
            current.last_poll_ts = p.ts
            continue
        if current is not None:
            # Another place within the cap: the car left somewhere between its last poll there and this
            # poll; the midpoint is the honest split (extending to this poll credited the whole drive to
            # the old place; cutting at the last poll erased every single-poll stay). Over the cap: half
            # a cap of presumed presence after the last poll, never past this poll.
            close(current.last_poll_ts + (p.ts - current.last_poll_ts) / 2 if within_cap(p.ts) else presumed_end(p.ts))
        current = Stay(  # a geofence stay sits at the geofence centre, an unknown one at the poll position
            start=p.ts, end=p.ts, poll_count=1, key=key,
            latitude=gf.latitude if gf else pos.lat, longitude=gf.longitude if gf else pos.lon,
            geofence_id=gf.id if gf else None, geofence_name=gf.name if gf else None,
            geofence_address=gf.address if gf else None, last_poll_ts=p.ts,
        )
    if current is not None:
        close(window_to if within_cap(window_to) else presumed_end(window_to))
    return stays


@dataclass
class PlaceTotals:
    key: tuple
    geofence_id: uuid.UUID | None
    place_name: str
    geofence_address: str | None
    latitude: float
    longitude: float
    total_seconds: int
    stay_count: int
    is_unknown_location: bool


def aggregate_places(stays: Sequence[Stay]) -> list[PlaceTotals]:
    """Group stays by place: geofences at their centre, unknown places at the grid cell. Longest first."""
    out: dict[tuple, PlaceTotals] = {}
    for s in stays:
        if s.key not in out:
            if s.geofence_id is not None:
                out[s.key] = PlaceTotals(s.key, s.geofence_id, s.geofence_name or UNKNOWN_PLACE, s.geofence_address,
                                         s.latitude, s.longitude, 0, 0, False)
            else:
                out[s.key] = PlaceTotals(s.key, None, UNKNOWN_PLACE, None, s.key[1], s.key[2], 0, 0, True)
        out[s.key].total_seconds += round(s.duration_seconds)
        out[s.key].stay_count += 1
    return sorted(out.values(), key=lambda p: p.total_seconds, reverse=True)


# ── loaders ────────────────────────────────────────────────────────────────────


async def first_poll_at(db: AsyncSession, vehicle_id: uuid.UUID) -> datetime | None:
    ts = (await db.execute(
        select(func.min(ConnectionState.captured_at)).where(ConnectionState.user_vehicle_id == vehicle_id)
    )).scalar_one_or_none()
    return _utc(ts) if ts else None


async def load_polls(db: AsyncSession, vehicle_id: uuid.UUID, window_from: datetime, window_to: datetime) -> list[PollSample]:
    """Polls inside the window plus the last one before it (it owns the lead-in interval)."""
    cols = (ConnectionState.captured_at, ConnectionState.is_online, ConnectionState.in_motion, ConnectionState.ignition_on)
    before = (await db.execute(
        select(*cols).where(ConnectionState.user_vehicle_id == vehicle_id, ConnectionState.captured_at < window_from)
        .order_by(ConnectionState.captured_at.desc()).limit(1)
    )).all()
    inside = (await db.execute(
        select(*cols).where(
            ConnectionState.user_vehicle_id == vehicle_id,
            ConnectionState.captured_at >= window_from,
            ConnectionState.captured_at <= window_to,
        ).order_by(ConnectionState.captured_at)
    )).all()
    return [PollSample(_utc(r[0]), r[1], r[2], r[3]) for r in (*before, *inside)]


async def load_charge_spans(db: AsyncSession, vehicle_id: uuid.UUID, earliest: datetime, window_to: datetime) -> list[ChargeSpan]:
    rows = (await db.execute(
        select(ChargingState.first_date, ChargingState.last_date, ChargingState.state, ChargingState.charge_power_kw)
        .where(
            ChargingState.user_vehicle_id == vehicle_id,
            ChargingState.last_date >= earliest,
            ChargingState.first_date <= window_to,
        )
    )).all()
    return [ChargeSpan(r[0], r[1], r[2], r[3]) for r in rows]


async def load_positions(db: AsyncSession, vehicle_id: uuid.UUID, earliest: datetime, window_to: datetime) -> list[PositionSample]:
    cols = (VehiclePosition.captured_at, VehiclePosition.latitude, VehiclePosition.longitude)
    before = (await db.execute(
        select(*cols).where(VehiclePosition.user_vehicle_id == vehicle_id, VehiclePosition.captured_at < earliest)
        .order_by(VehiclePosition.captured_at.desc()).limit(1)
    )).all()
    inside = (await db.execute(
        select(*cols).where(
            VehiclePosition.user_vehicle_id == vehicle_id,
            VehiclePosition.captured_at >= earliest,
            VehiclePosition.captured_at <= window_to,
        ).order_by(VehiclePosition.captured_at)
    )).all()
    # A position row without a fix (NULL coordinates) cannot place a poll; skip it, never crash.
    return [PositionSample(_utc(r[0]), float(r[1]), float(r[2])) for r in (*before, *inside)
            if r[1] is not None and r[2] is not None]


async def load_geofences(db: AsyncSession, user_id: uuid.UUID) -> list[GeofenceRef]:
    rows = (await db.execute(select(Geofence).where(Geofence.user_id == user_id))).scalars().all()
    return [GeofenceRef(g.id, g.name, g.address, float(g.latitude), float(g.longitude), float(g.radius_meters)) for g in rows]


async def load_time_budget(db: AsyncSession, vehicle: UserVehicle, window_from: datetime, window_to: datetime) -> TimeBudget:
    window_from, window_to = _utc(window_from), _utc(window_to)
    cap = gap_cap_seconds(vehicle.parked_interval_seconds)
    polls = await load_polls(db, vehicle.id, window_from, window_to)
    spans = await load_charge_spans(db, vehicle.id, polls[0].ts, window_to) if polls else []
    return compute_time_budget(polls, spans, window_from, window_to, cap_seconds=cap)


async def load_stays(db: AsyncSession, vehicle: UserVehicle, window_from: datetime, window_to: datetime) -> list[Stay]:
    window_from, window_to = _utc(window_from), _utc(window_to)
    cap = gap_cap_seconds(vehicle.parked_interval_seconds)
    polls = await load_polls(db, vehicle.id, window_from, window_to)
    if not polls:
        return []
    positions = await load_positions(db, vehicle.id, polls[0].ts, window_to)
    geofences = await load_geofences(db, vehicle.user_id)
    return build_stays(polls, positions, geofences, window_from, window_to, cap_seconds=cap)


async def load_top_places(
    db: AsyncSession, vehicle: UserVehicle, window_from: datetime, window_to: datetime, limit: int
) -> list[PlaceTotals]:
    stays = await load_stays(db, vehicle, window_from, window_to)
    return aggregate_places(stays)[:limit]


def window_or_default(from_date: datetime | None, to_date: datetime | None, first_poll: datetime | None) -> tuple[datetime, datetime]:
    """Default window: first poll -> now. Naive datetimes are taken as UTC."""
    now = datetime.now(timezone.utc)
    to_dt = _utc(to_date) if to_date else now
    from_dt = _utc(from_date) if from_date else (first_poll or to_dt)
    return from_dt, to_dt


__all__ = [
    "ChargeSpan", "GeofenceRef", "PlaceTotals", "PollSample", "PositionSample", "Stay", "TimeBudget",
    "aggregate_places", "build_stays", "classify", "compute_time_budget", "first_poll_at", "gap_cap_seconds",
    "load_stays", "load_time_budget", "load_top_places", "match_geofence", "place_key", "window_or_default",
]
