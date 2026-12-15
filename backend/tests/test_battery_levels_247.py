"""#247: the collector keeps every SoC it sees as its own immutable battery_levels row."""
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.models.telemetry import BatteryLevel, ChargingState
from app.services import collector as collector_mod
from app.services.skoda_normalize import NormalizedSnapshot


class _Recorder:
    def __init__(self): self.added = []
    def add(self, o): self.added.append(o)
    async def execute(self, *_a, **_k):          # _update_or_insert_duration_state looks for a previous band
        return SimpleNamespace(scalar_one_or_none=lambda: None)


@pytest.mark.asyncio
async def test_a_public_poll_writes_one_soc_point_and_updates_nothing(monkeypatch):
    dc = collector_mod.DataCollector()
    vehicle = SimpleNamespace(id=uuid4(), active_interval_seconds=360, parked_interval_seconds=1800, incognito_mode=True)
    now = datetime(2026, 12, 4, 7, 43, tzinfo=UTC)
    snap = NormalizedSnapshot(captured_at=now, source="public", vin="x", soc=64, charge_state="CONNECT_CABLE",
                              charge_power_kw=0, is_online=True, is_moving=False, odometer_km=43056)
    rec = _Recorder()
    await dc._persist_public_snapshot(rec, vehicle, snap)
    (row,) = [o for o in rec.added if isinstance(o, BatteryLevel)]
    assert (row.user_vehicle_id, row.captured_at, row.soc_pct, row.source) == (vehicle.id, now, 64, "public")
    # the charging-state band is still written (and refreshed in place) for everything else
    assert [o for o in rec.added if isinstance(o, ChargingState)]


@pytest.mark.asyncio
async def test_a_public_poll_without_a_soc_writes_no_point():
    dc = collector_mod.DataCollector()
    vehicle = SimpleNamespace(id=uuid4(), active_interval_seconds=360, parked_interval_seconds=1800, incognito_mode=True)
    snap = NormalizedSnapshot(captured_at=datetime(2026, 12, 4, 7, 43, tzinfo=UTC), source="public", vin="x",
                              soc=None, is_online=True, is_moving=None, odometer_km=43056)
    rec = _Recorder()
    await dc._persist_public_snapshot(rec, vehicle, snap)
    assert not [o for o in rec.added if isinstance(o, BatteryLevel)]


@pytest.mark.parametrize("charging,driving,expected", [
    (SimpleNamespace(status=SimpleNamespace(battery=SimpleNamespace(state_of_charge_in_percent=64))), None, 64),
    (SimpleNamespace(status=SimpleNamespace(battery=None)),
     SimpleNamespace(primary_engine_range=SimpleNamespace(current_so_c_in_percent=62)), 62),
    (None, SimpleNamespace(primary_engine_range=SimpleNamespace(current_so_c_in_percent=61.6)), 61.6),
    (None, None, None),
])
def test_login_soc_prefers_the_charging_block_then_the_range_block(charging, driving, expected):
    assert collector_mod._login_soc(charging, driving) == expected


def test_record_battery_level_rounds_and_skips_unknown():
    rec = _Recorder()
    vid = uuid4()
    now = datetime(2026, 12, 4, 8, 7, tzinfo=UTC)
    collector_mod._record_battery_level(rec, vid, now, 61.6, "login")
    collector_mod._record_battery_level(rec, vid, now, None, "login")
    (row,) = rec.added
    assert isinstance(row, BatteryLevel) and (row.soc_pct, row.source, row.captured_at) == (62, "login", now)


def test_battery_levels_has_no_update_path_in_the_collector():
    """The band upsert refreshes volatile columns in place; battery_levels must never be in it."""
    import inspect
    import re
    src = inspect.getsource(collector_mod)
    assert "update(BatteryLevel)" not in src
    assert not re.search(r"_update_or_insert_duration_state\(\s*session,\s*BatteryLevel", src)
