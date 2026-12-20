"""/analytics/charging-economics by_provider and provider_periods on a scratch DB (synthetic data)."""

from datetime import date, datetime, timezone

import pytest
from sqlalchemy import select

from app.api.v1.analytics import get_charging_economics
from app.models.telemetry import ChargingSession
from app.models.user import User
from app.models.vehicle import UserVehicle


async def _owner(sm, vehicle_id) -> User:
    async with sm() as s:
        return (await s.execute(select(User).join(UserVehicle, UserVehicle.user_id == User.id)
                                .where(UserVehicle.id == vehicle_id))).scalar_one()


async def _add(sm, vehicle_id, *rows):
    async with sm() as s:
        for start, provider, kwh, paid, kind in rows:
            s.add(ChargingSession(user_vehicle_id=vehicle_id, session_start=start, session_end=start,
                                  energy_kwh=kwh, actual_cost_eur=paid, base_cost_eur=kwh * 0.1,
                                  provider_name=provider, charging_type=kind))
        await s.commit()


def _at(month, day, hour=10):
    return datetime(2026, month, day, hour, tzinfo=timezone.utc)


@pytest.mark.asyncio
async def test_spend_by_provider_merges_variants_keeps_coverage_and_the_window(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _add(
        replay_sessionmaker, vehicle_id,
        (_at(3, 2), "ProviderA", 20.0, 10.0, "DC"),
        (_at(3, 9), "ProviderA ", 30.0, 12.0, "DC"),
        (_at(3, 10), "Provider A", 10.0, None, "DC"),       # no receipt: kWh yes, money no
        (_at(3, 12), "Home", 40.0, 8.0, "AC"),
        (_at(3, 13), "Home", 0.0, 1.0, "AC"),               # 0 kWh: spend yes, €/kWh no
        (_at(3, 20), None, 15.0, 4.5, "AC"),
        (_at(5, 1), "ProviderA", 50.0, 99.0, "DC"),         # outside the window below
    )
    async with replay_sessionmaker() as s:
        econ = await get_charging_economics(vehicle_id, s, user, date(2026, 3, 1), date(2026, 3, 31))

    rows = {r.provider_name: r for r in econ.by_provider}
    assert [r.provider_name for r in econ.by_provider] == ["ProviderA", "Home", "Unspecified"]
    a = rows["ProviderA"]
    assert (a.sessions_count, a.total_kwh, a.total_paid) == (3, 60.0, 22.0)       # May session excluded
    assert (a.priced_sessions, a.priced_kwh, a.avg_eur_per_kwh) == (2, 50.0, 0.44)
    assert (a.min_eur_per_kwh, a.max_eur_per_kwh, a.dc_kwh, a.ac_kwh) == (0.4, 0.5, 60.0, 0.0)
    assert a.first_seen.startswith("2026-03-02") and a.last_seen.startswith("2026-03-10")
    home = rows["Home"]
    assert (home.total_paid, home.priced_sessions, home.priced_kwh, home.avg_eur_per_kwh) == (9.0, 2, 40.0, 0.2)
    assert rows["Unspecified"].provider_key == "__unspecified__" and rows["Unspecified"].total_paid == 4.5

    assert econ.provider_period_unit == "day"
    assert {(p.period, p.provider_key) for p in econ.provider_periods} >= {("2026-03-02", "providera"), ("2026-03-12", "home")}
    assert all(not p.period.startswith("2026-05") for p in econ.provider_periods)
    # Existing totals are unchanged by the new fields: every session's paid figure, as before.
    assert econ.total_paid_eur == pytest.approx(10.0 + 12.0 + 1.0 + 8.0 + 1.0 + 4.5)


@pytest.mark.asyncio
async def test_period_override_and_all_time_window(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _add(replay_sessionmaker, vehicle_id,
               (_at(1, 5), "ProviderA", 20.0, 10.0, "DC"),
               (_at(6, 5), "ProviderA", 20.0, 8.0, "DC"))
    async with replay_sessionmaker() as s:
        all_time = await get_charging_economics(vehicle_id, s, user, None, None)
        monthly = await get_charging_economics(vehicle_id, s, user, None, None, "month")
    assert all_time.provider_period_unit == "week"                  # Jan..Jun spans ~5 months
    assert [p.period for p in monthly.provider_periods] == ["2026-01-01", "2026-06-01"]
    assert monthly.by_provider[0].total_paid == 18.0


@pytest.mark.asyncio
async def test_a_plan_allocated_session_counts_as_priced_spend(replay_sessionmaker, vehicle_id):
    """No receipt, but a plan with a per-kWh price: the plan cost is real spend (review of #288)."""
    from decimal import Decimal

    from app.models.charging_plan import UserChargingPlan

    user = await _owner(replay_sessionmaker, vehicle_id)
    async with replay_sessionmaker() as s:
        plan = UserChargingPlan(user_id=user.id, name="Home tariff", plan_type="home", price_per_kwh_eur=Decimal("0.1500"))
        s.add(plan)
        await s.flush()
        s.add(ChargingSession(user_vehicle_id=vehicle_id, session_start=_at(3, 4), session_end=_at(3, 4), energy_kwh=40.0,
                              base_cost_eur=4.0, provider_name="Home", charging_type="AC", charging_plan_id=plan.id))
        s.add(ChargingSession(user_vehicle_id=vehicle_id, session_start=_at(3, 6), session_end=_at(3, 6), energy_kwh=20.0,
                              base_cost_eur=2.0, provider_name="Home", charging_type="AC"))   # grid fallback only
        await s.commit()
    async with replay_sessionmaker() as s:
        econ = await get_charging_economics(vehicle_id, s, user, date(2026, 3, 1), date(2026, 3, 31))
    [home] = econ.by_provider
    assert {r.cost_basis for r in econ.sessions} == {"plan", "none"}
    assert (home.sessions_count, home.priced_sessions, home.priced_kwh, home.total_paid) == (2, 1, 40.0, 6.0)
    assert home.avg_eur_per_kwh == 0.15
