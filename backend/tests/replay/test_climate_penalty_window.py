"""Climate penalty honours the period the page passes (owner's review, 16 Dec): the endpoint took
from/to but read v_climate_penalty_breakdown, which has no date column, so a one-week page
analysed every trip ever."""

from __future__ import annotations

import importlib.util
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.database import get_db
from app.main import app
from app.models.telemetry import AirConditioningState, Trip
from app.models.user import User
from app.models.vehicle import UserVehicle
from app.security import get_password_hash
from app.services import auth_guard, login_guard

pytestmark = pytest.mark.asyncio

PASSWORD = "correct-horse-battery-staple"
UTC = timezone.utc
TO = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)


@pytest_asyncio.fixture
async def api(replay_sessionmaker, monkeypatch):
    async def _db():
        async with replay_sessionmaker() as s:
            try:
                yield s
                await s.commit()
            except Exception:
                await s.rollback()
                raise

    app.dependency_overrides[get_db] = _db
    monkeypatch.setattr(login_guard, "_kv", lambda: None)
    monkeypatch.setattr(auth_guard, "_kv", lambda: None)
    login_guard._mem.clear()
    auth_guard._mem.clear()
    async with replay_sessionmaker() as s:
        user = User(id=uuid.uuid4(), email=f"{uuid.uuid4().hex[:8]}@example.com", password_hash=get_password_hash(PASSWORD))
        s.add(user)
        await s.flush()
        veh = UserVehicle(id=uuid.uuid4(), user_id=user.id, vin_hash=uuid.uuid4().hex, vin_encrypted="x",
                          manufacturer="Skoda", model="Enyaq", country_code="LT", battery_capacity_kwh=77.0)
        s.add(veh)
        await s.commit()
        email, vid = user.email, veh.id
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="https://test") as c:
            r = await c.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
            assert r.status_code == 200, r.text
            yield c, vid, replay_sessionmaker
    finally:
        app.dependency_overrides.pop(get_db, None)
        login_guard._mem.clear()
        auth_guard._mem.clear()


async def _trip_with_hvac(s, vid, start: datetime, state: str, temp: float, km: float, kwh: float):
    s.add(Trip(user_vehicle_id=vid, start_date=start, end_date=start + timedelta(minutes=30),
               start_odometer=1000.0, end_odometer=1000.0 + km, distance_km=km, kwh_consumed=kwh,
               avg_temp_celsius=temp))
    for m in (5, 15, 25):
        s.add(AirConditioningState(user_vehicle_id=vid, captured_at=start + timedelta(minutes=m), state=state))


async def test_the_period_limits_the_trips_the_penalty_is_computed_from(api):
    c, vid, sm = api
    async with sm() as s:
        # inside the week: one heating and one climate-off trip
        await _trip_with_hvac(s, vid, TO - timedelta(days=2), "HEATING", -3.0, 20.0, 6.0)   # 30 kWh/100km
        await _trip_with_hvac(s, vid, TO - timedelta(days=3), "OFF", -3.0, 20.0, 5.0)       # 25 kWh/100km
        # months earlier: a cooling trip that must not appear in the week
        await _trip_with_hvac(s, vid, TO - timedelta(days=150), "COOLING", 28.0, 20.0, 5.6)
        await s.commit()

    week = {"from_date": (TO - timedelta(days=7)).isoformat(), "to_date": TO.isoformat()}
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/climate-penalty", params=week)
    assert r.status_code == 200, r.text
    d = r.json()
    states = {st for row in d["by_temperature"] for st in row["states"]}
    assert states == {"HEATING", "OFF"}
    assert d["trips_heating"] == 1 and d["trips_off"] == 1 and d["trips_cooling"] == 0

    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/climate-penalty")   # no window: all history
    d = r.json()
    assert d["trips_cooling"] == 1 and d["trips_heating"] == 1 and d["trips_off"] == 1


_VIEW_MIGRATION = Path(__file__).resolve().parents[2] / "app/migrations/versions/b2c3d4e5f6a8_view_cleanup_and_curve_session_backfill.py"


def _create_climate_view(sync_conn) -> None:
    """The view as production has it (latest definition, deterministic tie-break)."""
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    spec = importlib.util.spec_from_file_location("climate_view_migration", _VIEW_MIGRATION)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.op = Operations(MigrationContext.configure(sync_conn))
    mod.upgrade()


async def test_without_a_window_the_endpoint_matches_v_climate_penalty_breakdown(api):
    """Review of #271/#272: the endpoint inlines the view's maths to add a date filter. This pins the
    two together: same data, no window, same rows. Covers the 4-hour fallback for an open trip and the
    dominant-state tie-break (two HVAC states with equal samples)."""
    c, vid, sm = api
    async with sm.kw["bind"].begin() as conn:
        await conn.run_sync(_create_climate_view)
    async with sm() as s:
        await _trip_with_hvac(s, vid, TO - timedelta(days=2), "HEATING", -3.0, 20.0, 6.0)
        await _trip_with_hvac(s, vid, TO - timedelta(days=3), "OFF", -2.6, 30.0, 7.5)
        await _trip_with_hvac(s, vid, TO - timedelta(days=40), "COOLING", 27.7, 15.0, 4.2)
        # Below the WHERE thresholds (review of #272): too short, zero energy, unknown temperature.
        # Both sides must drop them; a divergence shows up as a row on one side only.
        await _trip_with_hvac(s, vid, TO - timedelta(days=7), "HEATING", -1.0, 1.0, 0.4)
        await _trip_with_hvac(s, vid, TO - timedelta(days=8), "OFF", -1.0, 12.0, 0.0)
        s.add(Trip(user_vehicle_id=vid, start_date=TO - timedelta(days=9), end_date=TO - timedelta(days=9) + timedelta(minutes=30),
                   start_odometer=1.0, end_odometer=11.0, distance_km=10.0, kwh_consumed=2.0, avg_temp_celsius=None))
        s.add(AirConditioningState(user_vehicle_id=vid, captured_at=TO - timedelta(days=9) + timedelta(minutes=5), state="HEATING"))
        # open trip: no end_date, states inside the 4-hour fallback window
        open_start = TO - timedelta(days=5)
        s.add(Trip(user_vehicle_id=vid, start_date=open_start, end_date=None, start_odometer=1.0, end_odometer=26.0,
                   distance_km=25.0, kwh_consumed=6.5, avg_temp_celsius=1.2))
        for m in (30, 150):
            s.add(AirConditioningState(user_vehicle_id=vid, captured_at=open_start + timedelta(minutes=m), state="HEATING"))
        # tie: one HEATING and one COOLING sample in the same trip
        tie_start = TO - timedelta(days=6)
        s.add(Trip(user_vehicle_id=vid, start_date=tie_start, end_date=tie_start + timedelta(minutes=30), start_odometer=1.0,
                   end_odometer=13.0, distance_km=12.0, kwh_consumed=3.0, avg_temp_celsius=14.4))
        s.add(AirConditioningState(user_vehicle_id=vid, captured_at=tie_start + timedelta(minutes=5), state="HEATING"))
        s.add(AirConditioningState(user_vehicle_id=vid, captured_at=tie_start + timedelta(minutes=10), state="COOLING"))
        await s.commit()

    async with sm() as s:
        view_rows = (await s.execute(text(
            "SELECT temperature, hvac_state, trip_count, avg_consumption_kwh_100km FROM v_climate_penalty_breakdown "
            "WHERE user_vehicle_id = :vid ORDER BY temperature, hvac_state"), {"vid": str(vid)})).all()
    from_view = {(int(t), st): (int(n), float(avg)) for t, st, n, avg in view_rows}

    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/climate-penalty")
    assert r.status_code == 200, r.text
    from_api = {
        (row["temperature"], st): (v["trip_count"], v["avg_kwh_100km"])
        for row in r.json()["by_temperature"] for st, v in row["states"].items()
    }
    assert from_api == from_view
    assert len(from_view) == 5   # the five qualifying trips, open and tied included; the three below the thresholds are not


async def test_the_last_day_of_the_period_is_included(api):
    """Review of #271: the shell sends endOfDay() for the last day; a trip late that evening counts,
    one just after midnight does not."""
    c, vid, sm = api
    last_day_end = datetime(2026, 12, 16, 23, 59, 59, 999000, tzinfo=UTC)
    async with sm() as s:
        await _trip_with_hvac(s, vid, datetime(2026, 12, 16, 23, 30, tzinfo=UTC), "HEATING", -4.0, 20.0, 6.0)
        await _trip_with_hvac(s, vid, datetime(2026, 12, 17, 0, 0, tzinfo=UTC), "OFF", -4.0, 20.0, 5.0)
        await s.commit()
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/climate-penalty",
                    params={"from_date": datetime(2026, 12, 9, tzinfo=UTC).isoformat(), "to_date": last_day_end.isoformat()})
    d = r.json()
    assert d["trips_heating"] == 1 and d["trips_off"] == 0
