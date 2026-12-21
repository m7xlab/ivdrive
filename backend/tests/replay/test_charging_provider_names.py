"""Provider names are kept clean on write, listed per user, merged per user, and the stored ones are
cleaned once by migration d4f6b8a0c2e4. Scratch DB, synthetic names only."""

import importlib
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import select, text

from app.api.v1.analytics import ChargingSessionUpdate, create_charging_session, update_charging_session
from app.api.v1.vehicles import get_charging_providers, merge_charging_providers
from app.models.telemetry import ChargingSession
from app.models.user import User
from app.models.vehicle import UserVehicle
from app.schemas.telemetry import ChargingProviderMerge, ChargingSessionCreate

T0 = datetime(2026, 3, 1, 10, tzinfo=timezone.utc)


async def _owner(sm, vehicle_id) -> User:
    async with sm() as s:
        return (await s.execute(select(User).join(UserVehicle, UserVehicle.user_id == User.id)
                                .where(UserVehicle.id == vehicle_id))).scalar_one()


async def _other_user(sm) -> tuple[User, uuid.UUID]:
    async with sm() as s:
        user = User(id=uuid.uuid4(), email=f"{uuid.uuid4()}@t.local", password_hash="x")
        s.add(user)
        await s.flush()
        veh = UserVehicle(id=uuid.uuid4(), user_id=user.id, vin_hash=uuid.uuid4().hex, vin_encrypted="x",
                          battery_capacity_kwh=77.0)
        s.add(veh)
        await s.commit()
        return user, veh.id


async def _add(sm, vehicle_id, *names, start=T0):
    """One session per name, an hour apart; returns their ids."""
    ids = []
    async with sm() as s:
        for i, name in enumerate(names):
            row = ChargingSession(user_vehicle_id=vehicle_id, session_start=start + timedelta(hours=i),
                                  session_end=start + timedelta(hours=i, minutes=30), energy_kwh=10.0,
                                  provider_name=name)
            s.add(row)
            await s.flush()
            ids.append(row.id)
        await s.commit()
    return ids


async def _name(sm, session_id):
    async with sm() as s:
        return (await s.execute(select(ChargingSession.provider_name).where(ChargingSession.id == session_id))).scalar_one()


async def _create(sm, vehicle_id, user, provider, at):
    async with sm() as s:
        out = await create_charging_session(vehicle_id, ChargingSessionCreate(session_start=at, provider_name=provider), s, user)
    return out["id"]


async def _patch(sm, vehicle_id, user, session_id, **fields):
    async with sm() as s:
        await update_charging_session(vehicle_id, session_id, ChargingSessionUpdate(**fields), s, user)


@pytest.mark.asyncio
async def test_create_trims_empties_and_snaps_to_the_users_own_spelling(replay_sessionmaker, vehicle_id):
    sm = replay_sessionmaker
    user = await _owner(sm, vehicle_id)
    other, other_vehicle = await _other_user(sm)
    await _add(sm, vehicle_id, "ProviderA", "ProviderA", "Provider A")
    await _add(sm, other_vehicle, "ProviderB", "ProviderB")          # another user's spelling

    snapped = await _create(sm, vehicle_id, user, "  provider   a ", T0 + timedelta(days=1))
    blank = await _create(sm, vehicle_id, user, "   ", T0 + timedelta(days=2))
    empty = await _create(sm, vehicle_id, user, "", T0 + timedelta(days=3))
    new = await _create(sm, vehicle_id, user, "  Home   Wallbox ", T0 + timedelta(days=4))
    not_theirs = await _create(sm, vehicle_id, user, "providerb", T0 + timedelta(days=5))

    assert await _name(sm, snapped) == "ProviderA"          # the most used of the user's spellings
    assert await _name(sm, blank) is None
    assert await _name(sm, empty) is None
    assert await _name(sm, new) == "Home Wallbox"
    assert await _name(sm, not_theirs) == "providerb"       # never another user's spelling


@pytest.mark.asyncio
async def test_patch_clears_with_empty_and_snaps_without_counting_itself(replay_sessionmaker, vehicle_id):
    sm = replay_sessionmaker
    user = await _owner(sm, vehicle_id)
    a1, a2, single, target = await _add(sm, vehicle_id, "ProviderA", "ProviderA", "Provider-C", "Old")

    await _patch(sm, vehicle_id, user, target, provider_name=" provider a")
    assert await _name(sm, target) == "ProviderA"

    await _patch(sm, vehicle_id, user, target, provider_name="")
    assert await _name(sm, target) is None

    # The only "Provider-C" session may be re-spelled: its own old spelling does not decide.
    await _patch(sm, vehicle_id, user, single, provider_name="ProviderC")
    assert await _name(sm, single) == "ProviderC"

    # Leaving provider_name out keeps it.
    await _patch(sm, vehicle_id, user, a1, energy_kwh=12.0)
    assert await _name(sm, a1) == "ProviderA"


@pytest.mark.asyncio
async def test_saving_other_fields_never_respells_a_kept_legacy_spelling(replay_sessionmaker, vehicle_id):
    """The form sends provider_name on every save; an unchanged name is not snapped (review of #291)."""
    sm = replay_sessionmaker
    user = await _owner(sm, vehicle_id)
    await _add(sm, vehicle_id, "ProviderA", "ProviderA", "ProviderA")
    [legacy] = await _add(sm, vehicle_id, "provider a ", start=T0 + timedelta(days=1))

    await _patch(sm, vehicle_id, user, legacy, provider_name="provider a", actual_cost_eur=5.0)
    assert await _name(sm, legacy) == "provider a"          # cleaned, not merged into ProviderA

    await _patch(sm, vehicle_id, user, legacy, provider_name="PROVIDER A")   # retyped: snaps
    assert await _name(sm, legacy) == "ProviderA"


@pytest.mark.asyncio
async def test_providers_span_all_vehicles_of_the_same_user(replay_sessionmaker, vehicle_id):
    sm = replay_sessionmaker
    user = await _owner(sm, vehicle_id)
    async with sm() as s:
        second = UserVehicle(id=uuid.uuid4(), user_id=user.id, vin_hash=uuid.uuid4().hex, vin_encrypted="x",
                             battery_capacity_kwh=77.0)
        s.add(second)
        await s.commit()
    await _add(sm, vehicle_id, "Home", "Home")
    await _add(sm, second.id, "ProviderB")

    for vid in (vehicle_id, second.id):           # either car's picker lists both cars' providers
        async with sm() as s:
            rows = await get_charging_providers(vid, user, s)
        assert [(r.name, r.sessions_count) for r in rows] == [("Home", 2), ("ProviderB", 1)]
    # A charge on the first car typed as the second car's provider snaps to it.
    new = await _create(sm, vehicle_id, user, "providerb", T0 + timedelta(days=3))
    assert await _name(sm, new) == "ProviderB"


def test_the_user_wide_provider_list_is_never_served_from_the_per_vehicle_cache():
    """Writes invalidate one vehicle's cache; a list spanning all vehicles must not be cached (#291)."""
    from app.main import is_cacheable_vehicle_path

    assert not is_cacheable_vehicle_path("/api/v1/vehicles/veh-a/charging/providers")
    assert is_cacheable_vehicle_path("/api/v1/vehicles/veh-a/charging/sessions")
    assert is_cacheable_vehicle_path("/api/v1/vehicles/veh-a/analytics/charging-sessions")
    assert not is_cacheable_vehicle_path("/api/v1/vehicles/veh-a/analytics/charging-sessions/7/suggest-cost")
    assert not is_cacheable_vehicle_path("/api/v1/vehicles/veh-a/status")


@pytest.mark.asyncio
async def test_providers_endpoint_orders_by_use_with_counts_and_is_owner_only(replay_sessionmaker, vehicle_id):
    sm = replay_sessionmaker
    user = await _owner(sm, vehicle_id)
    other, other_vehicle = await _other_user(sm)
    await _add(sm, vehicle_id, "Home", "ProviderA", "ProviderA ", "provider a", None, "", start=T0)
    await _add(sm, vehicle_id, "Home", start=T0 + timedelta(days=10))
    await _add(sm, vehicle_id, "ProviderB", start=T0 + timedelta(days=20))
    await _add(sm, other_vehicle, "ProviderZ", "ProviderZ", "ProviderZ", "ProviderZ")

    async with sm() as s:
        rows = await get_charging_providers(vehicle_id, user, s)
    assert [(r.name, r.sessions_count) for r in rows] == [("ProviderA", 3), ("Home", 2), ("ProviderB", 1)]
    assert rows[0].provider_key == "providera"
    assert rows[0].spellings == {"ProviderA": 2, "provider a": 1}
    assert rows[1].last_used == T0 + timedelta(days=10)
    assert all(r.name != "ProviderZ" for r in rows)

    async with sm() as s:
        with pytest.raises(HTTPException) as e:
            await get_charging_providers(other_vehicle, user, s)      # someone else's vehicle
    assert e.value.status_code == 404


@pytest.mark.asyncio
async def test_merge_moves_every_spelling_for_this_user_only(replay_sessionmaker, vehicle_id):
    sm = replay_sessionmaker
    user = await _owner(sm, vehicle_id)
    other, other_vehicle = await _other_user(sm)
    typo = await _add(sm, vehicle_id, "ProvdierA", "provdier a ")
    keep = await _add(sm, vehicle_id, "ProviderA", "ProviderA", "Home", start=T0 + timedelta(days=1))
    foreign = await _add(sm, other_vehicle, "ProvdierA")

    async with sm() as s:
        out = await merge_charging_providers(vehicle_id, ChargingProviderMerge(source="ProvdierA", target="provider a"), user, s)
    assert (out.name, out.sessions_updated) == ("ProviderA", 2)      # target snaps to the user's spelling
    assert [await _name(sm, i) for i in typo + keep] == ["ProviderA"] * 4 + ["Home"]
    assert await _name(sm, foreign[0]) == "ProvdierA"

    # Same group: a rename, kept exactly as given.
    async with sm() as s:
        out = await merge_charging_providers(vehicle_id, ChargingProviderMerge(source="ProviderA", target="Provider-A"), user, s)
    assert (out.name, out.sessions_updated) == ("Provider-A", 4)

    async with sm() as s:
        with pytest.raises(HTTPException) as e:
            await merge_charging_providers(vehicle_id, ChargingProviderMerge(source="Nope", target="Home"), user, s)
    assert e.value.status_code == 404
    async with sm() as s:
        with pytest.raises(HTTPException) as e:
            await merge_charging_providers(other_vehicle, ChargingProviderMerge(source="ProvdierA", target="Home"), user, s)
    assert e.value.status_code == 404
    assert await _name(sm, foreign[0]) == "ProvdierA"


@pytest.mark.asyncio
async def test_cleanup_migration_trims_and_nulls_and_is_idempotent(replay_sessionmaker, vehicle_id):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    from app.services.charging_providers import clean_provider_name

    mig = importlib.import_module("app.migrations.versions.d4f6b8a0c2e4_clean_charging_provider_names")
    sm = replay_sessionmaker
    raw = ["ProviderA ", "  Provider \t A  ", "", "   ", "Home ", "ProviderA", None, "provider a", "Provider\u00a0\u00a0B\u2003"]
    ids = await _add(sm, vehicle_id, *raw)

    def run(sync_conn):
        mig_ops = Operations(MigrationContext.configure(sync_conn))
        with Operations.context(mig_ops.migration_context):
            mig.upgrade()

    async with sm() as s:
        conn = await s.connection()
        await conn.run_sync(run)
        await s.commit()
    expected = ["ProviderA", "Provider A", None, None, "Home", "ProviderA", None, "provider a", "Provider B"]   # no merging
    assert expected == [clean_provider_name(r) for r in raw]          # the same result as a write today
    assert [await _name(sm, i) for i in ids] == expected

    async with sm() as s:
        again = await s.execute(text(mig.CLEAN_PROVIDER_NAMES_SQL))
        await s.commit()
    assert again.rowcount == 0
    assert [await _name(sm, i) for i in ids] == expected
