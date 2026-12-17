"""Driving Stats energy: a day whose trips carry no kWh figure reports unknown (null), never 0 kWh.

The daily chart and table on Driving Stats read `total_kwh_consumed` from /statistics. It was
COALESCE(SUM(kwh), 0), so a day of trips without energy data drew a 0 kWh bar next to real
distance. A day with no trips (only a charge) still reports 0: nothing was driven.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.database import get_db
from app.main import app
from app.models.telemetry import ChargingSession, Trip
from app.models.user import User
from app.models.vehicle import UserVehicle
from app.security import get_password_hash
from app.services import auth_guard, login_guard

pytestmark = pytest.mark.asyncio

PASSWORD = "correct-horse-battery-staple"
UTC = timezone.utc
FROM = datetime(2026, 12, 9, 0, 0, tzinfo=UTC)
TO = datetime(2026, 12, 14, 0, 0, tzinfo=UTC)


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


def _trip(vid, start: datetime, km: float, kwh: float | None) -> Trip:
    return Trip(user_vehicle_id=vid, start_date=start, end_date=start + timedelta(hours=1),
                start_odometer=1000.0, end_odometer=1000.0 + km, distance_km=km, kwh_consumed=kwh)


async def test_days_without_energy_report_null_not_zero(api):
    c, vid, sm = api
    async with sm() as s:
        # Dec 9: two trips with kWh. Dec 10: one with kWh, one without (sum of the known one).
        # Dec 11: trips without any kWh (unknown). Dec 12: only a charge, no driving (0).
        s.add_all([
            _trip(vid, datetime(2026, 12, 9, 8, tzinfo=UTC), 20.0, 3.48),
            _trip(vid, datetime(2026, 12, 9, 15, tzinfo=UTC), 10.0, 1.74),
            _trip(vid, datetime(2026, 12, 10, 8, tzinfo=UTC), 30.0, 5.22),
            _trip(vid, datetime(2026, 12, 10, 15, tzinfo=UTC), 5.0, None),
            _trip(vid, datetime(2026, 12, 11, 8, tzinfo=UTC), 40.0, None),
            _trip(vid, datetime(2026, 12, 11, 15, tzinfo=UTC), 12.0, None),
            # Dec 13: a trip with distance stored as 0 kWh (review of #277): unknown, not 0.
            _trip(vid, datetime(2026, 12, 13, 8, tzinfo=UTC), 40.0, 0.0),
            ChargingSession(user_vehicle_id=vid, session_start=datetime(2026, 12, 12, 9, tzinfo=UTC),
                            session_end=datetime(2026, 12, 12, 11, tzinfo=UTC), energy_kwh=20.0, charging_type="AC"),
        ])
        await s.commit()

    r = await c.get(f"/api/v1/vehicles/{vid}/statistics",
                    params={"period": "day", "limit": 10, "from_date": FROM.isoformat(), "to_date": TO.isoformat()})
    assert r.status_code == 200, r.text
    by_day = {row["period"][:10]: row for row in r.json()}
    assert set(by_day) == {"2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"}

    assert by_day["2026-12-09"]["total_kwh_consumed"] == pytest.approx(5.22)
    assert by_day["2026-12-09"]["total_distance_km"] == pytest.approx(30.0)
    assert by_day["2026-12-09"]["energy_drives_count"] == 2 and by_day["2026-12-09"]["drives_count"] == 2
    # Partly measured (review of #277): the sum of the known trip, and the count says it is 1 of 2.
    assert by_day["2026-12-10"]["total_kwh_consumed"] == pytest.approx(5.22)
    assert by_day["2026-12-10"]["total_distance_km"] == pytest.approx(35.0)
    assert by_day["2026-12-10"]["energy_drives_count"] == 1 and by_day["2026-12-10"]["drives_count"] == 2

    # Trips without any energy figure: unknown, not 0 kWh.
    assert by_day["2026-12-11"]["drives_count"] == 2
    assert by_day["2026-12-11"]["total_distance_km"] == pytest.approx(52.0)
    assert by_day["2026-12-11"]["total_kwh_consumed"] is None
    assert by_day["2026-12-11"]["energy_drives_count"] == 0
    # 0 kWh with distance: unknown (review of #277), not a measured 0.00 kWh.
    assert by_day["2026-12-13"]["total_kwh_consumed"] is None
    assert by_day["2026-12-13"]["total_distance_km"] == pytest.approx(40.0)

    # No trips at all: nothing was driven.
    assert by_day["2026-12-12"]["drives_count"] == 0
    assert by_day["2026-12-12"]["total_kwh_consumed"] == 0
    assert by_day["2026-12-12"]["total_energy_kwh"] == pytest.approx(20.0)
