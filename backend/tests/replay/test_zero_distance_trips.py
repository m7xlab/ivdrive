"""Owner's decision after v1.5.1: a trip row without distance (the car woke, or sat with the
ignition on, and never moved) is not a trip in any list or count. The rows stay in the database
for the ignition state and come back only with `include_stationary=true`."""

from __future__ import annotations

import importlib.util
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.database import get_db
from app.main import app
from app.models.telemetry import Trip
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


_VIEW_MIGRATION = Path(__file__).resolve().parents[2] / "app/migrations/versions/e0299bdbb5d2_add_v_trip_analytics_view.py"


def _create_trip_analytics_view(sync_conn) -> None:
    """The scratch database is built with create_all; the view the endpoint reads comes from a migration."""
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    spec = importlib.util.spec_from_file_location("v_trip_analytics_migration", _VIEW_MIGRATION)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.op = Operations(MigrationContext.configure(sync_conn))
    mod.upgrade()


def _trip(vid, start: datetime, km: float, kwh: float | None, minutes: int) -> Trip:
    return Trip(user_vehicle_id=vid, start_date=start, end_date=start + timedelta(minutes=minutes),
                start_odometer=43971.0, end_odometer=43971.0 + km, distance_km=km, kwh_consumed=kwh,
                start_soc=50, end_soc=49)


async def _seed(sm, vid):
    """Two real trips and three stationary rows shaped like the production ones (0 km, 1-36 min,
    sometimes with energy: ignition on, preconditioning)."""
    async with sm.kw["bind"].begin() as conn:
        await conn.run_sync(_create_trip_analytics_view)
    async with sm() as s:
        s.add_all([
            _trip(vid, TO - timedelta(days=10), 12.0, 2.4, 20),
            _trip(vid, TO - timedelta(days=5), 30.0, 5.1, 40),
            _trip(vid, TO - timedelta(days=8), 0.0, 0.58, 27),
            _trip(vid, TO - timedelta(days=4), 0.0, None, 36),
            _trip(vid, TO - timedelta(days=2), 0.0, 0.0, 1),
        ])
        await s.commit()


async def test_trips_without_distance_are_not_listed_unless_asked(api):
    c, vid, sm = api
    await _seed(sm, vid)

    r = await c.get(f"/api/v1/vehicles/{vid}/trips")
    assert r.status_code == 200, r.text
    assert sorted(t["distance_km"] for t in r.json()) == [12.0, 30.0]

    r = await c.get(f"/api/v1/vehicles/{vid}/trips", params={"include_stationary": "true"})
    assert sorted(t["distance_km"] for t in r.json()) == [0.0, 0.0, 0.0, 12.0, 30.0]

    r = await c.get(f"/api/v1/vehicles/{vid}/trips-analytics")
    assert r.status_code == 200, r.text
    assert sorted(t["distance_km"] for t in r.json()) == [12.0, 30.0]

    r = await c.get(f"/api/v1/vehicles/{vid}/trips-analytics", params={"include_stationary": "true"})
    assert len(r.json()) == 5


async def test_the_kpi_panel_neither_counts_nor_times_a_trip_without_distance(api):
    c, vid, sm = api
    await _seed(sm, vid)
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/advanced-overview",
                    params={"from_date": (TO - timedelta(days=30)).isoformat(), "to_date": TO.isoformat()})
    assert r.status_code == 200, r.text
    body = r.json()
    k = body["kpis"]
    assert k["trips"]["value"] == 2
    assert k["distance_km"] == {"value": 42.0, "trips": 2}
    assert k["driving_hours"] == {"value": 1.0, "trips": 2}          # 20 + 40 min, not the 64 stationary minutes
    assert k["energy_used_kwh"] == {"value": 7.5, "trips": 2}          # the 0.58 kWh of preconditioning is not driving energy
    assert not any("no distance" in n for n in body["notes"])
