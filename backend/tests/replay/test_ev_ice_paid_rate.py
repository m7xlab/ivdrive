"""/analytics/ice-tco prices driving at what the user paid; synthetic sessions on a scratch DB.

Country average 0.20 €/kWh and Euro95 1.50 €/L are made-up figures; the vehicle has no country,
so the endpoints use "LT" rows. The default ICE calibration is 8.0 L/100 km.
"""

from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.api.v1.analytics import get_charging_economics, get_ice_tco
from app.models.fuel_price import CountryEconomics, FuelPrice
from app.models.telemetry import ChargingSession, Trip
from app.models.user import User
from app.models.vehicle import UserVehicle

COUNTRY = 0.20
PETROL = 1.50


async def _owner(sm, vehicle_id) -> User:
    async with sm() as s:
        return (await s.execute(select(User).join(UserVehicle, UserVehicle.user_id == User.id)
                                .where(UserVehicle.id == vehicle_id))).scalar_one()


def _at(month, day, hour=10):
    return datetime(2026, month, day, hour, tzinfo=timezone.utc)


async def _prices(sm):
    async with sm() as s:
        s.add(CountryEconomics(country_code="LT", date=date(2026, 1, 1), electricity_price_kwh_eur=Decimal(str(COUNTRY))))
        s.add(FuelPrice(country_code="LT", week_date=date(2026, 1, 5), fuel_type="Euro95", price_eur_liter=Decimal(str(PETROL))))
        await s.commit()


async def _charges(sm, vehicle_id, *rows):
    """rows: (start, energy_kwh, receipt_eur or None)."""
    async with sm() as s:
        for start, kwh, paid in rows:
            s.add(ChargingSession(user_vehicle_id=vehicle_id, session_start=start, session_end=start,
                                  energy_kwh=kwh, actual_cost_eur=paid, base_cost_eur=kwh * COUNTRY,
                                  provider_name="ProviderA", charging_type="DC"))
        await s.commit()


async def _trips(sm, vehicle_id, *rows):
    """rows: (start, distance_km, kwh_consumed)."""
    async with sm() as s:
        for start, km, kwh in rows:
            s.add(Trip(user_vehicle_id=vehicle_id, start_date=start, end_date=start, distance_km=km, kwh_consumed=kwh))
        await s.commit()


async def _tco(sm, vehicle_id, user, start, end):
    async with sm() as s:
        return await get_ice_tco(vehicle_id, s, user, start, end)


JUNE = (_at(6, 1, 0), datetime(2026, 6, 30, 23, 59, 59, tzinfo=timezone.utc))


@pytest.mark.asyncio
async def test_paid_in_period_beats_the_country_average_and_drives_the_totals(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id,
                   (_at(6, 3), 10.0, 4.0), (_at(6, 10), 10.0, 3.0))           # 7.00 / 20 kWh = 0.35
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 4), 20.0, 4.0), (_at(6, 11), 30.0, 6.0))

    out = await _tco(replay_sessionmaker, vehicle_id, user, *JUNE)
    summ = out["summary"]
    assert summ["electricity_price_source"] == "paid_in_period"
    assert summ["electricity_price_eur_kwh"] == pytest.approx(0.35)
    assert summ["country_electricity_price_eur_kwh"] == pytest.approx(COUNTRY)
    assert (summ["priced_sessions"], summ["priced_kwh"]) == (2, 20.0)
    assert (summ["charged_energy_kwh"], summ["paid_eur"]) == (20.0, 7.0)
    # 10 kWh driven at 0.35 = 3.50; ICE 50 km x 8 L/100 km x 1.50 = 6.00.
    assert summ["total_ev_cost_eur"] == pytest.approx(3.50)
    assert summ["total_ice_cost_eur"] == pytest.approx(6.00)
    assert summ["total_savings_eur"] == pytest.approx(2.50)
    assert out["trips"][0]["ev_cost_eur"] == pytest.approx(1.40)
    assert out["trips"][-1]["cumulative_ev_cost_eur"] == pytest.approx(3.50)


@pytest.mark.asyncio
async def test_too_few_paid_sessions_falls_back_to_the_last_90_days(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id,
                   (_at(4, 20), 20.0, 10.0),            # in the 90 days before the window's end
                   (_at(5, 15), 20.0, 8.0),
                   (_at(6, 10), 10.0, 6.0),             # the window's only receipt
                   (_at(1, 10), 50.0, 50.0))            # older than 90 days: never counted
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 11), 10.0, 2.0))

    summ = (await _tco(replay_sessionmaker, vehicle_id, user, *JUNE))["summary"]
    assert summ["electricity_price_source"] == "paid_last_90_days"
    assert summ["electricity_price_eur_kwh"] == pytest.approx(24.0 / 50.0)
    assert (summ["priced_sessions"], summ["priced_kwh"]) == (3, 50.0)
    # The window's own figures are still reported.
    assert (summ["charged_energy_kwh"], summ["paid_eur"]) == (10.0, 6.0)


@pytest.mark.asyncio
async def test_under_half_the_window_kwh_priced_falls_back(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id,
                   (_at(6, 3), 5.0, 2.0), (_at(6, 5), 5.0, 2.0), (_at(6, 7), 30.0, None))
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 8), 10.0, 2.0))

    summ = (await _tco(replay_sessionmaker, vehicle_id, user, *JUNE))["summary"]
    # The 90 days hold the same sessions, so they are too thin as well: the country average.
    assert summ["electricity_price_source"] == "country_average"
    assert summ["electricity_price_eur_kwh"] == pytest.approx(COUNTRY)
    assert summ["total_ev_cost_eur"] == pytest.approx(2.0 * COUNTRY)
    assert (summ["priced_sessions"], summ["priced_kwh"]) == (0, 0.0)
    # The period's own prices are still reported, so the page can say "too few", not "add prices".
    assert summ["period_priced_sessions"] == 2


@pytest.mark.asyncio
async def test_no_receipt_anywhere_uses_the_country_average(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id, (_at(6, 3), 10.0, None), (_at(6, 10), 10.0, 4.0))
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 4), 20.0, 4.0))

    summ = (await _tco(replay_sessionmaker, vehicle_id, user, *JUNE))["summary"]
    assert summ["electricity_price_source"] == "country_average"
    assert summ["electricity_price_eur_kwh"] == pytest.approx(COUNTRY)
    assert summ["total_ev_cost_eur"] == pytest.approx(0.80)
    assert summ["period_priced_sessions"] == 1


@pytest.mark.asyncio
async def test_zero_kwh_sessions_and_sessions_outside_the_window_are_left_out(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id,
                   (_at(6, 3), 10.0, 4.0), (_at(6, 10), 10.0, 3.0),
                   (_at(6, 12), 0.0, 5.0),              # a fee with no energy: not in the rate
                   (_at(5, 30), 10.0, 9.0),             # before the window
                   (_at(7, 2), 10.0, 9.0))              # after the window
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 4), 10.0, 2.0), (_at(7, 3), 10.0, 2.0))

    out = await _tco(replay_sessionmaker, vehicle_id, user, *JUNE)
    summ = out["summary"]
    assert summ["electricity_price_source"] == "paid_in_period"
    assert summ["electricity_price_eur_kwh"] == pytest.approx(0.35)
    assert (summ["priced_sessions"], summ["priced_kwh"]) == (2, 20.0)
    assert summ["total_trips"] == 1
    assert summ["total_ev_cost_eur"] == pytest.approx(0.70)


@pytest.mark.asyncio
async def test_a_trip_with_distance_but_no_energy_is_left_out_not_free(replay_sessionmaker, vehicle_id):
    """0 kWh over 40 km is unknown energy: never a free drive saving its whole ICE cost (review of #290)."""
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id, (_at(6, 3), 10.0, 4.0), (_at(6, 10), 10.0, 3.0))
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 4), 20.0, 4.0), (_at(6, 5), 40.0, 0.0))

    out = await _tco(replay_sessionmaker, vehicle_id, user, *JUNE)
    summ = out["summary"]
    assert (summ["total_trips"], summ["total_distance_km"]) == (1, 20.0)
    assert summ["total_ice_cost_eur"] == pytest.approx(2.40)                 # 20 km only
    assert summ["total_savings_eur"] == pytest.approx(2.40 - 1.40)
    assert all(t["kwh_consumed"] > 0 for t in out["trips"])


@pytest.mark.asyncio
async def test_the_window_and_the_90_days_are_priced_in_one_pass(replay_sessionmaker, vehicle_id, monkeypatch):
    """The fallback slices the sessions already fetched; no second query and pricing (review of #290)."""
    from app.services import paid_rate

    calls = []
    real = paid_rate.priced_sessions_between

    async def counted(*args, **kwargs):
        calls.append(args[3:5])
        return await real(*args, **kwargs)

    monkeypatch.setattr(paid_rate, "priced_sessions_between", counted)
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id,
                   (_at(4, 20), 20.0, 10.0), (_at(5, 15), 20.0, 8.0), (_at(6, 10), 10.0, 6.0))
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 11), 10.0, 2.0))

    summ = (await _tco(replay_sessionmaker, vehicle_id, user, *JUNE))["summary"]
    assert summ["electricity_price_source"] == "paid_last_90_days"
    assert summ["electricity_price_eur_kwh"] == pytest.approx(24.0 / 50.0)
    assert len(calls) == 1
    lo, hi = calls[0]
    assert lo == datetime(2026, 4, 1, 23, 59, 59, tzinfo=timezone.utc) and hi == JUNE[1]


@pytest.mark.asyncio
async def test_no_country_price_and_no_paid_rate_leaves_the_ev_cost_unknown(replay_sessionmaker, vehicle_id):
    """No CountryEconomics row: the EV cost is unknown, never priced at 0 €/kWh (review of #290)."""
    user = await _owner(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        s.add(FuelPrice(country_code="LT", week_date=date(2026, 1, 5), fuel_type="Euro95", price_eur_liter=Decimal(str(PETROL))))
        await s.commit()
    await _charges(replay_sessionmaker, vehicle_id, (_at(6, 3), 10.0, None))
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 4), 50.0, 10.0))

    out = await _tco(replay_sessionmaker, vehicle_id, user, *JUNE)
    summ = out["summary"]
    assert summ["electricity_price_source"] == "unavailable"
    assert summ["electricity_price_eur_kwh"] is None and summ["country_electricity_price_eur_kwh"] is None
    assert summ["total_ev_cost_eur"] is None and summ["total_savings_eur"] is None
    assert summ["total_ice_cost_eur"] == pytest.approx(6.00)          # the ICE side is still known
    trip = out["trips"][0]
    assert trip["ev_cost_eur"] is None and trip["savings_eur"] is None and trip["cumulative_ev_cost_eur"] is None
    assert trip["ice_cost_eur"] == pytest.approx(6.0)


@pytest.mark.asyncio
async def test_no_country_price_still_uses_what_was_paid(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _charges(replay_sessionmaker, vehicle_id, (_at(6, 3), 10.0, 4.0), (_at(6, 10), 10.0, 3.0))
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 4), 20.0, 4.0))

    summ = (await _tco(replay_sessionmaker, vehicle_id, user, *JUNE))["summary"]
    assert summ["electricity_price_source"] == "paid_in_period"
    assert summ["country_electricity_price_eur_kwh"] is None
    assert summ["total_ev_cost_eur"] == pytest.approx(1.40)


@pytest.mark.asyncio
async def test_charging_page_average_agrees_with_the_ev_vs_ice_rate(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _prices(replay_sessionmaker)
    await _charges(replay_sessionmaker, vehicle_id,
                   (_at(6, 3), 12.5, 5.0), (_at(6, 10), 30.0, 9.0), (_at(6, 14), 8.0, None),
                   (_at(6, 20), 0.0, 1.0), (_at(5, 20), 10.0, 7.0))
    await _trips(replay_sessionmaker, vehicle_id, (_at(6, 4), 10.0, 2.0))

    summ = (await _tco(replay_sessionmaker, vehicle_id, user, *JUNE))["summary"]
    async with replay_sessionmaker() as s:
        econ = await get_charging_economics(vehicle_id, s, user, date(2026, 6, 1), date(2026, 6, 30))

    assert summ["electricity_price_source"] == "paid_in_period"
    assert econ.avg_paid_eur_per_kwh == pytest.approx(summ["electricity_price_eur_kwh"], abs=1e-4)
    assert econ.avg_paid_eur_per_kwh == pytest.approx(14.0 / 42.5, abs=1e-4)
    assert (econ.rated_sessions, econ.rated_kwh, econ.rated_paid_eur) == (2, 42.5, 14.0)
    assert (econ.rated_sessions, econ.rated_kwh) == (summ["priced_sessions"], summ["priced_kwh"])
    assert len(econ.sessions) == 4
    assert econ.has_subscription_plan is False
