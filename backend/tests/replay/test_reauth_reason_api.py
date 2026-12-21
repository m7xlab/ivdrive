"""#246: the Settings banner reads needs_user_reauth_reason from the vehicle list; the column was too
short to save the refused-sign-in reason, and nothing pinned that the API returns it."""

from __future__ import annotations

import uuid

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text

from app.database import get_db
from app.main import app
from app.models.user import User
from app.models.vehicle import ConnectorSession, UserVehicle
from app.security import get_password_hash
from app.services import auth_guard, login_guard
from app.services.login_guard import REFUSED_LOGIN_REASON, REFUSED_LOGIN_SHORT
from app.services.schema_ensure import ensure_trip_edit_schema
from app.services.skoda_lifecycle import apply_refusal_to_stopped_session

pytestmark = pytest.mark.asyncio

PASSWORD = "correct-horse-battery-staple"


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


async def test_a_refused_reconnect_reaches_the_settings_banner(api):
    """The refusal path saves the 291-character reason, and GET /vehicles returns it with the short
    banner text, so the Settings banner no longer says the password was wrong."""
    c, vid, sm = api
    async with sm() as s:
        s.add(ConnectorSession(user_vehicle_id=vid, status="auth_failed",
                               last_error_text="MyŠkoda email or password is incorrect — update login in Settings."))
        await s.commit()
    async with sm() as s:
        cs = (await s.execute(select(ConnectorSession).where(ConnectorSession.user_vehicle_id == vid))).scalar_one()
        assert apply_refusal_to_stopped_session(cs) is True
        await s.commit()   # raised "value too long for type character varying(255)" before #246

    r = await c.get("/api/v1/vehicles")
    assert r.status_code == 200, r.text
    v = next(x for x in r.json() if x["id"] == str(vid))
    assert v["needs_user_reauth_reason"] == REFUSED_LOGIN_REASON
    assert v["last_error_text"] == REFUSED_LOGIN_SHORT
    assert v["connector_status"] == "auth_failed"


async def test_the_repair_creates_the_column_on_an_install_that_never_had_it(api):
    """Review of #275: an install that skipped migration 1924fb48a5b1 has connector_sessions without the
    column; the repair adds it (as TEXT) instead of failing on ALTER TYPE every start."""
    _, _, sm = api
    engine = sm.kw["bind"]
    async with engine.begin() as conn:
        await conn.execute(text("ALTER TABLE connector_sessions DROP COLUMN needs_user_reauth_reason"))
    assert await ensure_trip_edit_schema(engine) is True
    async with engine.connect() as conn:
        dtype = (await conn.execute(text(
            "SELECT data_type FROM information_schema.columns WHERE table_name = 'connector_sessions' "
            "AND column_name = 'needs_user_reauth_reason'"))).scalar_one()
    assert dtype == "text"



async def test_a_refused_reconnect_names_the_skoda_reference(api, monkeypatch):
    """#279: when Škoda's 403 carries an edge reference, the Reconnect answer quotes it, so the user
    can give it to Škoda support; the password is still not called wrong."""
    from app.api.v1 import vehicles as vapi

    diag = {"status": 403, "reference": "18.6f3c1002.1734612345.2a9b3c4d", "body": "Access Denied"}

    class Refusing:
        async def login(self, username, password):
            raise login_guard.LoginRefusedError("refused", diagnostics=diag)

        async def close(self):
            pass

    monkeypatch.setattr(vapi, "SkodaAuthClient", Refusing)
    c, vid, _ = api
    csrf = c.cookies.get("csrf_token")   # mutations need the CSRF header, as the browser sends it
    r = await c.post(f"/api/v1/vehicles/{vid}/reauthenticate",
                     json={"skoda_username": "driver@example.com", "skoda_password": "secret-pass"},
                     headers={"X-CSRF-Token": csrf} if csrf else {})
    assert r.status_code == 400, r.text
    detail = r.json()["error"]["message"]   # the app's error envelope (main.py http_exception_handler)
    assert "Škoda reference: 18.6f3c1002.1734612345.2a9b3c4d." in detail
    assert "password was not rejected" in detail


async def test_a_successful_reconnect_registers_the_suspended_vehicle_again(api, monkeypatch):
    """A car whose Login died has no collector job, even after a restart. A successful Reconnect
    publishes vehicle_linked (the collector registers it at its parked interval), then one refresh."""
    from app.api.v1 import vehicles as vapi
    from app.services import collector as collector_mod

    class LogsIn:
        async def login(self, username, password):
            return {"accessToken": "a", "refreshToken": "r", "expiresIn": 3600}

        async def close(self):
            pass

    events: list[tuple] = []

    async def linked(vehicle_id, interval, refresh_queued=False):
        events.append(("vehicle_linked", vehicle_id, interval, refresh_queued))

    async def refresh(vehicle_id):
        events.append(("vehicle_refresh", vehicle_id))

    monkeypatch.setattr(vapi, "SkodaAuthClient", LogsIn)
    monkeypatch.setattr(vapi, "publish_vehicle_linked", linked)
    monkeypatch.setattr(vapi, "publish_vehicle_refresh", refresh)
    c, vid, sm = api
    async with sm() as s:
        s.add(ConnectorSession(user_vehicle_id=vid, status="auth_failed"))
        veh = await s.get(UserVehicle, vid)
        veh.collection_enabled, veh.parked_interval_seconds = True, 900
        await s.commit()

    csrf = c.cookies.get("csrf_token")
    r = await c.post(f"/api/v1/vehicles/{vid}/reauthenticate",
                     json={"skoda_username": "driver@example.com", "skoda_password": "secret-pass"},
                     headers={"X-CSRF-Token": csrf} if csrf else {})
    assert r.status_code == 200, r.text
    # Refresh first (review of #292): if the link publish then fails, the queued refresh still collects
    # and the 90 s DB sync registers the car, instead of a job whose first run is an interval away.
    assert events == [("vehicle_refresh", str(vid)), ("vehicle_linked", str(vid), 900, True)]
    async with sm() as s:
        cs = (await s.execute(select(ConnectorSession).where(ConnectorSession.user_vehicle_id == vid))).scalar_one()
        assert cs.status == "active"

    # The collector side: the event registers a vehicle it never registered since its restart.
    dc = collector_mod.DataCollector()
    added: list[dict] = []
    dc._scheduler = type("S", (), {"get_job": lambda self, j: None,
                                   "add_job": lambda self, *a, **k: added.append(k)})()
    await dc._handle_event({"type": "vehicle_linked", "vehicle_id": str(vid), "interval": 900,
                            "refresh_queued": True})
    assert [k["id"] for k in added] == [f"collect_{vid}"] and added[0]["seconds"] == 900
