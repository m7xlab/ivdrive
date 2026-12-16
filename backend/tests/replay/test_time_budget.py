"""Movement time budget and stays are computed poll by poll from connection_states (plan B1/B2).

The old numbers came from `vehicle_states` duration bands that the collector closes after one
parked poll, so a 30-day window showed 20 h parked / 22 h driving. These tests replay synthetic
polls through the collector-shaped tables and check the service against the arithmetic of the
polls themselves.
"""

from __future__ import annotations

import uuid
from datetime import timedelta

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.services import time_budget as tbs
from .replay import Poll, every, replay, t

DAY = "2026-10-28"
NEXT_DAY = "2026-10-29"
HOUR = 3600

A = (47.5, 19.0)      # "home" grid cell
B = (47.6, 19.1)      # a second place


def _at(polls: list[Poll], lat: float, lon: float) -> list[Poll]:
    for p in polls:
        p.lat, p.lon = lat, lon
    return polls


def _synthetic_day() -> list[Poll]:
    """24 h: parked polls every 30 min, a 1 h drive 08:00-09:00, a 5 h silence 12:00-17:00,
    a 2 h charge 18:00-20:00. Window 00:00 -> 24:00."""
    polls: list[Poll] = []
    polls += every("00:00", "07:30", 30, odometer=1000, soc=70)
    odo = 1000
    for p in every("08:00", "08:55", 5, moving=True, soc=68):
        odo += 4
        p.odometer = odo
        polls.append(p)
    polls += every("09:00", "12:00", 30, odometer=odo, soc=60)
    # nothing between 12:00 and 17:00 -> no data, never "parked"
    polls += every("17:00", "17:30", 30, odometer=odo, soc=60)
    soc = 60
    for p in every("18:00", "19:30", 30, charge_state="CHARGING", power_kw=7.0, odometer=odo):
        p.soc = soc
        soc += 5
        polls.append(p)
    polls += every("20:00", "23:30", 30, charge_state="CONNECT_CABLE", power_kw=0.0, odometer=odo, soc=80)
    return polls


async def _vehicle(sm, vid):
    from app.models.vehicle import UserVehicle
    async with sm() as s:
        return await s.get(UserVehicle, vid)


# ── budget ─────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_synthetic_day_budget_adds_up_to_the_window(replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, _synthetic_day())
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        budget = await tbs.load_time_budget(s, vehicle, t("00:00", DAY), t("00:00", NEXT_DAY))

    d = budget.as_dict()
    assert d["window_seconds"] == 24 * HOUR
    assert d["driving_seconds"] == 1 * HOUR
    assert d["charging_seconds"] == 2 * HOUR
    assert d["ignition_seconds"] == 0 and d["offline_seconds"] == 0
    # Only observed activity is budgeted: the 16 h parked and the 5 h silence are not reported at all.
    assert d["total_seconds"] == 3 * HOUR
    assert not {"parked_seconds", "unknown_seconds", "coverage_pct"} & set(d)


@pytest.mark.asyncio
async def test_charging_interval_is_never_driving(replay_sessionmaker, vehicle_id):
    """A moving flicker while the cable is live stays a charging interval (charging > driving)."""
    polls = every("10:00", "11:00", 10, charge_state="CHARGING", power_kw=11.0, odometer=2000, soc=50)
    polls[2].moving = True   # 10:20 flicker
    polls[3].moving = True   # 10:30 flicker
    await replay(replay_sessionmaker, vehicle_id, polls)
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        budget = await tbs.load_time_budget(s, vehicle, t("10:00"), t("11:00"))
    d = budget.as_dict()
    assert d["driving_seconds"] == 0
    assert d["charging_seconds"] == 1 * HOUR
    assert d["total_seconds"] == 1 * HOUR


def test_gap_cap_drops_long_silences_and_parked_time_is_never_budgeted():
    """Unit: cap = max(2 x parked interval, 1 h); an interval over the cap is dropped, and so is parked time."""
    assert tbs.gap_cap_seconds(1800) == 3600
    assert tbs.gap_cap_seconds(3600) == 7200
    assert tbs.gap_cap_seconds(None) == 3600
    assert tbs.gap_cap_seconds(0) == 3600

    start = t("00:00")
    parked = tbs.PollSample(ts=start, is_online=True, in_motion=False, ignition_on=False)

    def budget(gap_s: int):
        polls = [parked, tbs.PollSample(ts=start + timedelta(seconds=gap_s), is_online=True,
                                        in_motion=False, ignition_on=False)]
        return tbs.compute_time_budget(polls, [], start, start + timedelta(seconds=gap_s), cap_seconds=3600).as_dict()

    # Two parked polls, at or over the cap: nothing is budgeted either way.
    assert budget(3600)["total_seconds"] == 0
    assert budget(3601)["total_seconds"] == 0

    # A driving poll followed by a silence over the cap is not an hour of driving.
    moving = tbs.PollSample(ts=start, is_online=True, in_motion=True, ignition_on=True)
    later = tbs.PollSample(ts=start + timedelta(seconds=3601), is_online=True, in_motion=False, ignition_on=False)
    d = tbs.compute_time_budget([moving, later], [], start, later.ts, cap_seconds=3600).as_dict()
    assert d["driving_seconds"] == 0 and d["total_seconds"] == 0
    d = tbs.compute_time_budget([moving, tbs.PollSample(ts=start + timedelta(seconds=3600), is_online=True,
                                                         in_motion=False, ignition_on=False)],
                                [], start, start + timedelta(seconds=3600), cap_seconds=3600).as_dict()
    assert d["driving_seconds"] == 3600

    # NULL motion flags (v1.4.3 stores an omitted motion block as NULL) are not budgeted.
    null_poll = tbs.PollSample(ts=start, is_online=True, in_motion=None, ignition_on=None)
    nxt = tbs.PollSample(ts=start + timedelta(minutes=10), is_online=True, in_motion=None, ignition_on=None)
    d = tbs.compute_time_budget([null_poll, nxt], [], start, nxt.ts, cap_seconds=3600).as_dict()
    assert d["total_seconds"] == 0 and d["driving_seconds"] == 0

    # Ignition on without motion is "ignition"; is_online=false is "offline".
    ign = tbs.PollSample(ts=start, is_online=True, in_motion=False, ignition_on=True)
    off = tbs.PollSample(ts=start + timedelta(minutes=10), is_online=False, in_motion=None, ignition_on=None)
    end = tbs.PollSample(ts=start + timedelta(minutes=20), is_online=True, in_motion=False, ignition_on=False)
    d = tbs.compute_time_budget([ign, off, end], [], start, end.ts, cap_seconds=3600).as_dict()
    assert (d["ignition_seconds"], d["offline_seconds"], d["total_seconds"]) == (600, 600, 1200)


def test_window_edges_are_clamped_and_the_uncovered_lead_in_is_not_budgeted():
    start = t("00:00")
    polls = [
        tbs.PollSample(ts=start - timedelta(minutes=10), is_online=True, in_motion=True, ignition_on=True),
        tbs.PollSample(ts=start + timedelta(minutes=20), is_online=True, in_motion=False, ignition_on=False),
    ]
    # The driving poll before the window covers 00:00-00:20 only; the parked tail is not budgeted.
    d = tbs.compute_time_budget(polls, [], start, start + timedelta(hours=1), cap_seconds=3600).as_dict()
    assert (d["driving_seconds"], d["total_seconds"], d["window_seconds"]) == (1200, 1200, 3600)
    # Without any poll before the window the lead-in is not budgeted either.
    d = tbs.compute_time_budget(polls[1:], [], start, start + timedelta(hours=1), cap_seconds=3600).as_dict()
    assert d["total_seconds"] == 0 and d["window_seconds"] == 3600
    # An empty poll list is an empty budget, not a window of anything.
    d = tbs.compute_time_budget([], [], start, start + timedelta(hours=1), cap_seconds=3600).as_dict()
    assert d["total_seconds"] == 0 and d["window_seconds"] == 3600


# ── stays ──────────────────────────────────────────────────────────────────────


def _two_place_day() -> list[Poll]:
    polls: list[Poll] = []
    polls += _at(every("08:00", "10:00", 30, odometer=100), *A)
    odo = 100
    for p in every("10:05", "10:15", 5, moving=True):
        odo += 5
        p.odometer = odo
        p.lat, p.lon = 47.55, 19.05
        polls.append(p)
    polls += _at(every("10:30", "12:00", 30, odometer=odo), *B)
    for p in every("12:05", "12:10", 5, moving=True):
        odo += 5
        p.odometer = odo
        p.lat, p.lon = 47.55, 19.05
        polls.append(p)
    polls += _at(every("12:30", "13:00", 30, odometer=odo), *A)
    return polls


@pytest.mark.asyncio
async def test_stays_merge_across_polls_at_one_place_and_split_when_the_car_moves(replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, _two_place_day())
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00"), t("13:00"))

    got = [(round(s.latitude, 4), round(s.longitude, 4), s.start, s.end, s.poll_count) for s in stays]
    assert got == [
        # 5 parked polls -> one stay; the car left between the 10:00 poll and the 10:05 moving poll,
        # so the stay ends at the midpoint, 10:02:30 (the same split as for a poll at another place)
        (A[0], A[1], t("08:00"), t("10:00") + timedelta(minutes=2, seconds=30), 5),
        (B[0], B[1], t("10:30"), t("12:00") + timedelta(minutes=2, seconds=30), 4),
        (A[0], A[1], t("12:30"), t("13:00"), 2),   # clamped to the window end
    ]
    places = tbs.aggregate_places(stays)
    by_cell = {(round(p.latitude, 4), round(p.longitude, 4)): p for p in places}
    assert by_cell[A].stay_count == 2 and by_cell[A].total_seconds == 122.5 * 60 + 30 * 60
    assert by_cell[B].stay_count == 1 and by_cell[B].total_seconds == 92.5 * 60
    assert [p.total_seconds for p in places] == sorted((p.total_seconds for p in places), reverse=True)


@pytest.mark.asyncio
async def test_stays_split_on_a_silence_longer_than_the_cap(replay_sessionmaker, vehicle_id):
    polls = _at(every("08:00", "09:00", 30, odometer=100), *A) + _at(every("11:00", "12:00", 30, odometer=100), *A)
    await replay(replay_sessionmaker, vehicle_id, polls)
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00"), t("12:00"))
    # after the 09:00 poll the car is presumed there for half a cap (30 min), then nothing is known
    assert [(s.start, s.end) for s in stays] == [(t("08:00"), t("09:30")), (t("11:00"), t("12:00"))]
    # Gap-tolerant up to the cap: 09:00 -> 10:00 is exactly one cap at the default interval, so the
    # polls form one stay; the last parked poll holds until the window end (11:00 -> 12:00 is within the cap).
    polls2 = (_at(every("08:00", "09:00", 30, NEXT_DAY, odometer=100), *B)
              + _at(every("10:00", "11:00", 30, NEXT_DAY, odometer=100), *B))
    await replay(replay_sessionmaker, vehicle_id, polls2)
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00", NEXT_DAY), t("12:00", NEXT_DAY))
    assert [(s.start, s.end, s.poll_count) for s in stays] == [(t("08:00", NEXT_DAY), t("12:00", NEXT_DAY), 6)]


@pytest.mark.asyncio
async def test_geofence_merges_jittered_positions_into_one_stay(replay_sessionmaker, vehicle_id):
    """GPS jitter puts the parked car in different 4-dp cells; the geofence match keeps one stay."""
    from app.models.geofence import Geofence
    from app.models.vehicle import UserVehicle

    polls = every("08:00", "10:00", 30, odometer=100)
    for i, p in enumerate(polls):
        p.lat, p.lon = (47.5001, 19.0000) if i % 2 == 0 else (47.5004, 19.0003)
    await replay(replay_sessionmaker, vehicle_id, polls)
    async with replay_sessionmaker() as s:
        vehicle = await s.get(UserVehicle, vehicle_id)
        home = Geofence(user_id=vehicle.user_id, name="Home", latitude=47.5, longitude=19.0, radius_meters=100)
        s.add(home)
        await s.commit()
        home_id = home.id
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00"), t("10:00"))
    assert [(s.geofence_id, s.geofence_name, s.start, s.end, s.poll_count) for s in stays] == [
        (home_id, "Home", t("08:00"), t("10:00"), 5)
    ]
    place, = tbs.aggregate_places(stays)
    assert (place.geofence_id, place.place_name, place.latitude, place.longitude) == (home_id, "Home", 47.5, 19.0)

    # Control: the same polls without a geofence fall apart into grid cells.
    samples = [tbs.PollSample(ts=p.ts, is_online=True, in_motion=False, ignition_on=False) for p in polls]
    positions = [tbs.PositionSample(ts=p.ts, lat=p.lat, lon=p.lon) for p in polls]
    loose = tbs.build_stays(samples, positions, [], t("08:00"), t("10:30"), cap_seconds=3600)
    assert len(loose) == 5 and all(s.geofence_id is None for s in loose)
    assert [s.start for s in loose] == [p.ts for p in polls]


# ── endpoints ──────────────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def api(replay_sessionmaker, vehicle_id, monkeypatch):
    from app.api.v1 import vehicles as vehicles_api
    from app.api.v1.dependencies import get_current_active_user
    from app.database import get_db
    from app.main import app
    from app.models.user import User
    from app.models.vehicle import UserVehicle

    async with replay_sessionmaker() as s:
        vehicle = await s.get(UserVehicle, vehicle_id)
        user = await s.get(User, vehicle.user_id)

    async def _db():
        async with replay_sessionmaker() as s:
            try:
                yield s
                await s.commit()
            except Exception:
                await s.rollback()
                raise

    async def _user():
        return user

    async def _no_geocode(lat, lon):
        return None

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_active_user] = _user
    monkeypatch.setattr(vehicles_api, "reverse_geocode_address", _no_geocode)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_current_active_user, None)


@pytest.mark.asyncio
async def test_movement_stats_endpoint_reports_only_observed_activity(api, replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, _synthetic_day())
    r = await api.get(f"/api/v1/vehicles/{vehicle_id}/analytics/movement-stats",
                      params={"from_date": t("00:00", DAY).isoformat(), "to_date": t("00:00", NEXT_DAY).isoformat()})
    assert r.status_code == 200, r.text
    d = r.json()
    assert set(d) == {"driving_seconds", "charging_seconds", "offline_seconds", "ignition_seconds",
                      "total_seconds", "window_seconds"}
    assert d["window_seconds"] == 24 * HOUR
    assert d["driving_seconds"] == HOUR and d["charging_seconds"] == 2 * HOUR and d["total_seconds"] == 3 * HOUR

    # All-time budget: window runs from the first poll to now; the buckets are the same, the window longer.
    r = await api.get(f"/api/v1/vehicles/{vehicle_id}/analytics/time-budget")
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["driving_seconds"] == HOUR and d["charging_seconds"] == 2 * HOUR and d["total_seconds"] == 3 * HOUR
    assert d["window_seconds"] > 24 * HOUR


@pytest.mark.asyncio
async def test_top_places_endpoint_counts_whole_stays(api, replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, _two_place_day())
    r = await api.get(f"/api/v1/vehicles/{vehicle_id}/overview/top-places",
                      params={"from_date": t("08:00").isoformat(), "to_date": t("13:00").isoformat(), "limit": 5})
    assert r.status_code == 200, r.text
    rows = r.json()
    assert [(round(x["latitude"], 4), round(x["longitude"], 4), x["total_seconds"], x["stay_count"]) for x in rows] == [
        (A[0], A[1], int(152.5 * 60), 2),   # the stay ends halfway to the first moving poll
        (B[0], B[1], int(92.5 * 60), 1),
    ]
    assert all(x["geofence_id"] is None and x["place_name"] for x in rows)


@pytest.mark.asyncio
async def test_endpoints_reject_other_users_vehicles(api):
    r = await api.get(f"/api/v1/vehicles/{uuid.uuid4()}/analytics/movement-stats")
    assert r.status_code == 404


def test_polls_without_motion_flags_are_unknown_not_parked():
    """Review of #255: both flags NULL (an omitted motion block) is not an observation of parking."""
    p = tbs.PollSample(t("08:00"), True, None, None)
    assert tbs.classify(p, charging=False) == "unknown"
    assert tbs.classify(tbs.PollSample(t("08:00"), True, None, False), charging=False) == "parked"   # known not moving
    assert tbs.classify(p, charging=True) == "charging"
    assert tbs.classify(tbs.PollSample(t("08:00"), False, None, None), charging=False) == "offline"


@pytest.mark.asyncio
async def test_a_stay_ends_at_its_last_poll_when_the_next_poll_is_elsewhere(replay_sessionmaker, vehicle_id):
    """Review of #255: a short drive that no moving poll captured must not be credited to the departure place."""
    polls = _at(every("08:00", "10:00", 30, odometer=100), *A)          # last poll at A: 10:00
    polls += _at(every("10:45", "12:00", 30, odometer=120), *B)         # next poll already at B, 45 min later (< cap)
    await replay(replay_sessionmaker, vehicle_id, polls)
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00"), t("12:00"))
    got = [(round(s.latitude, 4), round(s.longitude, 4), s.start, s.end) for s in stays]
    # the car left A somewhere between 10:00 and 10:45: the split is the midpoint, 10:22:30
    assert got == [(A[0], A[1], t("08:00"), t("10:00") + timedelta(minutes=22, seconds=30)), (B[0], B[1], t("10:45"), t("12:00"))]


@pytest.mark.asyncio
async def test_a_single_poll_stop_followed_by_silence_is_still_a_stay(replay_sessionmaker, vehicle_id):
    """Review of #255: one poll at a new place and then a gap longer than the cap must not erase the stop."""
    polls = _at(every("08:00", "09:00", 30, odometer=100), *A)
    polls += _at([Poll(t("09:40"), odometer=110)], *B)          # one poll at B, then silence until 12:00
    polls += _at(every("12:00", "12:30", 30, odometer=120), *A)
    await replay(replay_sessionmaker, vehicle_id, polls)
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00"), t("12:30"))
    got = [(round(s.latitude, 4), round(s.longitude, 4), s.start, s.end, s.poll_count) for s in stays]
    assert (B[0], B[1], t("09:40"), t("09:40") + timedelta(minutes=30), 1) in got      # half a cap of presumed presence
    assert got[0] == (A[0], A[1], t("08:00"), t("09:00") + timedelta(minutes=20), 3)    # 3 polls; A ends halfway to the 09:40 poll


@pytest.mark.asyncio
async def test_a_moving_poll_beyond_the_cap_still_leaves_half_a_cap_of_presence(replay_sessionmaker, vehicle_id):
    """Review of #260: the first poll after a stop is a moving one, more than a cap later."""
    polls = _at(every("08:00", "09:00", 30, odometer=100), *A)                      # last parked poll 09:00
    polls += _at(every("10:30", "10:40", 5, moving=True, odometer=110), 47.55, 19.05)  # moving, 90 min later (> 1 h cap)
    await replay(replay_sessionmaker, vehicle_id, polls)
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00"), t("11:00"))
    assert [(s.start, s.end, s.poll_count) for s in stays] == [(t("08:00"), t("09:30"), 3)]   # 09:00 + half a cap


@pytest.mark.asyncio
async def test_a_window_ending_beyond_the_cap_leaves_half_a_cap_of_presence(replay_sessionmaker, vehicle_id):
    """Review of #260: the window ends more than a cap after the last poll."""
    await replay(replay_sessionmaker, vehicle_id, _at(every("08:00", "09:00", 30, odometer=100), *A))
    vehicle = await _vehicle(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        stays = await tbs.load_stays(s, vehicle, t("08:00"), t("12:00"))                 # 3 h after the last poll
    assert [(s.start, s.end) for s in stays] == [(t("08:00"), t("09:30"))]
