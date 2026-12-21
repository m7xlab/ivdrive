"""#222: the Battery Passport admin API through the real app on the scratch Postgres.

Superuser-only routes, tier edit, per-user override set/clear, the eligibility verdict with reasons,
the report history, the test report (same rules as the job, sent to the admin), and the monthly job
using the same eligibility function.
"""

from __future__ import annotations

import email
import email.header
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.config import settings
from app.database import get_db
from app.main import app
from app.models.telemetry import BatteryHealthAnalytics
from app.security import get_password_hash
from app.services import auth_guard, battery_passport, battery_scheduler, login_guard
from app.services.battery_seed import ensure_battery_defaults

pytestmark = pytest.mark.asyncio

PASSWORD = "correct-horse-battery-staple"
ADMIN = "/api/v1/admin/battery"


class FakeSMTP:
    """Records what the app would have sent; nothing leaves the test."""
    sent: list[tuple[str, list[str], str]] = []

    def __init__(self, host, port, timeout=None):
        self.host, self.port = host, port

    def __enter__(self): return self
    def __exit__(self, *a): return False
    def ehlo(self): pass
    def starttls(self): pass
    def login(self, user, password): pass

    def sendmail(self, from_addr, to_addrs, msg):
        FakeSMTP.sent.append((from_addr, list(to_addrs), msg))


@pytest_asyncio.fixture
async def api(replay_sessionmaker, monkeypatch):
    from app.models.user import User
    from app.models.vehicle import UserVehicle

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
    monkeypatch.setattr(settings, "cookie_secure", False)     # the test client speaks plain http
    # SMTP off unless a test turns it on; the storage upload is not under test
    for k in ("smtp_host", "smtp_user", "smtp_pass"):
        monkeypatch.setattr(settings, k, None)
    monkeypatch.setattr(battery_passport.smtplib, "SMTP", FakeSMTP)
    FakeSMTP.sent.clear()

    async def _no_upload(vehicle_id, pdf_bytes):
        return None

    monkeypatch.setattr(battery_passport, "upload_passport_pdf", _no_upload)

    async with replay_sessionmaker() as s:
        conn = await s.connection()
        assert await ensure_battery_defaults(conn)
        admin = User(id=uuid.uuid4(), email=f"admin-{uuid.uuid4().hex[:8]}@example.com",
                     password_hash=get_password_hash(PASSWORD), is_superuser=True)
        owner = User(id=uuid.uuid4(), email=f"owner-{uuid.uuid4().hex[:8]}@example.com",
                     password_hash=get_password_hash(PASSWORD))
        s.add_all([admin, owner])
        await s.flush()
        veh = UserVehicle(id=uuid.uuid4(), user_id=owner.id, vin_hash=uuid.uuid4().hex, vin_encrypted="x",
                          battery_capacity_kwh=77.0, display_name="Enyaq", manufacturer="Skoda", model="Enyaq")
        s.add(veh)
        await s.commit()
        ctx = {"admin_email": admin.email, "admin_id": str(admin.id), "owner_email": owner.email,
               "owner_id": str(owner.id), "vehicle_id": str(veh.id)}

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as su:
            r = await su.post("/api/v1/auth/login", json={"email": ctx["admin_email"], "password": PASSWORD})
            assert r.status_code == 200, r.text
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as plain:
                r = await plain.post("/api/v1/auth/login", json={"email": ctx["owner_email"], "password": PASSWORD})
                assert r.status_code == 200, r.text
                yield su, plain, ctx
    finally:
        app.dependency_overrides.pop(get_db, None)
        login_guard._mem.clear()
        auth_guard._mem.clear()


def _csrf(c: AsyncClient) -> dict:
    return {"X-CSRF-Token": c.cookies["csrf_token"]}


async def _store_combined(sm, vehicle_id: str, soh: float | None, confidence: str, when: datetime | None = None):
    async with sm() as s:
        s.add(BatteryHealthAnalytics(user_vehicle_id=uuid.UUID(vehicle_id), computed_at=when or datetime.now(timezone.utc),
                                     method="combined", soh_pct=soh, confidence=confidence, sample_count=10,
                                     extra_json={"lookback_days": 365}))
        await s.commit()


def _smtp_on(monkeypatch):
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_port", 587)
    monkeypatch.setattr(settings, "smtp_user", "mailer")
    monkeypatch.setattr(settings, "smtp_pass", "secret")


async def test_every_battery_admin_route_is_superuser_only(api):
    su, plain, ctx = api
    vid, uid = ctx["vehicle_id"], ctx["owner_id"]
    routes = [
        ("GET", f"{ADMIN}/tier-configs", None),
        ("PUT", f"{ADMIN}/tier-configs/free", {"pdf_enabled": True}),
        ("GET", f"{ADMIN}/users", None),
        ("PUT", f"{ADMIN}/users/{uid}", {"tier_override": "plus"}),
        ("DELETE", f"{ADMIN}/users/{uid}/override", None),
        ("GET", f"{ADMIN}/vehicles/{vid}/eligibility", None),
        ("GET", f"{ADMIN}/reports", None),
        ("POST", f"{ADMIN}/vehicles/{vid}/test-report", None),
        ("GET", f"{ADMIN}/usage", None),
        ("GET", f"{ADMIN}/usage/summary", None),
        ("GET", f"{ADMIN}/health", None),
    ]
    for method, path, body in routes:
        r = await plain.request(method, path, json=body, headers=_csrf(plain))
        assert r.status_code == 403, f"{method} {path}: {r.status_code} {r.text}"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as anon:
        for method, path, body in routes:
            r = await anon.request(method, path, json=body)
            assert r.status_code in (401, 403), f"anonymous {method} {path}: {r.status_code}"
    # and the superuser gets through every one of them
    for method, path, body in routes:
        r = await su.request(method, path, json=body, headers=_csrf(su))
        assert r.status_code == 200, f"superuser {method} {path}: {r.status_code} {r.text}"


async def test_tiers_are_listed_in_order_and_an_edit_is_stored_and_audited(api, replay_sessionmaker):
    su, _, _ = api
    tiers = (await su.get(f"{ADMIN}/tier-configs")).json()
    assert [t["tier"] for t in tiers] == ["free", "plus", "pro"]
    assert tiers[0]["pdf_enabled"] is False and tiers[0]["min_confidence_required"] == "medium"
    r = await su.put(f"{ADMIN}/tier-configs/free", json={"pdf_enabled": True, "min_confidence_required": "low"}, headers=_csrf(su))
    assert r.status_code == 200, r.text
    free = (await su.get(f"{ADMIN}/tier-configs")).json()[0]
    assert free["pdf_enabled"] is True and free["min_confidence_required"] == "low"
    assert (await su.put(f"{ADMIN}/tier-configs/free", json={}, headers=_csrf(su))).status_code == 400
    async with replay_sessionmaker() as s:
        meta = (await s.execute(text("SELECT metadata_json FROM battery_soh_usage_log WHERE event_type = 'tier_change'"))).scalar_one()
    assert meta["tier"] == "free" and meta["changed"] == {"pdf_enabled": True, "min_confidence_required": "low"}


async def test_users_list_shows_the_effective_tier_and_an_override_can_be_set_and_cleared(api):
    su, _, ctx = api
    uid = ctx["owner_id"]

    def row_for(users):
        return next(u for u in users if u["user_id"] == uid)

    before = row_for((await su.get(f"{ADMIN}/users")).json())
    assert before["effective_tier"] == "free" and before["has_override"] is False and before["effective_pdf_enabled"] is False
    assert before["eligibility"]["eligible"] is False and before["vehicle_name"] == "Enyaq"
    # the admin without a vehicle still appears, with no verdict
    admin_row = next(u for u in (await su.get(f"{ADMIN}/users")).json() if u["user_id"] == ctx["admin_id"])
    assert admin_row["user_vehicle_id"] is None and admin_row["eligibility"] is None

    r = await su.put(f"{ADMIN}/users/{uid}", json={"tier_override": "plus", "note": "beta tester"}, headers=_csrf(su))
    assert r.status_code == 200, r.text
    mid = row_for((await su.get(f"{ADMIN}/users")).json())
    assert mid["effective_tier"] == "plus" and mid["tier_override"] == "plus" and mid["note"] == "beta tester"
    assert mid["effective_pdf_enabled"] is True and mid["eligibility"]["tier_source"] == "override"

    # a field sent as null clears only that field; fields left out keep their value
    r = await su.put(f"{ADMIN}/users/{uid}", json={"tier_override": None, "pdf_enabled_override": True}, headers=_csrf(su))
    assert r.status_code == 200, r.text
    after = row_for((await su.get(f"{ADMIN}/users")).json())
    assert after["tier_override"] is None and after["effective_tier"] == "free"
    assert after["pdf_enabled_override"] is True and after["effective_pdf_enabled"] is True and after["note"] == "beta tester"
    assert after["eligibility"]["pdf_enabled_source"] == "override"

    r = await su.delete(f"{ADMIN}/users/{uid}/override", headers=_csrf(su))
    assert r.status_code == 200 and r.json()["cleared"] is True
    cleared = row_for((await su.get(f"{ADMIN}/users")).json())
    assert cleared["has_override"] is False and cleared["effective_pdf_enabled"] is False and cleared["note"] is None
    assert (await su.put(f"{ADMIN}/users/{uuid.uuid4()}", json={"tier_override": "pro"}, headers=_csrf(su))).status_code == 404


async def test_eligibility_names_every_reason_for_the_reporters_setup(api, replay_sessionmaker, monkeypatch):
    """Issue #222: free tier, pdf off, minimum medium, latest result low -> no email, and the admin could not see why."""
    su, _, ctx = api
    vid = ctx["vehicle_id"]
    e = (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()
    assert e["eligible"] is False and e["reasons"] == ["pdf_disabled", "no_estimate", "smtp_not_configured"]
    assert e["tier"] == "free" and e["soh_pct"] is None and "combined" in e["soh_source"]

    await _store_combined(replay_sessionmaker, vid, 95.29, "low")
    e = (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()
    assert e["reasons"] == ["pdf_disabled", "confidence_below_minimum", "smtp_not_configured"]
    assert e["soh_pct"] == 95.29 and e["confidence"] == "low" and "medium" in e["messages"][1]

    # the admin fixes each in turn, the way the page lets them
    await su.put(f"{ADMIN}/users/{ctx['owner_id']}", json={"pdf_enabled_override": True}, headers=_csrf(su))
    assert (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()["reasons"] == ["confidence_below_minimum", "smtp_not_configured"]
    await su.put(f"{ADMIN}/tier-configs/free", json={"min_confidence_required": "low"}, headers=_csrf(su))
    assert (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()["reasons"] == ["smtp_not_configured"]
    _smtp_on(monkeypatch)
    e = (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()
    assert e["eligible"] is True and e["reasons"] == [] and e["smtp_configured"] is True
    assert (await su.get(f"{ADMIN}/vehicles/{uuid.uuid4()}/eligibility")).status_code == 404


async def test_test_report_refuses_an_ineligible_vehicle_and_sends_nothing(api, replay_sessionmaker):
    su, _, ctx = api
    r = await su.post(f"{ADMIN}/vehicles/{ctx['vehicle_id']}/test-report", headers=_csrf(su))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["sent"] is False and body["delivery"] is None and body["recipient"] == ctx["admin_email"]
    assert "pdf_disabled" in body["eligibility"]["reasons"]
    assert FakeSMTP.sent == []
    assert (await su.get(f"{ADMIN}/reports")).json() == []
    async with replay_sessionmaker() as s:
        assert (await s.execute(text("SELECT count(*) FROM battery_soh_usage_log WHERE event_type = 'pdf_sent'"))).scalar() == 0


async def test_test_report_goes_to_the_admin_is_marked_as_a_test_and_does_not_use_up_the_month(api, replay_sessionmaker, monkeypatch):
    su, _, ctx = api
    vid = ctx["vehicle_id"]
    await _store_combined(replay_sessionmaker, vid, 95.29, "medium")
    await su.put(f"{ADMIN}/users/{ctx['owner_id']}", json={"tier_override": "plus"}, headers=_csrf(su))
    _smtp_on(monkeypatch)

    r = await su.post(f"{ADMIN}/vehicles/{vid}/test-report", headers=_csrf(su))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["sent"] is True and body["delivery"]["test"] is True and body["delivery"]["recipient_kind"] == "admin"
    assert len(FakeSMTP.sent) == 1
    _from, to, raw = FakeSMTP.sent[0]
    assert to == [ctx["admin_email"]] and ctx["owner_email"] not in to      # the owner is not emailed by a test
    msg = email.message_from_string(raw)
    subject = str(email.header.make_header(email.header.decode_header(msg["Subject"])))
    assert subject.startswith("[TEST]") and "Enyaq" in subject and msg["To"] == ctx["admin_email"]
    parts = {p.get_content_type() for p in msg.walk()}
    assert "application/pdf" in parts and "text/html" in parts
    # the hero ring is an inline GIF the HTML references by Content-ID
    assert {"multipart/related", "image/gif"} <= parts
    gif = next(p for p in msg.walk() if p.get_content_type() == "image/gif")
    html_part = next(p for p in msg.walk() if p.get_content_type() == "text/html").get_payload(decode=True).decode()
    assert f'cid:{gif["Content-ID"].strip("<>")}' in html_part
    pdf = next(p for p in msg.walk() if p.get_content_type() == "application/pdf").get_payload(decode=True)
    assert pdf.startswith(b"%PDF") and body["delivery"]["pdf_size_bytes"] == len(pdf)

    history = (await su.get(f"{ADMIN}/reports")).json()
    assert len(history) == 1 and history[0]["is_test"] is True and history[0]["recipient_kind"] == "admin"
    assert history[0]["triggered_by_email"] == ctx["admin_email"] and history[0]["email"] == ctx["owner_email"]
    assert history[0]["vehicle_name"] == "Enyaq" and history[0]["tier"] == "plus"
    assert (await su.get(f"{ADMIN}/reports?include_tests=false")).json() == []
    # the owner's real monthly report is still due: a test send is not "already sent this month"
    e = (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()
    assert e["eligible"] is True and e["last_sent_at"] is None


async def test_the_monthly_job_uses_the_same_eligibility_and_counts_skips_by_reason(api, replay_sessionmaker, monkeypatch):
    su, _, ctx = api
    vid = ctx["vehicle_id"]
    delivered: list[tuple[str, str | None]] = []

    async def _fake_deliver(db, vehicle_id, *, tier=None, to_email=None, test=False, triggered_by=None):
        delivered.append((vehicle_id, tier))
        await db.execute(text("""
            INSERT INTO battery_soh_usage_log (user_id, user_vehicle_id, event_type, metadata_json)
            SELECT user_id, id, 'pdf_sent', CAST(:meta AS JSONB) FROM user_vehicles WHERE id = CAST(:vid AS uuid)
        """), {"vid": vehicle_id, "meta": '{"tier": "plus", "test": false}'})
        await db.commit()
        return {"sent": True}

    monkeypatch.setattr(battery_passport, "deliver_passport", _fake_deliver)

    out = await battery_scheduler.job_monthly_passport(session_factory=replay_sessionmaker)
    assert out == {"eligible": 0, "pdfs_sent": 0, "skipped": {"pdf_disabled": 1, "no_estimate": 1, "smtp_not_configured": 1}}
    assert delivered == []

    await _store_combined(replay_sessionmaker, vid, 95.29, "medium")
    await su.put(f"{ADMIN}/users/{ctx['owner_id']}", json={"tier_override": "plus"}, headers=_csrf(su))
    _smtp_on(monkeypatch)
    assert (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()["eligible"] is True
    out = await battery_scheduler.job_monthly_passport(session_factory=replay_sessionmaker)
    assert out == {"eligible": 1, "pdfs_sent": 1, "skipped": {}} and delivered == [(vid, "plus")]

    # a second run in the same month sends nothing, and the admin page says why
    out = await battery_scheduler.job_monthly_passport(session_factory=replay_sessionmaker)
    assert out == {"eligible": 0, "pdfs_sent": 0, "skipped": {"already_sent_this_month": 1}} and len(delivered) == 1
    e = (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()
    assert e["reasons"] == ["already_sent_this_month"] and e["last_sent_at"] is not None
    history = (await su.get(f"{ADMIN}/reports")).json()
    assert len(history) == 1 and history[0]["is_test"] is False and history[0]["recipient_kind"] == "owner"


async def test_the_report_reads_the_v2_combined_result_not_the_ops_aggregate(api, replay_sessionmaker, monkeypatch):
    """The reporter saw 99.46 % (old aggregate, low) on the page that drives the email and 95.29 % (v2, medium)
    on the Battery SoH page. The report and the eligibility now use the v2 figure."""
    su, _, ctx = api
    vid = ctx["vehicle_id"]
    async with replay_sessionmaker() as s:
        await s.execute(text("""
            INSERT INTO battery_soh_estimates (user_vehicle_id, estimated_at, method, soh_pct, confidence)
            VALUES (CAST(:vid AS uuid), NOW(), 'aggregate', 99.46, 'low')
        """), {"vid": vid})
        await s.commit()
    await _store_combined(replay_sessionmaker, vid, 95.29, "medium", when=datetime.now(timezone.utc) - timedelta(days=40))
    await _store_combined(replay_sessionmaker, vid, 95.10, "medium")
    e = (await su.get(f"{ADMIN}/vehicles/{vid}/eligibility")).json()
    assert e["soh_pct"] == 95.10 and e["confidence"] == "medium"
    async with replay_sessionmaker() as s:
        subject, html = await battery_passport.generate_passport_html(vid, db=s)
        pdf = await battery_passport.generate_passport_pdf(vid, db=s)
    assert "95.1 %" in subject and "95.1<span" in html and "99.5" not in html and "Enyaq" in subject
    assert pdf.startswith(b"%PDF") and len(pdf) > 1000


async def test_fresh_install_seed_creates_the_tiers_once_and_keeps_admin_edits(replay_sessionmaker):
    """init_db + `alembic stamp head` never runs the migration's seed, so the tiers were missing (#222)."""
    async with replay_sessionmaker() as s:
        conn = await s.connection()
        assert (await s.execute(text("SELECT count(*) FROM battery_tier_configs"))).scalar() == 0
        assert await ensure_battery_defaults(conn) is True
        await s.execute(text("UPDATE battery_tier_configs SET pdf_enabled = true WHERE tier = 'free'"))
        assert await ensure_battery_defaults(conn) is True
        rows = dict((await s.execute(text("SELECT tier, pdf_enabled FROM battery_tier_configs"))).all())
        await s.commit()
    assert rows == {"free": True, "plus": True, "pro": True}


async def test_usage_summary_carries_exact_fleet_counts(api):
    """Review of PR #256: the users/reports lists are capped, so the cards read server-side counts."""
    su, _plain, ctx = api
    r = await su.get(f"{ADMIN}/usage/summary")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["vehicles_total"] == 1 and body["sent_this_month"] == 0 and body["reports_total"] == 0


async def test_a_user_without_a_vehicle_keeps_their_override_in_the_users_list(api, replay_sessionmaker):
    """Review of #256: the override join went through user_vehicles, so a vehicle-less user showed no
    override and a save from the dialog would have cleared it."""
    import uuid
    from app.models.user import User
    from app.security import get_password_hash
    su, _plain, _ctx = api
    async with replay_sessionmaker() as s:
        lonely = User(id=uuid.uuid4(), email=f"lonely-{uuid.uuid4().hex[:8]}@example.com", password_hash=get_password_hash(PASSWORD))
        s.add(lonely)
        await s.commit()
        lonely_id = lonely.id
    r = await su.put(f"{ADMIN}/users/{lonely_id}", json={"tier_override": "plus", "note": "no car yet"}, headers=_csrf(su))
    assert r.status_code == 200, r.text
    row = next(u for u in (await su.get(f"{ADMIN}/users")).json() if u["user_id"] == str(lonely_id))
    assert row["user_vehicle_id"] is None
    assert row["tier_override"] == "plus" and row["note"] == "no car yet" and row["has_override"] is True
    assert row["effective_tier"] == "plus"


async def test_the_passport_loads_the_methods_charging_and_usage_of_the_month(api, replay_sessionmaker):
    """The redesigned Passport reads the per-method rows of the latest run, the last 30 days of charging,
    the km driven and the consumption. Synthetic rows only."""
    _su, _plain, ctx = api
    vid = ctx["vehicle_id"]
    now = datetime.now(timezone.utc)
    async with replay_sessionmaker() as s:
        s.add(BatteryHealthAnalytics(user_vehicle_id=uuid.UUID(vid), computed_at=now, method="combined", soh_pct=95.5,
                                     confidence="medium", sample_count=40,
                                     extra_json={"lookback_days": 365, "anomalies": ["Synthetic anomaly"]}))
        s.add(BatteryHealthAnalytics(user_vehicle_id=uuid.UUID(vid), computed_at=now, method="cell_imbalance",
                                     soh_pct=96.0, confidence="high", sample_count=2400,
                                     extra_json={"median_imbalance_mv": 11.4}))
        s.add(BatteryHealthAnalytics(user_vehicle_id=uuid.UUID(vid), computed_at=now, method="throughput",
                                     soh_pct=None, confidence="low", sample_count=0,
                                     inputs_json={"reason": "no charging energy recorded in lookback window"}))
        # an older run's method row must not leak into this month's scorecard
        s.add(BatteryHealthAnalytics(user_vehicle_id=uuid.UUID(vid), computed_at=now - timedelta(days=3),
                                     method="tesla_capacity", soh_pct=90.0, confidence="low", sample_count=2))
        params = {"vid": vid}
        await s.execute(text("""
            INSERT INTO charging_sessions (user_vehicle_id, session_start, session_end, start_level, end_level,
                                           charging_type, energy_kwh, place_manual)
            VALUES (CAST(:vid AS uuid), NOW() - INTERVAL '3 days', NOW() - INTERVAL '3 days' + INTERVAL '30 minutes',
                    20, 92, 'DC', 40, false),
                   (CAST(:vid AS uuid), NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days' + INTERVAL '4 hours',
                    40, 80, 'AC', 30, false),
                   (CAST(:vid AS uuid), NOW() - INTERVAL '60 days', NOW() - INTERVAL '60 days' + INTERVAL '1 hour',
                    10, 90, 'DC', 50, false)
        """), params)
        await s.execute(text("""
            INSERT INTO odometer_readings (user_vehicle_id, captured_at, mileage_in_km)
            VALUES (CAST(:vid AS uuid), NOW() - INTERVAL '20 days', 10000),
                   (CAST(:vid AS uuid), NOW() - INTERVAL '1 day', 11200),
                   (CAST(:vid AS uuid), NOW() - INTERVAL '90 days', 8000)
        """), params)
        await s.execute(text("""
            INSERT INTO trips (user_vehicle_id, start_date, distance_km, kwh_consumed, manually_edited)
            VALUES (CAST(:vid AS uuid), NOW() - INTERVAL '5 days', 100, 17, false),
                   (CAST(:vid AS uuid), NOW() - INTERVAL '4 days', 100, 19, false)
        """), params)
        await s.commit()

    async with replay_sessionmaker() as s:
        data = await battery_passport._load_passport_data(vid, s)
        subject, body, images = await battery_passport.generate_passport_email(vid, s)
        pdf = await battery_passport.generate_passport_pdf(vid, s)
    assert sorted(m["method"] for m in data["methods"]) == ["cell_imbalance", "throughput"]
    assert data["anomalies"] == ["Synthetic anomaly"]
    assert len(data["charging_sessions"]) == 2                                   # the 60-day-old one is out
    dc = next(x for x in data["charging_sessions"] if x["charging_type"] == "DC")
    assert dc["hours"] == pytest.approx(0.5) and dc["end_level"] == 92
    assert data["usage"]["km_last_30d"] == 1200 and data["usage"]["consumption_kwh_100km"] == pytest.approx(18.0)
    assert data["odo_km"] == 11200
    assert subject.startswith("Battery health ") and "95.5 %" in subject
    assert "Synthetic anomaly" in body and set(images) == {"soh-ring@ivdrive"}
    assert pdf.startswith(b"%PDF")


async def test_one_odometer_reading_in_the_window_is_no_distance_not_zero_km(api, replay_sessionmaker):
    """Review of #293: MAX - MIN over a single reading gave 0 km, printed as a measured distance."""
    _su, _plain, ctx = api
    vid = ctx["vehicle_id"]
    await _store_combined(replay_sessionmaker, vid, 95.0, "medium")
    async with replay_sessionmaker() as s:
        await s.execute(text("""
            INSERT INTO odometer_readings (user_vehicle_id, captured_at, mileage_in_km)
            VALUES (CAST(:vid AS uuid), NOW() - INTERVAL '2 days', 12000),
                   (CAST(:vid AS uuid), NOW() - INTERVAL '50 days', 11000)
        """), {"vid": vid})
        await s.commit()
        data = await battery_passport._load_passport_data(vid, s)
    assert data["odo_km"] == 12000 and data["usage"]["km_last_30d"] is None


async def test_a_combined_result_without_a_value_renders_the_no_data_report(api, replay_sessionmaker):
    """Review of #293: a stored combined row with soh_pct NULL ("no method had a result") must give the
    no-data report, not a TypeError in the monthly job or the admin generators."""
    _su, _plain, ctx = api
    vid = ctx["vehicle_id"]
    await _store_combined(replay_sessionmaker, vid, None, "low")
    async with replay_sessionmaker() as s:
        subject, body, images = await battery_passport.generate_passport_email(vid, s)
        _, html_only = await battery_passport.generate_passport_html(vid, db=s)
        pdf = await battery_passport.generate_passport_pdf(vid, s)
    assert "No battery health data available yet" in body and images == {}
    assert "No battery health data available yet" in html_only
    assert pdf.startswith(b"%PDF")
