"""A vehicle whose MyŠkoda Login is dead (auth_failed / token_error) and that has no usable Public API
key is suspended: no job, no wake-up, no Škoda call, across restarts, until the owner reconnects.
Owner's decision: no automatic retries of any kind."""

from __future__ import annotations

import json
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services import collector as collector_mod
from app.services import skoda_lifecycle


# ── fakes ───────────────────────────────────────────────────────────────────────────────────
class _Job:
    def __init__(self, seconds):
        interval = SimpleNamespace(total_seconds=lambda s=seconds: s)
        self.trigger = SimpleNamespace(interval=interval)


class _Scheduler:
    def __init__(self):
        self.jobs: dict[str, _Job] = {}

    def get_job(self, job_id):
        return self.jobs.get(job_id)

    def add_job(self, *a, **k):
        self.jobs[k.get("id", "x")] = _Job(k.get("seconds", 0))

    def remove_job(self, job_id):
        self.jobs.pop(job_id, None)

    def reschedule_job(self, job_id, trigger=None, seconds=None):
        self.jobs[job_id] = _Job(seconds)

    def start(self):
        pass


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._rows))

    def scalar_one_or_none(self):
        return self._rows[0] if self._rows else None


class _Session:
    def __init__(self, rows):
        self._rows = rows
        self.commit = AsyncMock()
        self.rollback = AsyncMock()
        self.flush = AsyncMock()

    async def execute(self, stmt):
        return _Result(self._rows)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


def _cs(status="auth_failed"):
    return SimpleNamespace(
        status=status, access_token_encrypted="tok", needs_user_reauth_reason=None,
        last_error_text=None, force_login_next=False,
    )


def _vehicle(status="auth_failed", *, vehicle_key=False, account_key=False, source="auto", metadata=False):
    cfg = {"username": "driver@example.com", "password": "pw"}
    if vehicle_key:
        cfg["api_key"] = "vehicle-key"
    return SimpleNamespace(
        id=uuid.uuid4(),
        connector_session=_cs(status) if status else None,
        connector_config_encrypted=json.dumps(cfg),
        user=SimpleNamespace(skoda_public_api_key_encrypted="account-key" if account_key else None),
        telemetry_source=source,
        parked_interval_seconds=900,
        active_interval_seconds=180,
        vin_encrypted="TMBZZZ0TEST000000",
        # Missing metadata triggers the backfill, which must not run for a dead Login.
        image_url="https://example.invalid/car.png" if metadata else None,
        model="Enyaq" if metadata else None,
        specifications={"renders": [1]} if metadata else None,
    )


@pytest.fixture
def no_skoda(monkeypatch):
    """Any Škoda client construction or token lifecycle use is recorded as a call."""
    calls: list[str] = []
    monkeypatch.setattr(collector_mod, "decrypt_field", lambda v: v)
    monkeypatch.setattr(collector_mod, "SkodaAPIClient", lambda *a, **k: calls.append("SkodaAPIClient"))
    monkeypatch.setattr(
        collector_mod, "SkodaPublicAPIClient", lambda *a, **k: calls.append("SkodaPublicAPIClient")
    )

    class _Lifecycle:
        def __init__(self, *a, **k):
            calls.append("SkodaTokenLifecycle")

        async def ensure_valid_token(self, *a, **k):
            calls.append("ensure_valid_token")
            return "tok"

    monkeypatch.setattr(skoda_lifecycle, "SkodaTokenLifecycle", _Lifecycle)
    return calls


def _collector(monkeypatch, rows):
    dc = collector_mod.DataCollector()
    dc._scheduler = _Scheduler()
    monkeypatch.setattr(collector_mod, "async_session", lambda: _Session(rows))
    return dc


# ── 1. the predicate ────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("status,vehicle_key,account_key,source,expected", [
    ("auth_failed", False, False, "auto", True),     # dead, no key: suspended
    ("token_error", False, False, "auto", True),
    ("auth_failed", True, False, "auto", False),     # dead, car key: the Public API takes over
    ("auth_failed", False, True, "auto", False),     # dead, account key
    ("token_error", True, False, "auto", False),
    ("auth_failed", True, False, "public", False),
    ("auth_failed", True, False, "login", True),     # key exists but the owner chose Login: never used
    ("auth_failed", True, False, "legacy", True),
    ("active", False, False, "auto", False),         # working Login
    (None, False, False, "auto", False),             # no Login session at all (Public-only car)
])
def test_login_suspended(monkeypatch, status, vehicle_key, account_key, source, expected):
    monkeypatch.setattr(collector_mod, "decrypt_field", lambda v: v)
    v = _vehicle(status, vehicle_key=vehicle_key, account_key=account_key, source=source)
    assert collector_mod.login_suspended(v, v.connector_session) is expected


# ── 2. startup and DB sync do not register a suspended vehicle ──────────────────────────────
@pytest.mark.asyncio
async def test_start_skips_suspended_vehicles(monkeypatch, caplog):
    dead, alive, keyed = _vehicle("auth_failed"), _vehicle("active"), _vehicle("auth_failed", account_key=True)
    monkeypatch.setattr(collector_mod, "decrypt_field", lambda v: v)
    dc = _collector(monkeypatch, [dead, alive, keyed])
    monkeypatch.setattr(dc, "_listen_events", AsyncMock())
    monkeypatch.setattr(dc, "_initial_energy_prices_check", AsyncMock())
    caplog.set_level("INFO", logger=collector_mod.logger.name)
    await dc.start()
    assert f"collect_{dead.id}" not in dc._scheduler.jobs
    assert f"collect_{alive.id}" in dc._scheduler.jobs
    assert f"collect_{keyed.id}" in dc._scheduler.jobs
    lines = [r.getMessage() for r in caplog.records if "SUSPENDED" in r.getMessage()]
    assert len(lines) == 1 and str(dead.id) in lines[0] and "no sync until the owner reconnects" in lines[0]
    assert "@" not in lines[0]  # never an email in the log


@pytest.mark.asyncio
async def test_db_sync_skips_suspended_vehicles_and_drops_their_old_job(monkeypatch):
    dead, alive = _vehicle("auth_failed"), _vehicle("active")
    monkeypatch.setattr(collector_mod, "decrypt_field", lambda v: v)
    dc = _collector(monkeypatch, [dead, alive])
    dc._scheduler.jobs[f"collect_{dead.id}"] = _Job(3600)   # paused hourly job from before this fix
    await dc._sync_vehicles_from_db()
    assert f"collect_{dead.id}" not in dc._scheduler.jobs
    assert f"collect_{alive.id}" in dc._scheduler.jobs
    await dc._sync_vehicles_from_db()   # every 90 s: still not registered
    assert f"collect_{dead.id}" not in dc._scheduler.jobs


# ── 3. collect: no Škoda call (metadata backfill included), job unregistered ───────────────
@pytest.mark.asyncio
async def test_collect_of_a_suspended_vehicle_makes_no_skoda_call_and_drops_its_job(monkeypatch, no_skoda):
    v = _vehicle("auth_failed", metadata=False)   # missing metadata: the backfill used to run first
    dc = _collector(monkeypatch, [v])
    dc._scheduler.jobs[f"collect_{v.id}"] = _Job(900)
    await dc.collect_vehicle(v.id)
    assert no_skoda == []
    assert f"collect_{v.id}" not in dc._scheduler.jobs   # not an hourly paused job
    assert v.id not in dc._auth_paused


@pytest.mark.asyncio
async def test_metadata_fetch_never_uses_a_dead_login(monkeypatch, no_skoda):
    v = _vehicle("auth_failed", vehicle_key=True)
    dc = _collector(monkeypatch, [v])
    await dc._fetch_vehicle_metadata(v.id)
    assert no_skoda == []


@pytest.mark.asyncio
async def test_a_login_that_dies_during_collect_suspends_instead_of_pausing(monkeypatch, no_skoda):
    v = _vehicle("active", metadata=True)
    dc = _collector(monkeypatch, [v])
    dc._scheduler.jobs[f"collect_{v.id}"] = _Job(900)

    class _Dies:
        def __init__(self, *a, **k):
            pass

        async def ensure_valid_token(self, cs, *a, **k):
            cs.status = "auth_failed"
            raise skoda_lifecycle.AuthRequiredError("rejected")

    monkeypatch.setattr(skoda_lifecycle, "SkodaTokenLifecycle", _Dies)
    await dc.collect_vehicle(v.id)
    assert v.connector_session.status == "auth_failed"
    assert f"collect_{v.id}" not in dc._scheduler.jobs
    assert no_skoda == []


@pytest.mark.asyncio
async def test_a_dead_login_with_a_public_key_keeps_syncing_through_the_public_api(monkeypatch, no_skoda):
    v = _vehicle("auth_failed", account_key=True, metadata=True)
    dc = _collector(monkeypatch, [v])
    dc._scheduler.jobs[f"collect_{v.id}"] = _Job(900)
    public = AsyncMock(return_value=True)
    monkeypatch.setattr(dc, "_try_collect_public", public)
    await dc.collect_vehicle(v.id)
    public.assert_awaited_once()
    assert f"collect_{v.id}" in dc._scheduler.jobs


# ── 4. manual refresh ───────────────────────────────────────────────────────────────────────
@pytest.mark.asyncio
async def test_manual_refresh_of_a_suspended_vehicle_makes_no_call(monkeypatch, no_skoda, caplog):
    v = _vehicle("auth_failed")
    dc = _collector(monkeypatch, [v])
    queue = [str(v.id)]
    client = SimpleNamespace(lpop=AsyncMock(side_effect=lambda _k: queue.pop(0) if queue else None),
                             aclose=AsyncMock())
    monkeypatch.setattr(collector_mod, "get_valkey_client", AsyncMock(return_value=client))
    caplog.set_level("INFO", logger=collector_mod.logger.name)
    await dc._process_manual_refresh_queue()
    assert no_skoda == []
    assert f"collect_{v.id}" not in dc._scheduler.jobs
    assert any("Manual refresh skipped" in r.getMessage() for r in caplog.records)


# ── 5. coming back: vehicle_linked registers even a vehicle never registered since restart ──
@pytest.mark.asyncio
async def test_vehicle_linked_registers_a_vehicle_that_was_never_registered(monkeypatch):
    dc = collector_mod.DataCollector()
    dc._scheduler = _Scheduler()
    monkeypatch.setattr(dc, "_fetch_vehicle_metadata", AsyncMock())
    vid = uuid.uuid4()
    dc._suspended_logged.add(vid)
    await dc._handle_event({"type": "vehicle_linked", "vehicle_id": str(vid), "interval": 900})
    assert f"collect_{vid}" in dc._scheduler.jobs
    assert dc._get_job_interval_seconds(f"collect_{vid}") == 900
    assert vid not in dc._suspended_logged   # a later death is logged again


@pytest.mark.asyncio
async def test_a_reconnect_with_a_queued_refresh_does_not_also_collect_now(monkeypatch):
    """Reconnect queues one manual refresh right behind vehicle_linked: the job starts one interval
    later and no metadata fetch runs beside it, so Škoda sees one round after the login, not three."""
    added: list[dict] = []
    dc = collector_mod.DataCollector()
    dc._scheduler = SimpleNamespace(get_job=lambda j: None, add_job=lambda *a, **k: added.append(k))
    meta = AsyncMock()
    monkeypatch.setattr(dc, "_fetch_vehicle_metadata", meta)
    vid = uuid.uuid4()
    before = collector_mod.datetime.now(collector_mod.UTC)
    await dc._handle_event({"type": "vehicle_linked", "vehicle_id": str(vid), "interval": 900,
                            "refresh_queued": True})
    assert added[0]["next_run_time"] >= before + collector_mod.timedelta(seconds=899)
    meta.assert_not_called()


@pytest.mark.asyncio
async def test_a_reconnect_leaves_a_live_schedule_alone(monkeypatch):
    """Review of #292: Reconnect on a car that is collecting (here Active, every 180 s) must not
    replace its job with a parked one pushed a full interval out."""
    dc = collector_mod.DataCollector()
    dc._scheduler = _Scheduler()
    monkeypatch.setattr(dc, "_fetch_vehicle_metadata", AsyncMock())
    vid = uuid.uuid4()
    dc._scheduler.jobs[f"collect_{vid}"] = _Job(180)
    dc._poll_mode[vid] = "active"
    register = []
    monkeypatch.setattr(dc, "register_vehicle", lambda *a, **k: register.append(a))
    await dc._handle_event({"type": "vehicle_linked", "vehicle_id": str(vid), "interval": 900,
                            "refresh_queued": True})
    assert register == []
    assert dc._get_job_interval_seconds(f"collect_{vid}") == 180


@pytest.mark.asyncio
async def test_a_reconnect_restores_a_paused_hourly_job_at_once(monkeypatch):
    """Review of #292 (pass 2): a car paused hourly (Login failed, a key exists) that reconnects gets
    its parked interval back from the event itself, not only from a later collect."""
    dc = collector_mod.DataCollector()
    dc._scheduler = _Scheduler()
    vid = uuid.uuid4()
    dc._scheduler.jobs[f"collect_{vid}"] = _Job(900)
    dc.pause_for_reauth(vid, "status=auth_failed")
    assert dc._get_job_interval_seconds(f"collect_{vid}") == dc.AUTH_FAILED_INTERVAL_SECONDS
    await dc._handle_event({"type": "vehicle_linked", "vehicle_id": str(vid), "interval": 900,
                            "refresh_queued": True})
    assert dc._get_job_interval_seconds(f"collect_{vid}") == 900
    assert vid not in dc._auth_paused


def test_suspended_log_state_is_dropped_with_the_vehicle(monkeypatch, caplog):
    """Review of #292 (pass 2): unregistering a vehicle (deleted, collection off) drops its
    log-once entry like every other per-vehicle state, and suspension still logs only once."""
    dc = collector_mod.DataCollector()
    dc._scheduler = _Scheduler()
    vid, cs = uuid.uuid4(), _cs()
    caplog.set_level("INFO", logger=collector_mod.logger.name)
    dc.suspend_vehicle(vid, cs)
    for _ in range(4):
        dc.suspend_vehicle(vid, cs)   # the 90 s DB sync calls it again and again
    assert sum("SUSPENDED" in r.getMessage() for r in caplog.records) == 1
    dc.unregister_vehicle(vid)
    assert vid not in dc._suspended_logged
