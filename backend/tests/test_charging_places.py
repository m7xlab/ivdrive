"""#188 phase 1: charging-place matching rules and per-place cost maths (pure functions, no DB)."""

from __future__ import annotations

import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest

from app.models.geofence import Geofence
from app.services.charging_places import (
    COST_BASIS_NONE,
    COST_BASIS_PLACE,
    COST_BASIS_RECEIPT,
    MATCH_MARGIN_M,
    billing_energy_kwh,
    match_place,
    place_fields,
    place_tariff_cost,
    session_cost,
)

HOME = (47.5000, 19.0000)
# ~1 degree of latitude is 111.2 km, so 0.0009 deg is about 100 m north of HOME.
M100 = 0.0009


def _place(name="Home", lat=HOME[0], lon=HOME[1], radius=100.0, charging=True, tariff=None, loss=None) -> Geofence:
    return Geofence(
        id=uuid.uuid4(), user_id=uuid.uuid4(), name=name, latitude=lat, longitude=lon, radius_meters=radius,
        is_charging_place=charging,
        tariff_eur_per_kwh=Decimal(str(tariff)) if tariff is not None else None,
        charging_loss_pct=Decimal(str(loss)) if loss is not None else None,
    )


def _session(energy=None, actual=None, geofence_id=None, manual=False):
    return SimpleNamespace(
        id=1, energy_kwh=energy, actual_cost_eur=actual, geofence_id=geofence_id, place_manual=manual,
    )


# ── matching ────────────────────────────────────────────────────────────────

def test_point_inside_the_radius_matches():
    home = _place()
    assert match_place([home], HOME[0] + M100 * 0.5, HOME[1]) is home


def test_point_inside_the_50m_margin_still_matches():
    home = _place(radius=100.0)
    # 140 m away: outside the 100 m circle, inside radius + MATCH_MARGIN_M
    assert MATCH_MARGIN_M == 50.0
    assert match_place([home], HOME[0] + M100 * 1.4, HOME[1]) is home


def test_point_outside_radius_plus_margin_is_unknown():
    home = _place(radius=100.0)
    assert match_place([home], HOME[0] + M100 * 1.6, HOME[1]) is None       # 160 m


def test_nearest_place_wins_when_two_overlap():
    near = _place("Near", radius=500.0)
    far = _place("Far", lat=HOME[0] + M100 * 3, radius=500.0)
    assert match_place([far, near], HOME[0] + M100 * 0.5, HOME[1]) is near


def test_geofence_that_is_not_a_charging_place_is_ignored():
    parking = _place("Work parking", charging=False)
    assert match_place([parking], *HOME) is None


def test_no_position_is_unknown():
    assert match_place([_place()], None, None) is None
    assert match_place([_place()], HOME[0], None) is None


@pytest.mark.asyncio
async def test_manual_assignment_is_never_overwritten():
    from app.services.charging_places import assign_place

    home = _place()
    other = uuid.uuid4()
    s = SimpleNamespace(id=7, latitude=HOME[0], longitude=HOME[1], session_start=None,
                        user_vehicle_id=uuid.uuid4(), geofence_id=other, place_manual=True)
    out = await assign_place(None, s, [home])          # db is never touched for a manual row
    assert out.skipped_manual and not out.changed
    assert s.geofence_id == other


@pytest.mark.asyncio
async def test_manual_unknown_stays_unknown():
    from app.services.charging_places import assign_place

    s = SimpleNamespace(id=7, latitude=HOME[0], longitude=HOME[1], session_start=None,
                        user_vehicle_id=uuid.uuid4(), geofence_id=None, place_manual=True)
    await assign_place(None, s, [_place()])
    assert s.geofence_id is None


@pytest.mark.asyncio
async def test_automatic_assignment_sets_and_clears_the_place():
    from app.services.charging_places import assign_place

    home = _place()
    inside = SimpleNamespace(id=1, latitude=HOME[0], longitude=HOME[1], session_start=None,
                             user_vehicle_id=uuid.uuid4(), geofence_id=None, place_manual=False)
    out = await assign_place(None, inside, [home])
    assert out.changed and inside.geofence_id == home.id and out.place_name == "Home"

    moved = SimpleNamespace(id=2, latitude=HOME[0] + 1.0, longitude=HOME[1], session_start=None,
                            user_vehicle_id=uuid.uuid4(), geofence_id=home.id, place_manual=False)
    out = await assign_place(None, moved, [home])
    assert out.changed and moved.geofence_id is None                 # re-match corrects a stale place


# ── cost maths ──────────────────────────────────────────────────────────────

def test_billing_energy_adds_the_loss_and_defaults_to_zero():
    assert billing_energy_kwh(10.0, 10.0) == pytest.approx(11.0)
    assert billing_energy_kwh(10.0, None) == pytest.approx(10.0)
    assert billing_energy_kwh(None, 10.0) is None


def test_place_tariff_cost_is_billing_energy_times_tariff():
    assert place_tariff_cost(36.96, _place(tariff=0.2, loss=10)) == pytest.approx(8.13)   # 40.656 x 0.2
    assert place_tariff_cost(36.96, _place(tariff=0.2)) == pytest.approx(7.39)
    assert place_tariff_cost(36.96, _place(tariff=None)) is None
    assert place_tariff_cost(None, _place(tariff=0.2)) is None
    assert place_tariff_cost(36.96, None) is None


def test_receipt_takes_precedence_over_the_place_tariff():
    home = _place(tariff=0.2, loss=10)
    assert session_cost(_session(energy=36.96, actual=5.5, geofence_id=home.id), home) == (COST_BASIS_RECEIPT, 5.5)
    assert session_cost(_session(energy=36.96, actual=0.0, geofence_id=home.id), home) == (COST_BASIS_RECEIPT, 0.0)   # free charge
    assert session_cost(_session(energy=36.96, geofence_id=home.id), home) == (COST_BASIS_PLACE, 8.13)


def test_unknown_place_never_receives_a_tariff():
    home = _place(tariff=0.2, loss=10)
    assert session_cost(_session(energy=36.96, geofence_id=None), None) == (COST_BASIS_NONE, None)
    # a caller passing a place the session is not assigned to does not price it either
    assert session_cost(_session(energy=36.96, geofence_id=None), home) == (COST_BASIS_NONE, None)
    assert place_fields(_session(energy=36.96), {home.id: home})["cost_basis"] == COST_BASIS_NONE


def test_place_without_tariff_prices_nothing():
    free = _place(tariff=None, loss=10)
    assert session_cost(_session(energy=20.0, geofence_id=free.id), free) == (COST_BASIS_NONE, None)


def test_place_fields_for_the_api():
    home = _place(tariff=0.25)
    out = place_fields(_session(energy=10.0, geofence_id=home.id, manual=True), {home.id: home})
    assert out == {
        "geofence_id": home.id, "place_name": "Home", "place_manual": True,
        "cost_basis": COST_BASIS_PLACE, "estimated_cost_eur": 2.5,
    }
    gone = place_fields(_session(energy=10.0, geofence_id=uuid.uuid4()), {home.id: home})   # deleted place
    assert gone["place_name"] is None and gone["cost_basis"] == COST_BASIS_NONE


def test_a_geofence_that_is_not_a_charging_place_never_prices():
    """Review of #257: the tariff field survives switching the flag off; pricing must follow the flag."""
    from app.services.charging_places import place_tariff_cost
    parking = _place(name="Work parking", charging=False, tariff=0.5)
    assert place_tariff_cost(10.0, parking) is None
    assert place_tariff_cost(10.0, _place(charging=True, tariff=0.5)) == 5.0
