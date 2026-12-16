"""Climate penalty honours the period the page passes (owner's review, 16 Dec): the endpoint took
from/to but read v_climate_penalty_breakdown, which has no date column, so a one-week page
analysed every trip ever."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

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
