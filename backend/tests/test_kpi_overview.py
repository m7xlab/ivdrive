"""Pure maths behind the vehicle page's 30-day KPI panel (no DB).

Every rule here exists so the panel never invents a number: a figure that cannot be computed is None.
"""

from datetime import datetime, timedelta, timezone

import pytest

from app.services.kpi_overview import (
    SessionCost,
    cold_penalty_pct,
    cost_per_100km,
    data_coverage_pct,
    estimate_charging_cost,
    ice_equivalent_cost,
    share_pct,
    user_average_price,
    weighted_consumption,
)

UTC = timezone.utc
T0 = datetime(2026, 11, 15, 0, 0, tzinfo=UTC)


# --- distance-weighted consumption -------------------------------------------------------------

def test_consumption_is_distance_weighted_not_an_average_of_ratios():
    # 1 km at 1 kWh (100 kWh/100km) + 99 km at 9.9 kWh (10 kWh/100km): the honest figure is ~10.8,
    # the AVG-of-ratios figure would be 55.
    assert weighted_consumption(kwh_sum=10.9, km_sum=100.0) == pytest.approx(10.9)


@pytest.mark.parametrize("kwh,km", [(None, 100.0), (10.0, None), (10.0, 0.0), (None, None), (10.0, -5.0)])
def test_consumption_is_none_without_distance_or_energy(kwh, km):
    assert weighted_consumption(kwh, km) is None


# --- cost basis selection ------------------------------------------------------------------------

def test_priced_sessions_use_their_own_cost_and_the_rest_use_the_user_average():
    sessions = [
        SessionCost(energy_kwh=20.0, actual_cost_eur=5.0),   # priced: 0.25 €/kWh
        SessionCost(energy_kwh=22.0, actual_cost_eur=4.1),   # priced
        SessionCost(energy_kwh=50.0, actual_cost_eur=None),  # estimated
        SessionCost(energy_kwh=68.0, actual_cost_eur=None),  # estimated
    ]
    basis = estimate_charging_cost(sessions, user_avg_price=0.21, country_price=0.30)
    assert basis.estimate_basis == "user_average"
    assert basis.estimate_rate_eur_kwh == 0.21
    assert basis.priced_sessions == 2 and basis.priced_kwh == 42.0 and basis.priced_eur == pytest.approx(9.1)
    assert basis.estimated_sessions == 2 and basis.estimated_kwh == 118.0
    assert basis.estimated_eur == pytest.approx(118.0 * 0.21)
    assert basis.total_eur == pytest.approx(9.1 + 118.0 * 0.21)
    assert basis.unpriced_sessions == 0


def test_country_price_is_used_only_when_the_user_has_no_priced_sessions():
    sessions = [SessionCost(energy_kwh=30.0, actual_cost_eur=None)]
    basis = estimate_charging_cost(sessions, user_avg_price=None, country_price=0.18)
    assert basis.estimate_basis == "country_price"
    assert basis.estimate_rate_eur_kwh == 0.18
    assert basis.total_eur == pytest.approx(5.4)


def test_no_price_basis_means_no_cost_not_zero():
    sessions = [SessionCost(energy_kwh=30.0, actual_cost_eur=None)]
    basis = estimate_charging_cost(sessions, user_avg_price=None, country_price=None)
    assert basis.total_eur is None
    assert basis.estimate_basis is None
    assert basis.unpriced_sessions == 1 and basis.unpriced_kwh == 30.0


def test_an_unpricable_session_is_left_out_and_counted_not_hiding_the_total():
    """Owner's decision (v1.5.3): the total is the sum over what could be priced; the card says
    "1 of 2 sessions" from the counts, instead of flipping to "no data"."""
    sessions = [
        SessionCost(energy_kwh=10.0, actual_cost_eur=2.0),
        SessionCost(energy_kwh=40.0, actual_cost_eur=None),
    ]
    basis = estimate_charging_cost(sessions, user_avg_price=None, country_price=None)
    assert basis.total_eur == 2.0
    assert basis.priced_eur == 2.0 and basis.unpriced_sessions == 1 and basis.unpriced_kwh == 40.0


def test_a_free_session_counts_as_priced_at_zero():
    basis = estimate_charging_cost([SessionCost(energy_kwh=15.0, actual_cost_eur=0.0)], None, None)
    assert basis.total_eur == 0.0 and basis.priced_sessions == 1


def test_sessions_without_energy_or_cost_are_counted_but_not_priced():
    sessions = [SessionCost(energy_kwh=None, actual_cost_eur=None), SessionCost(energy_kwh=0.0, actual_cost_eur=None)]
    basis = estimate_charging_cost(sessions, user_avg_price=0.2, country_price=None)
    assert basis.total_eur is None
    assert basis.sessions_without_energy == 2


def test_a_session_without_energy_is_counted_but_the_priced_ones_still_make_the_total():
    """Production, 16 Dec: one session without an energy figure next to eleven priced ones showed
    "no data" for the whole month's cost. The total is now the eleven; the twelfth is counted."""
    sessions = [SessionCost(energy_kwh=20.0, actual_cost_eur=5.0), SessionCost(energy_kwh=None, actual_cost_eur=None)]
    basis = estimate_charging_cost(sessions, user_avg_price=0.2, country_price=None)
    assert basis.total_eur == 5.0 and basis.priced_sessions == 1 and basis.sessions_without_energy == 1


def test_no_sessions_is_no_cost():
    basis = estimate_charging_cost([], user_avg_price=0.2, country_price=0.3)
    assert basis.total_eur is None and basis.priced_sessions == 0 and basis.estimated_sessions == 0


def test_user_average_price_needs_priced_energy():
    assert user_average_price(priced_eur=9.1, priced_kwh=42.0) == pytest.approx(9.1 / 42.0)
    assert user_average_price(priced_eur=9.1, priced_kwh=0.0) is None
    assert user_average_price(priced_eur=None, priced_kwh=42.0) is None


# --- cost per 100 km -----------------------------------------------------------------------------

def test_cost_per_100km():
    assert cost_per_100km(total_eur=33.9, distance_km=1130.0) == pytest.approx(3.0)


@pytest.mark.parametrize("eur,km", [(None, 100.0), (10.0, None), (10.0, 0.0)])
def test_cost_per_100km_is_none_without_cost_or_distance(eur, km):
    assert cost_per_100km(eur, km) is None


# --- cold penalty, ICE equivalent, shares --------------------------------------------------------

def test_cold_penalty_needs_both_sides():
    assert cold_penalty_pct(cold=23.0, warm=20.0) == pytest.approx(15.0)
    assert cold_penalty_pct(cold=None, warm=20.0) is None
    assert cold_penalty_pct(cold=23.0, warm=None) is None
    assert cold_penalty_pct(cold=23.0, warm=0.0) is None


def test_ice_equivalent_needs_consumption_and_petrol_price():
    assert ice_equivalent_cost(distance_km=1000.0, ice_l_per_100km=7.5, petrol_eur_l=1.5) == pytest.approx(112.5)
    assert ice_equivalent_cost(1000.0, None, 1.5) is None
    assert ice_equivalent_cost(1000.0, 7.5, None) is None
    assert ice_equivalent_cost(None, 7.5, 1.5) is None


def test_share_pct():
    assert share_pct(3, 12) == pytest.approx(25.0)
    assert share_pct(0, 0) is None
    assert share_pct(None, 5) is None


# --- data coverage -------------------------------------------------------------------------------

def _polls(*offsets_min: float) -> list[datetime]:
    return [T0 + timedelta(minutes=m) for m in offsets_min]


def test_full_coverage_with_regular_polls():
    end = T0 + timedelta(hours=2)
    polls = _polls(*range(0, 121, 30))  # every 30 min, first at start, last at end
    assert data_coverage_pct(polls, T0, end, max_gap_hours=1.0) == pytest.approx(100.0)


def test_a_gap_over_one_hour_is_not_covered():
    end = T0 + timedelta(hours=10)
    # polls at 0..2h every 30 min, nothing until 8h, then every 30 min to 10h -> 6 h gap uncovered
    polls = _polls(0, 30, 60, 90, 120, 480, 510, 540, 570, 600)
    assert data_coverage_pct(polls, T0, end, max_gap_hours=1.0) == pytest.approx(40.0)


def test_a_gap_of_exactly_one_hour_is_still_covered():
    end = T0 + timedelta(hours=2)
    assert data_coverage_pct(_polls(0, 60, 120), T0, end, max_gap_hours=1.0) == pytest.approx(100.0)


def test_leading_and_trailing_gaps_follow_the_same_rule():
    end = T0 + timedelta(hours=4)
    # first poll 30 min in (covered), last poll 2 h before the end (not covered)
    assert data_coverage_pct(_polls(30, 60, 90, 120), T0, end, max_gap_hours=1.0) == pytest.approx(50.0)


def test_no_polls_is_unknown_coverage_not_zero():
    assert data_coverage_pct([], T0, T0 + timedelta(days=30)) is None


def test_polls_outside_the_window_are_ignored():
    end = T0 + timedelta(hours=2)
    polls = _polls(-600, 0, 60, 120, 900)
    assert data_coverage_pct(polls, T0, end) == pytest.approx(100.0)


def test_coverage_with_an_empty_window_is_unknown():
    assert data_coverage_pct(_polls(0), T0, T0) is None
