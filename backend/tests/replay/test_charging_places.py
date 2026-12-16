"""#188 phase 1: a closed charging session is matched to the owner's charging place and priced by its tariff."""

import uuid
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import select, text

from app.api.v1.vehicles import get_charging_sessions, reset_charging_session_place, set_charging_session_place
from app.models.geofence import Geofence
from app.models.telemetry import ChargingSession, VehiclePosition
from app.models.user import User
from app.models.vehicle import UserVehicle
from app.schemas.telemetry import ChargingSessionPlaceSet
from app.services.charging_places import match_vehicle_sessions
from app.services.schema_ensure import ensure_trip_edit_schema

from .replay import Poll, every, replay, sessions, t

HOME = (47.5, 19.0)          # the replay Poll default position
AWAY = (47.6, 19.2)          # ~13 km from HOME


async def _owner(sm, vehicle_id) -> User:
    async with sm() as s:
        return (await s.execute(select(User).join(UserVehicle, UserVehicle.user_id == User.id)
                                .where(UserVehicle.id == vehicle_id))).scalar_one()


async def _add_place(sm, user_id, *, name="Home", lat=HOME[0], lon=HOME[1], radius=100.0,
                     tariff="0.2000", loss="10.00", charging=True) -> Geofence:
    async with sm() as s:
        g = Geofence(user_id=user_id, name=name, latitude=lat, longitude=lon, radius_meters=radius,
                     is_charging_place=charging,
                     tariff_eur_per_kwh=Decimal(tariff) if tariff else None,
                     charging_loss_pct=Decimal(loss) if loss else None)
        s.add(g)
        await s.commit()
        return g


def _charge_32_to_80(lat=HOME[0], lon=HOME[1]) -> list[Poll]:
    """08:14 -> 17:30, SoC 32 -> 80 at 7 kW, then unplugged (closes the session)."""
    polls, soc = [], 32.0
    polls.append(Poll(t("08:14"), charge_state="READY_FOR_CHARGING", power_kw=0, soc=32, odometer=1000, lat=lat, lon=lon))
    for p in every("08:19", "17:30", 5, charge_state="CHARGING", power_kw=7.0, odometer=1000, lat=lat, lon=lon):
        soc = min(80.0, soc + 48.0 / 110)
        p.soc = int(soc)
        polls.append(p)
    polls[-1].soc = 79
    polls += every("17:35", "17:50", 5, charge_state="DISCONNECTED", power_kw=None, soc=80, odometer=1000, lat=lat, lon=lon)
    return polls


async def _api_rows(sm, vehicle_id):
    user = await _owner(sm, vehicle_id)
    async with sm() as s:
        return await get_charging_sessions(vehicle_id, None, None, 100, 0, user, s)


@pytest.mark.asyncio
async def test_closed_session_at_a_charging_place_is_matched_and_priced(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    home = await _add_place(replay_sessionmaker, user.id)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())

    got = await sessions(replay_sessionmaker, vehicle_id)
    assert len(got) == 1 and got[0].session_end is not None
    assert got[0].geofence_id == home.id and got[0].place_manual is False
    assert got[0].energy_kwh == pytest.approx(36.96)                  # 48 % of 77 kWh

    rows = await _api_rows(replay_sessionmaker, vehicle_id)
    assert rows[0].place_name == "Home" and rows[0].cost_basis == "place_tariff"
    assert rows[0].estimated_cost_eur == pytest.approx(8.13)          # 36.96 x 1.10 x 0.20


@pytest.mark.asyncio
async def test_charging_costs_endpoints_show_the_place_its_tariff_and_the_kwh_split(replay_sessionmaker, vehicle_id):
    """The UI reads /analytics/charging-sessions and /analytics/charging-economics (Charging Costs tab)."""
    from app.api.v1.analytics import get_charging_economics
    from app.api.v1.analytics import get_charging_sessions as analytics_sessions

    user = await _owner(replay_sessionmaker, vehicle_id)
    home = await _add_place(replay_sessionmaker, user.id)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())
    await replay(replay_sessionmaker, vehicle_id, [replace(p, ts=p.ts + timedelta(days=1)) for p in _charge_32_to_80(*AWAY)])
    async with replay_sessionmaker() as s:
        rows = await analytics_sessions(vehicle_id, s, user, 20)
        econ = await get_charging_economics(vehicle_id, s, user, None, None)
    by_start = {r["session_start"][:10]: r for r in rows}
    at_home, away = by_start["2026-10-28"], by_start["2026-10-29"]
    assert (at_home["place_name"], at_home["cost_basis"], at_home["estimated_cost_eur"]) == ("Home", "place_tariff", 8.13)
    assert str(at_home["geofence_id"]) == str(home.id) and at_home["place_manual"] is False
    assert (away["place_name"], away["geofence_id"], away["cost_basis"], away["estimated_cost_eur"]) == (None, None, "none", None)

    places = {p.place_name: p for p in econ.by_place}
    assert places["Home"].sessions_count == 1 and places["Home"].priced_sessions == 1
    assert (places["Home"].total_kwh, places["Home"].billing_kwh, places["Home"].total_cost) == (36.96, 40.66, 8.13)
    assert places["Unknown"].geofence_id is None and places["Unknown"].priced_sessions == 0
    assert (econ.kwh_split.priced_kwh, econ.kwh_split.estimated_kwh, econ.kwh_split.unpriced_kwh) == (0.0, 36.96, 36.96)
    econ_rows = {r.place_name: r for r in econ.sessions}
    assert econ_rows["Home"].paid_eur == 8.13 and econ_rows["Home"].cost_basis == "place_tariff"
    assert econ_rows[None].cost_basis == "none"


@pytest.mark.asyncio
async def test_session_away_from_every_place_is_unknown_and_unpriced(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _add_place(replay_sessionmaker, user.id)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80(*AWAY))
    rows = await _api_rows(replay_sessionmaker, vehicle_id)
    assert len(rows) == 1
    assert rows[0].geofence_id is None and rows[0].place_name is None
    assert rows[0].cost_basis == "none" and rows[0].estimated_cost_eur is None


@pytest.mark.asyncio
async def test_receipt_on_the_session_beats_the_place_tariff(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await _add_place(replay_sessionmaker, user.id)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())
    async with replay_sessionmaker() as s:
        row = (await s.execute(select(ChargingSession))).scalar_one()
        row.actual_cost_eur = 5.5
        await s.commit()
    rows = await _api_rows(replay_sessionmaker, vehicle_id)
    assert rows[0].cost_basis == "receipt" and rows[0].estimated_cost_eur == 5.5
    assert rows[0].place_name == "Home"


@pytest.mark.asyncio
async def test_manual_place_endpoint_sets_clears_and_hands_back_to_matching(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    home = await _add_place(replay_sessionmaker, user.id)
    work = await _add_place(replay_sessionmaker, user.id, name="Work", lat=AWAY[0], lon=AWAY[1], tariff="0.5000", loss=None)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())
    sid = (await sessions(replay_sessionmaker, vehicle_id))[0].id

    async with replay_sessionmaker() as s:                               # user says it was Work
        out = await set_charging_session_place(vehicle_id, sid, ChargingSessionPlaceSet(geofence_id=work.id), user, s)
    assert (out.place_name, out.place_manual, out.cost_basis, out.estimated_cost_eur) == ("Work", True, "place_tariff", 18.48)

    async with replay_sessionmaker() as s:                               # matching must leave it alone
        await match_vehicle_sessions(s, vehicle_id, user.id)
        await s.commit()
    assert (await sessions(replay_sessionmaker, vehicle_id))[0].geofence_id == work.id

    async with replay_sessionmaker() as s:                               # user says: Unknown, and stays Unknown
        out = await set_charging_session_place(vehicle_id, sid, ChargingSessionPlaceSet(geofence_id=None), user, s)
    assert out.geofence_id is None and out.place_manual and out.cost_basis == "none"
    async with replay_sessionmaker() as s:
        await match_vehicle_sessions(s, vehicle_id, user.id)
        await s.commit()
    assert (await sessions(replay_sessionmaker, vehicle_id))[0].geofence_id is None

    async with replay_sessionmaker() as s:                               # back to automatic: Home again
        out = await reset_charging_session_place(vehicle_id, sid, user, s)
    assert out.geofence_id == home.id and out.place_manual is False and out.cost_basis == "place_tariff"


@pytest.mark.asyncio
async def test_place_endpoint_rejects_other_peoples_geofences_and_vehicles(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())
    sid = (await sessions(replay_sessionmaker, vehicle_id))[0].id
    async with replay_sessionmaker() as s:
        stranger = User(id=uuid.uuid4(), email=f"{uuid.uuid4()}@example.com", password_hash="x")
        s.add(stranger)
        await s.commit()
    theirs = await _add_place(replay_sessionmaker, stranger.id)
    async with replay_sessionmaker() as s:
        with pytest.raises(HTTPException) as e:
            await set_charging_session_place(vehicle_id, sid, ChargingSessionPlaceSet(geofence_id=theirs.id), user, s)
        assert e.value.status_code == 404
        with pytest.raises(HTTPException) as e:
            await set_charging_session_place(vehicle_id, sid, ChargingSessionPlaceSet(geofence_id=None), stranger, s)
        assert e.value.status_code == 404


@pytest.mark.asyncio
async def test_script_matches_old_sessions_per_vehicle_dry_run_then_apply(replay_sessionmaker, vehicle_id, monkeypatch):
    """Sessions recorded before charging places existed: dry run writes nothing, --apply matches them
    (position from the row, else the nearest vehicle_positions row within 10 minutes of the start)."""
    from app.scripts import match_charging_places as script

    user = await _owner(replay_sessionmaker, vehicle_id)
    home = await _add_place(replay_sessionmaker, user.id)
    d = datetime(2026, 11, 1, 20, 0, tzinfo=timezone.utc)
    async with replay_sessionmaker() as s:
        s.add_all([
            # has its own coordinates, inside Home
            ChargingSession(user_vehicle_id=vehicle_id, session_start=d, session_end=d + timedelta(hours=3),
                            start_level=30, end_level=80, energy_kwh=38.5, latitude=HOME[0], longitude=HOME[1]),
            # no coordinates: the car's position 4 min after the start says Home
            ChargingSession(user_vehicle_id=vehicle_id, session_start=d + timedelta(days=1),
                            session_end=d + timedelta(days=1, hours=3), start_level=30, end_level=80, energy_kwh=38.5),
            VehiclePosition(user_vehicle_id=vehicle_id, captured_at=d + timedelta(days=1, minutes=4),
                            latitude=HOME[0], longitude=HOME[1]),
            # no coordinates and the only position is 30 min away: kept as is
            ChargingSession(user_vehicle_id=vehicle_id, session_start=d + timedelta(days=2),
                            session_end=d + timedelta(days=2, hours=3), start_level=30, end_level=80, energy_kwh=38.5),
            VehiclePosition(user_vehicle_id=vehicle_id, captured_at=d + timedelta(days=2, minutes=30),
                            latitude=HOME[0], longitude=HOME[1]),
            # away from every place
            ChargingSession(user_vehicle_id=vehicle_id, session_start=d + timedelta(days=3),
                            session_end=d + timedelta(days=3, hours=3), start_level=30, end_level=80, energy_kwh=38.5,
                            latitude=AWAY[0], longitude=AWAY[1]),
            # still open: not touched
            ChargingSession(user_vehicle_id=vehicle_id, session_start=d + timedelta(days=4), start_level=30,
                            latitude=HOME[0], longitude=HOME[1]),
        ])
        await s.commit()
    monkeypatch.setattr(script, "async_session", replay_sessionmaker)

    report = await script.run(vehicle_id, apply=False, since=None)
    assert (report.checked, report.matched, report.cleared, report.unchanged, report.no_position) == (4, 2, 0, 1, 1)
    assert all(x.geofence_id is None for x in await sessions(replay_sessionmaker, vehicle_id))   # dry run wrote nothing

    report = await script.run(vehicle_id, apply=True, since=None)
    assert (report.matched, report.unchanged, report.no_position) == (2, 1, 1)
    got = await sessions(replay_sessionmaker, vehicle_id)
    assert [x.geofence_id for x in got] == [home.id, home.id, None, None, None]

    with pytest.raises(SystemExit):
        await script.run(uuid.uuid4(), apply=False, since=None)         # unknown vehicle, nothing written


@pytest.mark.asyncio
async def test_missing_charging_place_columns_are_created_at_startup(replay_sessionmaker, vehicle_id):
    """An install that skipped migration b7c1d9e3f5a2 must still serve geofences and charging sessions."""
    engine = replay_sessionmaker.kw["bind"]
    async with engine.begin() as conn:
        for stmt in (
            "ALTER TABLE charging_sessions DROP COLUMN IF EXISTS place_manual",
            "ALTER TABLE charging_sessions DROP COLUMN IF EXISTS geofence_id",
            "ALTER TABLE geofences DROP COLUMN IF EXISTS is_charging_place",
            "ALTER TABLE geofences DROP COLUMN IF EXISTS charging_loss_pct",
            "ALTER TABLE geofences DROP COLUMN IF EXISTS tariff_eur_per_kwh",
        ):
            await conn.execute(text(stmt))
    assert await ensure_trip_edit_schema(engine, attempts=1) is True
    async with engine.connect() as conn:
        cols = (await conn.execute(text(
            "SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns "
            "WHERE (table_name='geofences' AND column_name IN ('tariff_eur_per_kwh','charging_loss_pct','is_charging_place')) "
            "OR (table_name='charging_sessions' AND column_name IN ('geofence_id','place_manual')) ORDER BY 1, 2"))).all()
    assert [(c.table_name, c.column_name) for c in cols] == [
        ("charging_sessions", "geofence_id"), ("charging_sessions", "place_manual"),
        ("geofences", "charging_loss_pct"), ("geofences", "is_charging_place"), ("geofences", "tariff_eur_per_kwh"),
    ]
    assert {c.column_name: c.is_nullable for c in cols}["place_manual"] == "NO"
    user = await _owner(replay_sessionmaker, vehicle_id)
    home = await _add_place(replay_sessionmaker, user.id)                 # the ORM writes the new columns
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())
    assert (await sessions(replay_sessionmaker, vehicle_id))[0].geofence_id == home.id


@pytest.mark.asyncio
async def test_manual_pick_rejects_a_geofence_that_is_not_a_charging_place(replay_sessionmaker, vehicle_id):
    user = await _owner(replay_sessionmaker, vehicle_id)
    parking = await _add_place(replay_sessionmaker, user.id, name="Work parking", lat=AWAY[0], lon=AWAY[1], charging=False)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())
    sid = (await sessions(replay_sessionmaker, vehicle_id))[0].id
    async with replay_sessionmaker() as s:
        with pytest.raises(HTTPException) as e:
            await set_charging_session_place(vehicle_id, sid, ChargingSessionPlaceSet(geofence_id=parking.id), user, s)
    assert e.value.status_code == 400


@pytest.mark.asyncio
async def test_reset_without_a_position_clears_the_old_manual_pick(replay_sessionmaker, vehicle_id):
    """Review of #257: a hand-entered session with no coordinates and no position row near its start
    cannot be matched; handing it back to automatic must not keep the manual place as if matched."""
    user = await _owner(replay_sessionmaker, vehicle_id)
    work = await _add_place(replay_sessionmaker, user.id, name="Work", lat=AWAY[0], lon=AWAY[1])
    async with replay_sessionmaker() as s:
        row = ChargingSession(user_vehicle_id=vehicle_id, session_start=datetime(2026, 1, 1, 8, 0, tzinfo=timezone.utc),
                              session_end=datetime(2026, 1, 1, 9, 0, tzinfo=timezone.utc), energy_kwh=10.0,
                              geofence_id=work.id, place_manual=True)
        s.add(row)
        await s.commit()
        sid = row.id
    async with replay_sessionmaker() as s:
        out = await reset_charging_session_place(vehicle_id, sid, user, s)
    assert out.geofence_id is None and out.place_manual is False and out.cost_basis == "none"


@pytest.mark.asyncio
async def test_a_hand_entered_charge_is_matched_like_a_collected_one(replay_sessionmaker, vehicle_id):
    """Review of #257: the "Add charge" form never reached the matcher."""
    from app.api.v1.analytics import create_charging_session
    from app.schemas.telemetry import ChargingSessionCreate
    user = await _owner(replay_sessionmaker, vehicle_id)
    home = await _add_place(replay_sessionmaker, user.id)
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())        # leaves positions at HOME
    async with replay_sessionmaker() as s:
        await create_charging_session(vehicle_id, ChargingSessionCreate(
            session_start=t("12:00"), session_end=t("13:00"), start_level=40, end_level=60, energy_kwh=15.4), s, user)
    rows = await _api_rows(replay_sessionmaker, vehicle_id)
    added = next(r for r in rows if r.energy_kwh == 15.4)
    assert added.geofence_id == home.id and added.cost_basis == "place_tariff" and added.place_manual is False


@pytest.mark.asyncio
async def test_a_duplicate_hand_entered_start_is_a_400_not_a_500(replay_sessionmaker, vehicle_id):
    """Review of #257: the flush before matching must stay inside the IntegrityError handler."""
    from app.api.v1.analytics import create_charging_session
    from app.schemas.telemetry import ChargingSessionCreate
    user = await _owner(replay_sessionmaker, vehicle_id)
    body = ChargingSessionCreate(session_start=t("12:00"), session_end=t("13:00"), energy_kwh=10.0)
    async with replay_sessionmaker() as s:
        await create_charging_session(vehicle_id, body, s, user)
    async with replay_sessionmaker() as s:
        with pytest.raises(HTTPException) as e:
            await create_charging_session(vehicle_id, body, s, user)
    assert e.value.status_code == 400


@pytest.mark.asyncio
async def test_a_place_that_stopped_being_a_charging_place_adds_no_loss_to_billing_kwh(replay_sessionmaker, vehicle_id):
    """Review of #257: the loss follows the flag, like the tariff."""
    from app.api.v1.analytics import get_charging_economics
    user = await _owner(replay_sessionmaker, vehicle_id)
    home = await _add_place(replay_sessionmaker, user.id)                  # 10 % loss, 0.20 tariff
    await replay(replay_sessionmaker, vehicle_id, _charge_32_to_80())
    async with replay_sessionmaker() as s:
        g = await s.get(Geofence, home.id)
        g.is_charging_place = False                                         # tariff and loss fields kept
        await s.commit()
    async with replay_sessionmaker() as s:
        econ = await get_charging_economics(vehicle_id, s, user, None, None)
    places = {p.place_name: p for p in econ.by_place}
    assert (places["Home"].total_kwh, places["Home"].billing_kwh, places["Home"].priced_sessions) == (36.96, 36.96, 0)
