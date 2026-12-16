"""Repair trip distances from the odometer series.

Skoda's odometer value often lags the moving state, so a trip can close with
start_odometer == end_odometer (distance 0) while a later reading shows the km.
`reconcile_zero_distance_trips` attributes that distance to the trip it belongs
to; `find_uncovered_gaps` reports odometer increments no trip accounts for.
Original telemetry rows are never modified; only trips are.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.telemetry import (
    BatteryLevel, ChargingCurve, ChargingState, ConnectionState, DeletedTrip, OdometerReading, Trip,
)
from app.models.vehicle import UserVehicle

# How long after a trip closes a late odometer update may still belong to it.
ODOMETER_LAG_GRACE = timedelta(minutes=90)
MAX_TRIP_KM = 300.0   # larger jumps are not one drive; leave for manual review
MIN_GAP_KM = 1.0
# Unseen movement is rebuilt automatically once the odometer lag and the trip opening have had
# their chance (3 h, like the phantom purge) and only for the recent past: older gaps are
# sparse-polling history and stay a manual, per-vehicle backfill decision (#247).
RECONSTRUCT_MIN_AGE = timedelta(hours=3)
RECONSTRUCT_MAX_AGE = timedelta(days=2)
# A SoC observation older than this says nothing about the instant asked for.
SOC_LOOKUP_WINDOW = timedelta(hours=2)
SOC_BOUND_TOLERANCE = timedelta(minutes=5)   # a level counts as "at" a reading only from the same poll cycle
DEFAULT_CAPACITY_KWH = 77.0


async def soc_at(
    session: AsyncSession, vehicle_id: UUID, at: datetime, *, window: timedelta = SOC_LOOKUP_WINDOW
) -> int | None:
    """The last immutable SoC observation at or before `at`, or None when there is none within `window`."""
    return (await session.execute(
        select(BatteryLevel.soc_pct).where(
            BatteryLevel.user_vehicle_id == vehicle_id,
            BatteryLevel.captured_at <= at,
            BatteryLevel.captured_at >= at - window,
        ).order_by(BatteryLevel.captured_at.desc()).limit(1)
    )).scalar_one_or_none()


@dataclass
class TripFix:
    trip_id: int
    start_date: datetime
    old_distance: float | None
    new_end_odometer: float
    new_distance: float


@dataclass
class Gap:
    start: datetime
    end: datetime
    start_odometer: float
    end_odometer: float

    @property
    def km(self) -> float:
        return self.end_odometer - self.start_odometer


async def reconcile_zero_distance_trips(
    session: AsyncSession,
    vehicle_id: UUID,
    *,
    since: datetime | None = None,
    until: datetime | None = None,
    apply: bool = False,
) -> list[TripFix]:
    q = select(Trip).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.end_date.is_not(None),
        (Trip.distance_km.is_(None)) | (Trip.distance_km == 0),
        Trip.start_odometer.is_not(None),
        Trip.manually_edited.is_(False),   # a user's correction is final
    ).order_by(Trip.start_date)
    if since:
        q = q.where(Trip.start_date >= since)
    if until:
        q = q.where(Trip.start_date <= until)
    candidates = list((await session.execute(q)).scalars())

    fixes: list[TripFix] = []
    for trip in candidates:
        nxt = (await session.execute(
            select(Trip).where(Trip.user_vehicle_id == vehicle_id, Trip.start_date > trip.start_date)
            .order_by(Trip.start_date).limit(1)
        )).scalar_one_or_none()
        bound = trip.end_date + ODOMETER_LAG_GRACE
        if nxt is not None and nxt.start_date < bound:
            bound = nxt.start_date
        last = (await session.execute(
            select(OdometerReading.mileage_in_km)
            .where(
                OdometerReading.user_vehicle_id == vehicle_id,
                OdometerReading.captured_at >= trip.start_date,
                OdometerReading.captured_at < bound,
            )
            .order_by(OdometerReading.captured_at.desc()).limit(1)
        )).scalar_one_or_none()
        if last is None:
            continue
        dist = float(last) - float(trip.start_odometer)
        if not (0 < dist <= MAX_TRIP_KM):
            continue
        fixes.append(TripFix(trip.id, trip.start_date, trip.distance_km, float(last), dist))
        if apply:
            trip.end_odometer = float(last)
            trip.distance_km = dist
            trip.data_quality = trip.data_quality or "estimated_end"
            # A following trip that started from the same stale odometer would
            # double-count this distance: start it where this one ended.
            if (
                nxt is not None and not nxt.manually_edited and nxt.start_odometer is not None
                and nxt.start_odometer < last
                and (nxt.end_odometer is None or nxt.end_odometer >= last)
            ):
                nxt.start_odometer = float(last)
                if nxt.end_odometer is not None:
                    nxt.distance_km = float(nxt.end_odometer) - float(last)
                nxt.data_quality = nxt.data_quality or "estimated_start"
    if apply and fixes:
        await session.flush()
    return fixes


def uncovered_parts(a: float, b: float, ranges: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """The parts of the odometer interval (a, b) that no trip's (lo, hi) range accounts for. A trip that
    only overlaps a corner of the interval leaves the rest uncovered; it does not hide the whole increment."""
    parts: list[tuple[float, float]] = []
    cursor = a
    for lo, hi in sorted(ranges):
        if hi <= cursor or lo >= b:
            continue
        if lo > cursor:
            parts.append((cursor, lo))
        cursor = max(cursor, hi)
        if cursor >= b:
            break
    if cursor < b:
        parts.append((cursor, b))
    return parts


async def find_uncovered_gaps(
    session: AsyncSession,
    vehicle_id: UUID,
    *,
    since: datetime | None = None,
) -> list[Gap]:
    """Odometer increases between consecutive readings, minus the parts that a trip's odometer range covers."""
    rq = select(OdometerReading.captured_at, OdometerReading.mileage_in_km).where(
        OdometerReading.user_vehicle_id == vehicle_id
    ).order_by(OdometerReading.captured_at)
    tq = select(Trip.start_odometer, Trip.end_odometer).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.start_odometer.is_not(None), Trip.end_odometer.is_not(None),
    )
    if since:
        rq = rq.where(OdometerReading.captured_at >= since)
        tq = tq.where(Trip.start_date >= since - timedelta(days=1))
    readings = (await session.execute(rq)).all()
    ranges = sorted((float(a), float(b)) for a, b in (await session.execute(tq)).all())
    # Deleted and user-edited trips are loaded with no date window (an edit can move a trip far
    # in time): a trip the user deleted is not a gap to refill, and a period the user corrected
    # by hand is not ours to fill in either, whatever its odometer span says now.
    tombstones = (await session.execute(
        select(DeletedTrip.start_date, DeletedTrip.end_date, DeletedTrip.start_odometer, DeletedTrip.end_odometer)
        .where(DeletedTrip.user_vehicle_id == vehicle_id)
    )).all()
    ranges += [(float(a), float(b)) for _, _, a, b in tombstones if a is not None and b is not None]
    ranges.sort()
    edited = (await session.execute(
        select(Trip.start_date, Trip.end_date).where(Trip.user_vehicle_id == vehicle_id, Trip.manually_edited.is_(True))
    )).all()
    protected = [(s, e) for s, e, _, _ in tombstones] + [(s, e) for s, e in edited]

    def _user_decided(t0: datetime, t1: datetime) -> bool:
        # A tombstone or edit without an end (an open trip the user deleted or edited) covers its own
        # moment only; open-ended would silence reconstruction for the vehicle forever (review of #258).
        return any(s <= t1 and (e if e is not None else s) >= t0 for s, e in protected)

    gaps: list[Gap] = []
    for (t0, o0), (t1, o1) in zip(readings, readings[1:]):
        if _user_decided(t0, t1):
            continue
        for lo, hi in uncovered_parts(float(o0), float(o1), ranges):
            if hi - lo >= MIN_GAP_KM:
                gaps.append(Gap(t0, t1, lo, hi))
    return gaps


async def create_reconstructed_trips(
    session: AsyncSession, vehicle_id: UUID, gaps: list[Gap], *, capacity_kwh: float | None = None
) -> int:
    """Insert one clearly-labelled trip per gap: no GPS, times = the surrounding odometer readings,
    SoC = the immutable observations at those times, energy only when both levels are known and differ."""
    n = 0
    if capacity_kwh is None:
        capacity_kwh = (await session.execute(
            select(UserVehicle.battery_capacity_kwh).where(UserVehicle.id == vehicle_id)
        )).scalar_one_or_none() or DEFAULT_CAPACITY_KWH
    for g in gaps:
        if g.km > MAX_TRIP_KM:
            continue
        exists = (await session.execute(
            select(Trip.id).where(Trip.user_vehicle_id == vehicle_id, Trip.start_date == g.start).limit(1)
        )).first()
        if exists:
            continue
        start_soc = await soc_at(session, vehicle_id, g.start)
        end_soc = await soc_at(session, vehicle_id, g.end)
        # Energy only from levels observed with the bounding readings themselves (same poll, so within
        # a few minutes), and never when a charging band touches the gap: a hidden top-up would turn
        # "80 -> 75 %" into 3.9 kWh for a drive that used 15 (review of #258). The row keeps its SoC
        # values and its label either way.
        kwh = None
        exact_start = await soc_at(session, vehicle_id, g.start, window=SOC_BOUND_TOLERANCE)
        exact_end = await soc_at(session, vehicle_id, g.end, window=SOC_BOUND_TOLERANCE)
        # CONNECT_CABLE means plugged in and NOT charging (the idle state nearly every trip starts in);
        # a charge inside the gap is a CHARGING band touching it, a band of any state that carries
        # power (production shows a few CHARGING_INTERRUPTED bands with power), a per-poll charging
        # curve point with power, or a rise in the immutable levels observed inside the gap.
        charged_inside = (await session.execute(
            select(ChargingState.id).where(
                ChargingState.user_vehicle_id == vehicle_id,
                ChargingState.first_date <= g.end, ChargingState.last_date >= g.start,
                (ChargingState.state == "CHARGING") | (ChargingState.charge_power_kw > 0),
            ).limit(1)
        )).first() is not None
        if not charged_inside:
            # Per-poll charging curve points (Login path) keep the power the compacted band loses.
            charged_inside = (await session.execute(
                select(ChargingCurve.id).where(
                    ChargingCurve.user_vehicle_id == vehicle_id, ChargingCurve.power_kw > 0,
                    ChargingCurve.captured_at >= g.start, ChargingCurve.captured_at <= g.end,
                ).limit(1)
            )).first() is not None
        if not charged_inside:
            inside = (await session.execute(
                select(BatteryLevel.soc_pct).where(
                    BatteryLevel.user_vehicle_id == vehicle_id,
                    BatteryLevel.captured_at >= g.start, BatteryLevel.captured_at <= g.end,
                ).order_by(BatteryLevel.captured_at)
            )).scalars().all()
            charged_inside = any(b > a for a, b in zip(inside, inside[1:]))
        if (exact_start is not None and exact_end is not None and exact_start > exact_end and not charged_inside):
            kwh = (exact_start - exact_end) / 100.0 * float(capacity_kwh)
        session.add(Trip(
            user_vehicle_id=vehicle_id, start_date=g.start, end_date=g.end,
            start_odometer=g.start_odometer, end_odometer=g.end_odometer,
            distance_km=g.km, start_soc=start_soc, end_soc=end_soc, kwh_consumed=kwh,
            data_quality="reconstructed",
        ))
        n += 1
    if n:
        await session.flush()
    return n


async def reconstruct_unseen_movement(session: AsyncSession, vehicle_id: UUID, *, now: datetime) -> int:
    """Live-pass reconstruction for one vehicle (#247): odometer movement no poll saw, between
    RECONSTRUCT_MIN_AGE and RECONSTRUCT_MAX_AGE old, becomes a `reconstructed` trip. Idempotent;
    never a fleet-wide sweep (the caller runs it for the vehicle it just polled)."""
    # While a trip is open its readings are not covered yet (end_odometer is NULL); a drive longer
    # than RECONSTRUCT_MIN_AGE would otherwise be rebuilt a second time (review of #258).
    open_trip = (await session.execute(
        select(Trip.id).where(Trip.user_vehicle_id == vehicle_id, Trip.end_date.is_(None)).limit(1)
    )).first()
    if open_trip is not None:
        return 0
    gaps = await find_uncovered_gaps(session, vehicle_id, since=now - RECONSTRUCT_MAX_AGE)
    ripe = [g for g in gaps if g.end <= now - RECONSTRUCT_MIN_AGE]
    return await create_reconstructed_trips(session, vehicle_id, ripe)


PHANTOM_MAX_MINUTES = 15


async def find_phantom_trips(
    session: AsyncSession, vehicle_id: UUID, *, since: datetime | None = None
) -> list[Trip]:
    """Closed trips with 0 km, <= 15 min and no odometer rise in their window.

    Call `reconcile_zero_distance_trips(apply=True)` first: it rescues trips whose
    distance only showed up in a later odometer reading. What remains is a single-poll
    "moving" flicker or a sub-1 km move (odometer is whole km) with no distance to report.
    """
    q = select(Trip).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.end_date.is_not(None),
        Trip.distance_km == 0,
        Trip.start_odometer.is_not(None),
        Trip.end_odometer == Trip.start_odometer,
        Trip.manually_edited.is_(False),
    ).order_by(Trip.start_date)
    if since:
        q = q.where(Trip.start_date >= since)
    out: list[Trip] = []
    for trip in (await session.execute(q)).scalars():
        # A trip anchored at the last parked poll (estimated_start) began before anyone saw it move;
        # the flicker rule measures from the first moving poll, not from that anchor.
        seen_moving = (await session.execute(
            select(ConnectionState.captured_at).where(
                ConnectionState.user_vehicle_id == vehicle_id,
                ConnectionState.captured_at >= trip.start_date,
                ConnectionState.captured_at <= trip.end_date,
                (ConnectionState.in_motion.is_(True)) | (ConnectionState.ignition_on.is_(True)),
            ).order_by(ConnectionState.captured_at).limit(1)
        )).scalar_one_or_none()
        if trip.end_date - (seen_moving or trip.start_date) > timedelta(minutes=PHANTOM_MAX_MINUTES):
            continue
        rose = (await session.execute(
            select(OdometerReading.id).where(
                OdometerReading.user_vehicle_id == vehicle_id,
                OdometerReading.captured_at >= trip.start_date,
                OdometerReading.captured_at <= trip.end_date + ODOMETER_LAG_GRACE,
                OdometerReading.mileage_in_km > trip.start_odometer,
            ).limit(1)
        )).first()
        if rose is None:
            out.append(trip)
    return out
