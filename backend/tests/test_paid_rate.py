"""The paid €/kWh and the EV vs ICE rate choice (pure helpers, synthetic amounts)."""

import pytest

from app.services.paid_rate import (
    SOURCE_COUNTRY_AVERAGE,
    SOURCE_PAID_IN_PERIOD,
    SOURCE_PAID_LAST_90_DAYS,
    SOURCE_UNAVAILABLE,
    choose_electricity_rate,
    weighted_paid_rate,
)


def test_the_average_is_weighted_by_kwh_not_a_mean_of_rates():
    r = weighted_paid_rate([(10.0, 5.0), (40.0, 8.0)])          # 0.50 and 0.20 €/kWh
    assert r.eur_per_kwh == pytest.approx(13.0 / 50.0)            # not (0.50 + 0.20) / 2
    assert (r.rated_sessions, r.priced_kwh, r.paid_eur, r.charged_kwh) == (2, 50.0, 13.0, 50.0)


def test_zero_kwh_and_unpaid_sessions_stay_out_of_the_rate():
    r = weighted_paid_rate([(10.0, 4.0), (10.0, 3.0), (0.0, 5.0), (20.0, None), (None, 2.0)])
    assert r.eur_per_kwh == pytest.approx(0.35)
    assert (r.sessions_count, r.rated_sessions, r.priced_kwh, r.charged_kwh) == (5, 2, 20.0, 40.0)
    assert r.priced_share == pytest.approx(0.5)


def test_no_rated_session_has_no_rate():
    r = weighted_paid_rate([(10.0, None), (0.0, 3.0)])
    assert r.eur_per_kwh is None and r.rated_sessions == 0 and not r.is_sufficient()


def test_a_free_charge_is_a_real_price():
    r = weighted_paid_rate([(10.0, 0.0), (10.0, 0.0)])
    assert r.eur_per_kwh == 0.0 and r.is_sufficient()


def test_rate_preference_period_then_90_days_then_country():
    good = weighted_paid_rate([(10.0, 4.0), (10.0, 3.0)])
    one = weighted_paid_rate([(10.0, 4.0)])
    thin = weighted_paid_rate([(5.0, 2.0), (5.0, 2.0), (30.0, None)])   # 25 % of the kWh priced
    other = weighted_paid_rate([(20.0, 6.0), (20.0, 6.0)])

    chosen = choose_electricity_rate(good, other, 0.2)
    assert (chosen.source, chosen.eur_per_kwh) == (SOURCE_PAID_IN_PERIOD, pytest.approx(0.35))
    assert choose_electricity_rate(one, other, 0.2).source == SOURCE_PAID_LAST_90_DAYS
    assert choose_electricity_rate(thin, other, 0.2).eur_per_kwh == pytest.approx(0.30)
    fallback = choose_electricity_rate(one, thin, 0.2)
    assert (fallback.source, fallback.eur_per_kwh, fallback.basis) == (SOURCE_COUNTRY_AVERAGE, 0.2, None)
    assert choose_electricity_rate(one, None, 0.2).source == SOURCE_COUNTRY_AVERAGE


def test_no_country_price_is_unknown_not_zero():
    one = weighted_paid_rate([(10.0, 4.0)])
    unknown = choose_electricity_rate(one, None, None)
    assert (unknown.source, unknown.eur_per_kwh, unknown.basis) == (SOURCE_UNAVAILABLE, None, None)
    good = weighted_paid_rate([(10.0, 4.0), (10.0, 3.0)])
    assert choose_electricity_rate(good, None, None).source == SOURCE_PAID_IN_PERIOD
