"""The vehicle page's "Advanced Analytics (30 days)" endpoint through the real API on the scratch
Postgres: the window filter, nulls instead of invented numbers, and the cost basis."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.database import get_db
from app.main import app
from app.models.fuel_price import CountryEconomics, FuelPrice
from app.models.telemetry import ChargingSession, ConnectionState, Trip
from app.models.user import User
from app.models.vehicle import UserVehicle
from app.security import get_password_hash
from app.services import auth_guard, login_guard

pytestmark = pytest.mark.asyncio

PASSWORD = "correct-horse-battery-staple"
UTC = timezone.utc
TO = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
FROM = TO - timedelta(days=30)
INVENTED = {18.5, 0.25, 1.65}  # the old fallback constants; they must never appear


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
        # https: the login cookies are Secure by default and the jar only sends them over https.
        async with AsyncClient(transport=ASGITransport(app=app), base_url="https://test") as c:
            r = await c.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
            assert r.status_code == 200, r.text
            yield c, vid, replay_sessionmaker
    finally:
        app.dependency_overrides.pop(get_db, None)
        login_guard._mem.clear()
        auth_guard._mem.clear()


def _trip(vid, start: datetime, km: float, kwh: float | None, temp: float | None, hours: float = 1.0,
          start_soc: int | None = None, end_soc: int | None = None) -> Trip:
    return Trip(user_vehicle_id=vid, start_date=start, end_date=start + timedelta(hours=hours),
                start_odometer=1000.0, end_odometer=1000.0 + km, distance_km=km, kwh_consumed=kwh,
                avg_temp_celsius=temp, start_soc=start_soc, end_soc=end_soc)


def _session(vid, start: datetime, kwh: float | None, cost: float | None, start_level=None, end_level=None) -> ChargingSession:
    return ChargingSession(user_vehicle_id=vid, session_start=start, session_end=start + timedelta(hours=2),
                           energy_kwh=kwh, actual_cost_eur=cost, charging_type="AC",
                           start_level=start_level, end_level=end_level)


async def _overview(c, vid, **params):
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/advanced-overview",
                    params={"from_date": FROM.isoformat(), "to_date": TO.isoformat(), **params})
    assert r.status_code == 200, r.text
    return r.json()


def _numbers(obj, out=None):
    out = [] if out is None else out
    if isinstance(obj, dict):
        for v in obj.values():
            _numbers(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _numbers(v, out)
    elif isinstance(obj, (int, float)) and not isinstance(obj, bool):
        out.append(obj)
    return out


async def test_empty_vehicle_returns_nulls_and_says_why_never_the_old_constants(api):
    c, vid, _ = api
    body = await _overview(c, vid)

    k = body["kpis"]
    assert k["trips"]["value"] == 0 and k["charging_sessions"]["value"] == 0
    for key in ("distance_km", "driving_hours", "energy_used_kwh", "consumption_kwh_100km", "energy_charged_kwh",
                "charging_cost_eur", "cost_per_100km_eur", "phantom_drain_pct_per_day", "ice_equivalent_cost_eur",
                "data_coverage_pct"):
        assert k[key]["value"] is None, key
    assert k["soc_range_pct"] == {"min": None, "max": None, "samples": 0}
    assert body["efficiency"] == {"avg_kwh_100km": None, "cold_penalty_pct": None, "cold_eff_kwh_100km": None,
                                  "warm_eff_kwh_100km": None, "cold_trips": 0, "warm_trips": 0}
    assert body["trip_types"] == {"short_pct": None, "medium_pct": None, "long_pct": None, "trips": 0}
    assert body["phantom_drain"] == {"pct_per_day": None, "sample_count": 0, "has_data": False}
    assert body["energy_prices"]["electricity_eur_kwh"] is None
    assert body["energy_prices"]["petrol_eur_l"] is None
    assert body["energy_prices"]["user_avg_electricity_eur_kwh"] is None
    assert not (INVENTED & set(_numbers(body)))

    notes = body["notes"]
    assert "no trips in the period" in notes
    assert "no charging sessions in the period" in notes
    assert "no electricity reference price on file for LT" in notes
    assert "no petrol (Euro95) reference price on file for LT" in notes
    assert "no polls in the period: data coverage unknown" in notes
    assert body["period"] == {"from": FROM.isoformat(), "to": TO.isoformat(), "days": 30.0}


async def test_default_window_is_the_last_30_days_ending_now(api):
    c, vid, _ = api
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/advanced-overview")
    assert r.status_code == 200, r.text
    p = r.json()["period"]
    assert p["days"] == 30.0
    to = datetime.fromisoformat(p["to"])
    assert abs((datetime.now(UTC) - to).total_seconds()) < 60
    assert datetime.fromisoformat(p["from"]) == to - timedelta(days=30)


async def test_from_after_to_is_rejected(api):
    c, vid, _ = api
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/advanced-overview",
                    params={"from_date": TO.isoformat(), "to_date": FROM.isoformat()})
    assert r.status_code == 400


async def test_only_rows_inside_the_window_count(api):
    c, vid, sm = api
    inside = FROM + timedelta(days=5)
    async with sm() as s:
        s.add_all([
            # inside: 2 trips, 60 km, 12 kWh (20 kWh/100 km), 2.5 h
            _trip(vid, inside, km=20.0, kwh=5.0, temp=15.0, hours=1.0),
            _trip(vid, inside + timedelta(days=1), km=40.0, kwh=7.0, temp=16.0, hours=1.5),
            # outside, both sides: must not count
            _trip(vid, FROM - timedelta(hours=1), km=500.0, kwh=100.0, temp=15.0),
            _trip(vid, TO, km=500.0, kwh=100.0, temp=15.0),  # to_date is exclusive
            _session(vid, inside, kwh=30.0, cost=6.0),
            _session(vid, FROM - timedelta(days=1), kwh=99.0, cost=99.0),
            _session(vid, TO + timedelta(minutes=1), kwh=99.0, cost=99.0),
        ])
        await s.commit()
    body = await _overview(c, vid)
    k = body["kpis"]
    assert k["trips"]["value"] == 2
    assert k["distance_km"] == {"value": 60.0, "trips": 2}
    assert k["driving_hours"] == {"value": 2.5, "trips": 2}
    assert k["energy_used_kwh"] == {"value": 12.0, "trips": 2}
    assert k["consumption_kwh_100km"] == {"value": 20.0, "trips": 2, "distance_km": 60.0}
    assert k["charging_sessions"]["value"] == 1
    assert k["energy_charged_kwh"] == {"value": 30.0, "sessions": 1}
    assert body["efficiency"]["avg_kwh_100km"] == 20.0
    assert body["trip_types"] == {"short_pct": 0.0, "medium_pct": 100.0, "long_pct": 0.0, "trips": 2}


async def test_consumption_is_distance_weighted_in_the_window(api):
    c, vid, sm = api
    inside = FROM + timedelta(days=2)
    async with sm() as s:
        s.add_all([
            _trip(vid, inside, km=1.0, kwh=1.0, temp=15.0),                     # 100 kWh/100 km
            _trip(vid, inside + timedelta(hours=3), km=99.0, kwh=9.9, temp=15.0),  # 10 kWh/100 km
        ])
        await s.commit()
    body = await _overview(c, vid)
    # AVG of ratios would say 55; the honest figure is 10.9
    assert body["kpis"]["consumption_kwh_100km"]["value"] == 10.9
    assert body["efficiency"]["avg_kwh_100km"] == 10.9


async def test_cold_side_missing_is_null_with_a_note_not_equal_to_warm(api):
    c, vid, sm = api
    async with sm() as s:
        s.add(_trip(vid, FROM + timedelta(days=1), km=50.0, kwh=10.0, temp=20.0))
        await s.commit()
    body = await _overview(c, vid)
    eff = body["efficiency"]
    assert eff["warm_eff_kwh_100km"] == 20.0 and eff["warm_trips"] == 1
    assert eff["cold_eff_kwh_100km"] is None and eff["cold_penalty_pct"] is None and eff["cold_trips"] == 0
    assert "no trips with temperature below 7 °C" in body["notes"]


async def test_cost_basis_mixes_priced_sessions_with_the_user_average(api):
    c, vid, sm = api
    inside = FROM + timedelta(days=3)
    async with sm() as s:
        s.add_all([
            _trip(vid, inside, km=400.0, kwh=80.0, temp=15.0),
            _session(vid, inside, kwh=20.0, cost=5.0),                            # 0.25 €/kWh
            _session(vid, inside + timedelta(days=1), kwh=22.0, cost=4.1),
            _session(vid, inside + timedelta(days=2), kwh=50.0, cost=None),       # estimated
            _session(vid, inside + timedelta(days=3), kwh=68.0, cost=None),       # estimated
            # a country price exists but must NOT be used while the user has priced sessions
        ])
        s.add(CountryEconomics(country_code="LT", date=date(2026, 12, 1), electricity_price_kwh_eur=0.30))
        await s.commit()
    body = await _overview(c, vid)
    cost = body["kpis"]["charging_cost_eur"]
    rate = 9.1 / 42.0
    assert cost["value"] == round(9.1 + 118.0 * rate, 2)
    basis = cost["cost_basis"]
    assert basis["priced_sessions"] == 2 and basis["priced_kwh"] == 42.0 and basis["priced_eur"] == 9.1
    assert basis["estimated_sessions"] == 2 and basis["estimated_kwh"] == 118.0
    assert basis["estimate_basis"] == "user_average" and basis["estimate_rate_eur_kwh"] == round(rate, 4)
    assert basis["unpriced_sessions"] == 0
    assert body["energy_prices"]["electricity_eur_kwh"] == 0.30
    assert body["energy_prices"]["user_avg_electricity_eur_kwh"] == round(rate, 4)
    assert body["kpis"]["cost_per_100km_eur"]["value"] == round(cost["value"] / 400.0 * 100.0, 2)


async def test_the_user_average_rate_comes_from_every_priced_session_not_only_the_window(api):
    """A price the user entered two months ago is still their price; the rate is a reference, the
    sessions it is applied to are the window's."""
    c, vid, sm = api
    async with sm() as s:
        s.add_all([
            _session(vid, FROM - timedelta(days=40), kwh=50.0, cost=10.0),   # priced, outside: 0.20 €/kWh
            _session(vid, FROM + timedelta(days=3), kwh=30.0, cost=None),    # inside, estimated
        ])
        s.add(CountryEconomics(country_code="LT", date=date(2026, 12, 1), electricity_price_kwh_eur=0.30))
        await s.commit()
    body = await _overview(c, vid)
    cost = body["kpis"]["charging_cost_eur"]
    assert cost["value"] == 6.0
    assert cost["cost_basis"]["estimate_basis"] == "user_average"
    assert cost["cost_basis"]["estimate_rate_eur_kwh"] == 0.2
    assert cost["cost_basis"]["priced_sessions"] == 0 and cost["cost_basis"]["estimated_sessions"] == 1
    assert body["energy_prices"]["user_avg_electricity_eur_kwh"] == 0.2
    assert body["energy_prices"]["user_priced_sessions"] == 1


async def test_country_price_is_the_basis_only_without_priced_sessions_and_only_when_on_file(api):
    c, vid, sm = api
    inside = FROM + timedelta(days=3)
    async with sm() as s:
        s.add(_session(vid, inside, kwh=40.0, cost=None))
        await s.commit()
    body = await _overview(c, vid)
    cost = body["kpis"]["charging_cost_eur"]
    assert cost["value"] is None and cost["cost_basis"]["estimate_basis"] is None
    assert cost["cost_basis"]["unpriced_sessions"] == 1 and cost["cost_basis"]["unpriced_kwh"] == 40.0
    assert any("cannot be priced" in n for n in body["notes"])

    async with sm() as s:
        s.add(CountryEconomics(country_code="LT", date=date(2026, 12, 1), electricity_price_kwh_eur=0.18))
        await s.commit()
    body = await _overview(c, vid)
    cost = body["kpis"]["charging_cost_eur"]
    assert cost["value"] == 7.2 and cost["cost_basis"]["estimate_basis"] == "country_price"
    assert cost["cost_basis"]["estimate_rate_eur_kwh"] == 0.18


async def test_ice_equivalent_uses_the_calibrated_car_or_the_app_default(api):
    """The settings form shows the app default (8.0 L/100 km) when nothing is stored and says
    "leave blank to use app defaults"; the panel demanded a stored value and said "needs
    calibration" to a user who saw 8 in the form. It now resolves the value like the ICE TCO
    page does and says which one it used."""
    c, vid, sm = api
    async with sm() as s:
        s.add(_trip(vid, FROM + timedelta(days=1), km=1000.0, kwh=200.0, temp=15.0))
        s.add(FuelPrice(country_code="LT", week_date=date(2026, 12, 7), fuel_type="Euro95", price_eur_liter=1.50))
        await s.commit()
    body = await _overview(c, vid)
    ice = body["kpis"]["ice_equivalent_cost_eur"]
    assert ice == {"value": 120.0, "ice_l_per_100km": 8.0, "ice_source": "app_default", "petrol_eur_l": 1.5, "distance_km": 1000.0}
    assert not any("calibration" in n for n in body["notes"])

    async with sm() as s:
        veh = await s.get(UserVehicle, vid)
        veh.ice_l_per_100km = 7.5
        await s.commit()
    body = await _overview(c, vid)
    ice = body["kpis"]["ice_equivalent_cost_eur"]
    assert ice["value"] == 112.5 and ice["ice_l_per_100km"] == 7.5 and ice["ice_source"] == "vehicle"


async def test_a_session_in_progress_is_not_counted_and_a_closed_one_without_energy_does_not_hide_the_cost(api):
    """Production, 16 Dec: the car was charging when the page opened; the open session had no energy
    yet and the whole month's cost and cost/100 km showed "no data" until it closed."""
    c, vid, sm = api
    inside = FROM + timedelta(days=3)
    async with sm() as s:
        open_session = _session(vid, TO - timedelta(hours=1), kwh=None, cost=None)
        open_session.session_end = None
        s.add_all([
            _trip(vid, inside, km=400.0, kwh=80.0, temp=15.0),
            _session(vid, inside, kwh=20.0, cost=5.0),
            _session(vid, inside + timedelta(days=1), kwh=30.0, cost=6.0),
            _session(vid, inside + timedelta(days=2), kwh=None, cost=None),   # closed, no energy figure
            open_session,
        ])
        await s.commit()
    body = await _overview(c, vid)
    k = body["kpis"]
    assert k["charging_sessions"] == {"value": 3, "in_progress": 1}
    assert k["energy_charged_kwh"]["value"] == 50.0 and k["energy_charged_kwh"]["sessions"] == 2
    cost = k["charging_cost_eur"]
    assert cost["value"] == 11.0
    assert cost["cost_basis"]["priced_sessions"] == 2 and cost["cost_basis"]["sessions_without_energy"] == 1
    assert k["cost_per_100km_eur"]["value"] == round(11.0 / 400.0 * 100.0, 2)
    assert "1 charging session still in progress, not included" in body["notes"]
    assert "1 of 3 charging sessions have no energy figure and are not in the cost" in body["notes"]


async def test_soc_range_phantom_drain_and_coverage_come_from_the_window(api):
    c, vid, sm = api
    d1 = FROM + timedelta(days=1)
    async with sm() as s:
        # two trips 10 h apart, parked still, 80 -> 78 %: a phantom-drain sample of 0.2 %/h = 4.8 %/day
        t1 = _trip(vid, d1, km=30.0, kwh=6.0, temp=15.0, start_soc=90, end_soc=80)
        t2 = _trip(vid, d1 + timedelta(hours=11), km=30.0, kwh=6.0, temp=15.0, start_soc=78, end_soc=12)
        t2.start_odometer = t1.end_odometer
        t2.end_odometer = t1.end_odometer + 30.0
        s.add_all([t1, t2])
        # an older trip pair outside the window with a huge drop must not pollute the window's figure
        o1 = _trip(vid, FROM - timedelta(days=10), km=30.0, kwh=6.0, temp=15.0, start_soc=90, end_soc=80)
        o2 = _trip(vid, FROM - timedelta(days=10) + timedelta(hours=11), km=30.0, kwh=6.0, temp=15.0, start_soc=66, end_soc=50)
        o2.start_odometer = o1.end_odometer
        o2.end_odometer = o1.end_odometer + 30.0
        s.add_all([o1, o2])
        # SoC seen only through a session end outside the window: must not widen the range
        s.add(_session(vid, FROM - timedelta(days=2), kwh=10.0, cost=None, start_level=5, end_level=99))
        # polls: every 10 min for the first 15 days of the window (covered), nothing for 10 days,
        # then one poll every 2 h for the last 5 days: 2 h gaps are over the 1 h limit, so those
        # 5 days do not count either (a 24 h tolerance would make it 66.7 %)
        s.add_all([ConnectionState(user_vehicle_id=vid, captured_at=FROM + timedelta(minutes=10 * i), is_online=True)
                   for i in range(0, 15 * 24 * 6 + 1)])
        s.add_all([ConnectionState(user_vehicle_id=vid, captured_at=FROM + timedelta(days=25, hours=2 * i), is_online=True)
                   for i in range(0, 61)])
        await s.commit()
    body = await _overview(c, vid)
    k = body["kpis"]
    assert k["soc_range_pct"] == {"min": 12.0, "max": 90.0, "samples": 4}
    assert k["phantom_drain_pct_per_day"]["value"] == 4.8 and k["phantom_drain_pct_per_day"]["samples"] == 1
    assert body["phantom_drain"] == {"pct_per_day": 4.8, "sample_count": 1, "has_data": True}
    assert k["data_coverage_pct"]["value"] == 50.0
    assert k["data_coverage_pct"]["polls"] == 15 * 24 * 6 + 1 + 61


async def test_a_zero_kwh_trip_with_distance_is_unknown_energy_not_a_measured_zero(api):
    """v1.4.3 rule: 0 kWh over distance is unknown. It must count in the distance but not in the energy
    figures, so it cannot pull the consumption down (review of PR #259)."""
    c, vid, sm = api
    from datetime import datetime, timedelta, timezone
    from app.models.telemetry import Trip
    now = datetime.now(timezone.utc)
    async with sm() as s:
        s.add(Trip(user_vehicle_id=vid, start_date=now - timedelta(days=2), end_date=now - timedelta(days=2, hours=-1),
                   distance_km=20.0, kwh_consumed=4.0))
        s.add(Trip(user_vehicle_id=vid, start_date=now - timedelta(days=1), end_date=now - timedelta(days=1, hours=-1),
                   distance_km=3.0, kwh_consumed=0.0))
        await s.commit()
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/advanced-overview")
    body = r.json()
    assert body["kpis"]["distance_km"]["value"] == 23.0
    assert body["kpis"]["energy_used_kwh"]["value"] == 4.0
    assert body["kpis"]["consumption_kwh_100km"]["value"] == 20.0      # 4 kWh / 20 km, not 4 / 23


async def test_a_country_without_price_rows_never_falls_back_to_another_country(api):
    """Review of PR #259: the old code substituted "LT" prices. `country_code` is NOT NULL, so the real
    case is a country with no rows on file: every price-derived figure stays null and says so."""
    c, vid, sm = api
    from datetime import date
    from app.models.fuel_price import CountryEconomics
    from app.models.vehicle import UserVehicle
    async with sm() as s:
        v = await s.get(UserVehicle, vid)
        v.country_code = "HU"
        s.add(CountryEconomics(country_code="LT", date=date(2026, 12, 1), electricity_price_kwh_eur=0.30))
        await s.commit()
    r = await c.get(f"/api/v1/vehicles/{vid}/analytics/advanced-overview")
    body = r.json()
    assert body["energy_prices"]["country_code"] == "HU"
    assert body["energy_prices"]["electricity_eur_kwh"] is None and body["energy_prices"]["petrol_eur_l"] is None
    assert "no electricity reference price on file for HU" in body["notes"]
    assert body["kpis"]["ice_equivalent_cost_eur"]["value"] is None
