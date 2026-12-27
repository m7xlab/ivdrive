"""#298: detect single-trip gaps between recorded trips, and create an inferred fill trip.

The created trip must carry no position samples, so it stays a dashed/direct line and never
becomes a recorded route; it is marked inferred/manually_edited so syncs leave it alone.
"""
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import text

from app.api.v1.vehicles import create_trip, get_trip_gaps
from app.models.telemetry import Trip
from app.schemas.telemetry import TripCreate

from .test_trip_edit import _add, _owner, _stranger
from .test_trip_sync import _tr


def _f(hhmm: str, day: str = "2026-11-05") -> datetime:
    return datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=timezone.utc)


def _trc(vid, start, end, so, eo, *, s_lat, s_lon, e_lat, e_lon, day="2026-11-05") -> Trip:
    """A recorded trip with endpoint coordinates (the plain _tr helper leaves them null)."""
    t = _tr(vid, start, end, so, eo, day=day)
    t.start_lat, t.start_lon, t.end_lat, t.end_lon = s_lat, s_lon, e_lat, e_lon
    return t


async def _positions_count(sm, vehicle_id) -> int:
    async with sm() as s:
        return (await s.execute(
            text("SELECT count(*) FROM vehicle_positions WHERE user_vehicle_id = :v"),
            {"v": str(vehicle_id)},
        )).scalar_one()


# ── create ──────────────────────────────────────────────────────────────────────────────────

@pytest.mark.asyncio
async def test_create_inserts_an_inferred_trip_and_no_positions(replay_sessionmaker, vehicle_id):
    before = await _positions_count(replay_sessionmaker, vehicle_id)
    user = await _owner(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        out = await create_trip(
            vehicle_id,
            TripCreate(start_date=_f("09:00"), end_date=_f("09:20"), distance_km=4.0,
                       start_lat=47.55, start_lon=19.05, end_lat=47.56, end_lon=19.10),
            user, s,
        )
    assert out.data_quality == "inferred" and out.manually_edited is True
    assert (out.distance_km, out.start_lat, out.end_lon) == (4.0, 47.55, 19.10)
    async with replay_sessionmaker() as s:
        t = await s.get(Trip, out.id)
        assert t.edit_history[0]["changes"] == {"created": "inferred gap fill"}
    # the whole point: a gap fill never fabricates a recorded route → no position rows added
    assert await _positions_count(replay_sessionmaker, vehicle_id) == before


@pytest.mark.asyncio
async def test_create_rejects_overlap_bad_times_and_other_vehicles(replay_sessionmaker, vehicle_id):
    await _add(replay_sessionmaker, _tr(vehicle_id, "08:00", "08:30", 1000, 1010, day="2026-11-05"))
    user = await _owner(replay_sessionmaker, vehicle_id)

    async def call(body, who=user):
        async with replay_sessionmaker() as s:
            return await create_trip(vehicle_id, body, who, s)

    # overlaps the existing 08:00–08:30 trip
    with pytest.raises(HTTPException) as e:
        await call(TripCreate(start_date=_f("08:15"), end_date=_f("08:45"), distance_km=3.0))
    assert e.value.status_code == 409
    # ends before it starts / zero-length / longer than 48h
    for body in (
        TripCreate(start_date=_f("10:00"), end_date=_f("09:00"), distance_km=1.0),
        TripCreate(start_date=_f("10:00"), end_date=_f("10:00"), distance_km=1.0),
    ):
        with pytest.raises(HTTPException) as e:
            await call(body)
        assert e.value.status_code == 422
    long = TripCreate(start_date=_f("10:00"), end_date=_f("10:00", "2026-11-08"), distance_km=1.0)
    with pytest.raises(HTTPException) as e:
        await call(long)
    assert e.value.status_code == 422
    # a stranger cannot create on this vehicle
    with pytest.raises(HTTPException) as e:
        await call(TripCreate(start_date=_f("11:00"), end_date=_f("11:20"), distance_km=2.0),
                   who=await _stranger(replay_sessionmaker))
    assert e.value.status_code == 404


def test_tripcreate_validates_fields():
    for bad in (dict(start_lat=91), dict(end_lon=-181)):
        with pytest.raises(ValidationError):
            TripCreate(start_date=_f("09:00"), end_date=_f("09:20"), distance_km=1.0, **bad)
    with pytest.raises(ValidationError):  # negative distance
        TripCreate(start_date=_f("09:00"), end_date=_f("09:20"), distance_km=-1.0)
    with pytest.raises(ValidationError):  # half a point (lat without lon)
        TripCreate(start_date=_f("09:00"), end_date=_f("09:20"), distance_km=1.0, start_lat=47.5)


# ── gap detection ───────────────────────────────────────────────────────────────────────────

@pytest.mark.asyncio
async def test_gaps_finds_the_missing_trip_between_two_recorded_ones(replay_sessionmaker, vehicle_id):
    # A ends at place P (odo 1000); B starts at a different place Q (odo 1004) after a time gap.
    await _add(replay_sessionmaker, _trc(vehicle_id, "08:00", "08:20", 990, 1000,
                                         s_lat=47.50, s_lon=19.00, e_lat=47.55, e_lon=19.05))
    await _add(replay_sessionmaker, _trc(vehicle_id, "09:00", "09:30", 1004, 1020,
                                         s_lat=47.60, s_lon=19.10, e_lat=47.65, e_lon=19.15))
    user = await _owner(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        gaps = await get_trip_gaps(vehicle_id, None, None, user, s)
    assert len(gaps) == 1
    g = gaps[0]
    assert (g.start_lat, g.start_lon, g.end_lat, g.end_lon) == (47.55, 19.05, 47.60, 19.10)
    assert g.start_date == _f("08:20") and g.end_date == _f("09:00")
    assert g.distance_km == 4.0 and g.distance_from_odometer is True


@pytest.mark.asyncio
async def test_no_gap_when_trips_are_contiguous_at_the_same_place(replay_sessionmaker, vehicle_id):
    # B starts where A ended, same odometer, no time between: nothing is missing.
    await _add(replay_sessionmaker, _trc(vehicle_id, "08:00", "08:20", 990, 1000,
                                         s_lat=47.50, s_lon=19.00, e_lat=47.55, e_lon=19.05))
    await _add(replay_sessionmaker, _trc(vehicle_id, "08:20", "08:40", 1000, 1010,
                                         s_lat=47.55, s_lon=19.05, e_lat=47.60, e_lon=19.10))
    user = await _owner(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        gaps = await get_trip_gaps(vehicle_id, None, None, user, s)
    assert gaps == []


@pytest.mark.asyncio
async def test_gap_skipped_when_an_endpoint_is_unknown(replay_sessionmaker, vehicle_id):
    # A has no end coordinate, so no suggestion can be placed on the map.
    await _add(replay_sessionmaker, _trc(vehicle_id, "08:00", "08:20", 990, 1000,
                                         s_lat=47.50, s_lon=19.00, e_lat=None, e_lon=None))
    await _add(replay_sessionmaker, _trc(vehicle_id, "09:00", "09:30", 1004, 1020,
                                         s_lat=47.60, s_lon=19.10, e_lat=47.65, e_lon=19.15))
    user = await _owner(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        gaps = await get_trip_gaps(vehicle_id, None, None, user, s)
    assert gaps == []
