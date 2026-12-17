"""v1.4.3: issue #247 quick wins and the two findings from the #248 review."""
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.api.v1.vehicles import _known_energy
from app.models.telemetry import ConnectionState
from app.services import collector as collector_mod
from app.services.login_guard import REFUSED_LOGIN_REASON
from app.services.skoda_lifecycle import apply_refusal_to_stopped_session
from app.services.skoda_normalize import NormalizedSnapshot
from app.services.trip_reconcile import uncovered_parts


# ── a trip that overlaps part of an odometer increase must not hide the rest ──────────────
@pytest.mark.parametrize("a,b,ranges,expected", [
    (100, 125, [], [(100, 125)]),
    (100, 125, [(100, 125)], []),                      # fully accounted for
    (100, 125, [(90, 130)], []),                       # trip larger than the increase
    (100, 125, [(100, 120)], [(120, 125)]),            # partial overlap: 5 km left over
    (100, 125, [(110, 140)], [(100, 110)]),
    (100, 125, [(105, 110), (115, 120)], [(100, 105), (110, 115), (120, 125)]),
    (100, 125, [(60, 90), (130, 150)], [(100, 125)]),  # trips elsewhere do not count
    (100, 125, [(100, 110), (108, 118)], [(118, 125)]),  # overlapping trips are merged
    (100, 125, [(125, 140)], [(100, 125)]),            # touching at the end is not coverage
])
def test_uncovered_parts(a, b, ranges, expected):
    assert uncovered_parts(a, b, ranges) == expected


# ── unknown energy is not a measured zero ────────────────────────────────────────────────
@pytest.mark.parametrize("value,expected", [(None, None), (0, None), (0.0, None), (-1.0, None),
                                            (19.3, 19.3), (0.4, 0.4)])
def test_known_energy(value, expected):
    assert _known_energy(value) == expected


# ── the banner of a car stopped for a wrong password is corrected by a refused reconnect ──
def test_a_stopped_car_gets_the_true_reason():
    cs = SimpleNamespace(status="auth_failed", needs_user_reauth_reason="Could not log in with the saved email "
                         "and password.", last_auth_error="old",
                         last_error_text="MyŠkoda email or password is incorrect — update login in Settings.")
    assert apply_refusal_to_stopped_session(cs) is True
    assert cs.needs_user_reauth_reason == REFUSED_LOGIN_REASON and "not rejected" in cs.needs_user_reauth_reason
    # #246: the Settings banner reads last_error_text; it no longer keeps the old wrong-password text,
    # and the short form fits its VARCHAR(255).
    assert "not rejected" in cs.last_error_text and len(cs.last_error_text) <= 255


@pytest.mark.parametrize("cs", [None, SimpleNamespace(status="active", needs_user_reauth_reason=None,
                                                      last_auth_error=None, last_error_text=None)])
def test_a_working_or_missing_session_is_left_alone(cs):
    assert apply_refusal_to_stopped_session(cs) is False
    assert cs is None or (cs.needs_user_reauth_reason is None and cs.last_auth_error is None)


# ── a Public API snapshot without motion data stores "unknown", not "parked" ──────────────
class _Recorder:
    def __init__(self): self.added = []
    def add(self, o): self.added.append(o)


@pytest.mark.asyncio
@pytest.mark.parametrize("moving,expected", [(None, None), (True, True), (False, False)])
async def test_motion_is_stored_as_reported(moving, expected):
    dc = collector_mod.DataCollector()
    vehicle = SimpleNamespace(id=uuid4(), active_interval_seconds=360, parked_interval_seconds=1800,
                              incognito_mode=False)
    snap = NormalizedSnapshot(captured_at=datetime.now(UTC), source="public", is_online=True, is_moving=moving)
    rec = _Recorder()
    await dc._persist_public_snapshot(rec, vehicle, snap)
    (row,) = [o for o in rec.added if isinstance(o, ConnectionState)]
    assert row.in_motion is expected and row.ignition_on is expected
