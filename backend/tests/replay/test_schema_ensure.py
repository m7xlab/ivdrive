"""v1.3.12: the API and collector create the trip edit/delete schema themselves at startup."""
import asyncio

import pytest
from sqlalchemy import select, text

from app.models.telemetry import Trip
from app.services.schema_ensure import ensure_trip_edit_schema

from .test_trip_sync import _tr


async def _strip_to_v1311(engine):
    """What an install that has not run the v1.3.12 migration looks like."""
    async with engine.begin() as conn:
        await conn.execute(text("DROP TABLE IF EXISTS deleted_trips"))
        await conn.execute(text("DROP TABLE IF EXISTS battery_levels"))
        await conn.execute(text("ALTER TABLE trips DROP COLUMN IF EXISTS manually_edited"))
        await conn.execute(text("ALTER TABLE trips DROP COLUMN IF EXISTS edit_history"))
        await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS show_commands"))
        await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS token_version"))
        await conn.execute(text("UPDATE battery_health_analytics SET soh_pct = 0 WHERE soh_pct IS NULL"))
        await conn.execute(text("ALTER TABLE battery_health_analytics ALTER COLUMN soh_pct SET NOT NULL"))


async def _has(engine) -> tuple[int, int]:
    async with engine.connect() as conn:
        cols = (await conn.execute(text("SELECT count(*) FROM information_schema.columns WHERE table_name='trips' AND column_name IN ('manually_edited','edit_history')"))).scalar()
        tbl = (await conn.execute(text("SELECT count(*) FROM information_schema.tables WHERE table_name IN ('deleted_trips','battery_levels')"))).scalar()
        ucol = (await conn.execute(text("SELECT count(*) FROM information_schema.columns WHERE table_name='users' AND column_name IN ('show_commands','token_version')"))).scalar()
        nullable = (await conn.execute(text("SELECT count(*) FROM information_schema.columns WHERE table_name='battery_health_analytics' AND column_name='soh_pct' AND is_nullable='YES'"))).scalar()
    return cols, tbl + ucol + nullable          # tables (2) + users columns (2) + nullable (1)


@pytest.mark.asyncio
async def test_missing_schema_is_created_and_the_orm_works_afterwards(replay_sessionmaker, vehicle_id):
    engine = replay_sessionmaker.kw["bind"]
    await _strip_to_v1311(engine)
    assert await _has(engine) == (0, 0)
    assert await ensure_trip_edit_schema(engine, attempts=1) is True
    assert await _has(engine) == (2, 5)
    async with replay_sessionmaker() as s:                       # the ORM selects the new columns
        s.add(_tr(vehicle_id, "08:00", "08:30", 1, 11))
        await s.commit()
        t = (await s.execute(select(Trip))).scalars().one()
        assert t.manually_edited is False and t.edit_history is None
    from datetime import UTC, datetime
    from app.models.telemetry import BatteryLevel
    async with replay_sessionmaker() as s:                       # and the collector can write SoC points
        s.add(BatteryLevel(user_vehicle_id=vehicle_id, captured_at=datetime(2026, 12, 4, 8, tzinfo=UTC), soc_pct=64, source="public"))
        await s.commit()
        assert (await s.execute(select(BatteryLevel.soc_pct))).scalar_one() == 64


@pytest.mark.asyncio
async def test_existing_schema_is_left_alone_and_repeat_runs_are_harmless(replay_sessionmaker, vehicle_id):
    engine = replay_sessionmaker.kw["bind"]
    async with replay_sessionmaker() as s:
        s.add(_tr(vehicle_id, "08:00", "08:30", 1, 11))
        await s.commit()
    assert await ensure_trip_edit_schema(engine, attempts=1) is True
    assert await ensure_trip_edit_schema(engine, attempts=1) is True
    async with replay_sessionmaker() as s:
        assert len((await s.execute(select(Trip))).scalars().all()) == 1     # data untouched


@pytest.mark.asyncio
async def test_api_and_collector_starting_together_do_not_clash(replay_sessionmaker):
    engine = replay_sessionmaker.kw["bind"]
    await _strip_to_v1311(engine)
    results = await asyncio.gather(*[ensure_trip_edit_schema(engine, attempts=1) for _ in range(6)])
    assert all(results) and await _has(engine) == (2, 5)


@pytest.mark.asyncio
async def test_a_failing_database_never_raises(replay_sessionmaker):
    from sqlalchemy.ext.asyncio import create_async_engine
    broken = create_async_engine("postgresql+asyncpg://nobody:x@127.0.0.1:1/none")
    assert await ensure_trip_edit_schema(broken, attempts=1) is False
    await broken.dispose()


@pytest.mark.asyncio
async def test_statistics_view_survives_the_new_columns(replay_sessionmaker, vehicle_id):
    """v_trip_analytics selects t.*: adding columns to trips must not break it."""
    engine = replay_sessionmaker.kw["bind"]
    await _strip_to_v1311(engine)
    async with engine.begin() as conn:
        await conn.execute(text("CREATE VIEW v_probe AS SELECT t.*, 1 AS x FROM trips t"))
    assert await ensure_trip_edit_schema(engine, attempts=1) is True
    async with engine.connect() as conn:
        assert (await conn.execute(text("SELECT count(*) FROM v_probe"))).scalar() == 0


@pytest.mark.asyncio
async def test_a_missing_token_version_column_is_created_at_startup(replay_sessionmaker):
    """v1.4.0 shipped the column in a migration and in the repair list, but the check that decides whether
    any repair is needed did not look for it, so an install that skipped the migration was never repaired
    and every query touching users failed ("column users.token_version does not exist")."""
    engine = replay_sessionmaker.kw["bind"]
    async with engine.begin() as conn:
        await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS token_version"))
    assert await ensure_trip_edit_schema(engine, attempts=1) is True
    async with engine.connect() as conn:
        col = (await conn.execute(text(
            "SELECT column_default, is_nullable FROM information_schema.columns "
            "WHERE table_name='users' AND column_name='token_version'"))).one()
    assert col.is_nullable == "NO" and "1" in col.column_default
    # and the ORM can read users again (every login and every poll does)
    from app.models.user import User
    async with replay_sessionmaker() as s:
        s.add(User(email="selfrepair@example.com", password_hash="x"))
        await s.commit()
        assert (await s.execute(select(User.token_version).where(User.email == "selfrepair@example.com"))).scalar() == 1


def test_every_column_the_repair_adds_is_also_in_the_presence_check():
    """A statement in _STATEMENTS that _PRESENT does not look for is never executed on an install that
    has everything else (the early return), which is how token_version was missed."""
    import re
    from app.services import schema_ensure as se
    present = str(se._PRESENT)
    added = re.findall(r"ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)", "\n".join(se._STATEMENTS))
    missing = [f"{table}.{col}" for table, col in added if col not in present]
    created = re.findall(r"CREATE TABLE IF NOT EXISTS (\w+)", "\n".join(se._STATEMENTS))
    missing += [table for table in created if f"'{table}'" not in present]
    assert not missing, f"added by the repair but not checked by _PRESENT: {missing}"


@pytest.mark.asyncio
async def test_a_fresh_install_gets_the_migration_only_tables(replay_sessionmaker):
    """The documented fresh install (ORM create_all, then `alembic stamp head`) never ran the
    migrations that create the AI, Battery Passport and geocoding tables, so nine tables were
    missing on every fresh installation (2026-12-15). The startup repair creates them."""
    from sqlalchemy import text
    from app.services.schema_ensure import MIGRATION_ONLY_TABLE_NAMES, ensure_trip_edit_schema
    engine = replay_sessionmaker.kw["bind"]
    async with engine.connect() as conn:
        before = (await conn.execute(text(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = current_schema() "
            "AND table_name = ANY(:names)"), {"names": list(MIGRATION_ONLY_TABLE_NAMES)})).scalar_one()
    # Tables that have an ORM model by now (the Battery Passport ones since #256) are created by
    # create_all; the rest exist only as repair DDL and must be absent before the repair runs.
    from app.models.base import Base
    orm_made = sum(1 for t in MIGRATION_ONLY_TABLE_NAMES if t in Base.metadata.tables)
    assert before == orm_made and orm_made < len(MIGRATION_ONLY_TABLE_NAMES)
    assert await ensure_trip_edit_schema(engine) is True
    async with engine.connect() as conn:
        after = (await conn.execute(text(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = current_schema() "
            "AND table_name = ANY(:names)"), {"names": list(MIGRATION_ONLY_TABLE_NAMES)})).scalar_one()
        dedup = (await conn.execute(text(
            "SELECT count(*) FROM pg_indexes WHERE indexname = 'idx_queue_pending_dedup'"))).scalar_one()
        tiers = (await conn.execute(text("SELECT count(*) FROM battery_tier_configs"))).scalar_one()
        dims = (await conn.execute(text(
            "SELECT atttypmod FROM pg_attribute WHERE attrelid = 'ai_embeddings'::regclass AND attname = 'embedding'"))).scalar_one()
    assert after == len(MIGRATION_ONLY_TABLE_NAMES) and dedup == 1 and tiers == 3 and dims == 768
    assert await ensure_trip_edit_schema(engine) is True   # second run: nothing to do, no error


def test_every_migration_only_table_is_in_the_presence_check():
    from app.services import schema_ensure as se
    present = str(se._PRESENT)
    for name in se.MIGRATION_ONLY_TABLE_NAMES:
        assert f"'{name}'" in present, f"{name} is created by the repair but not checked for"
        assert f"CREATE TABLE IF NOT EXISTS {name} " in "\n".join(se._MIGRATION_ONLY_TABLES)


@pytest.mark.asyncio
async def test_a_postgres_without_pgvector_still_gets_every_other_repair(replay_sessionmaker, monkeypatch):
    """PR #253 review: one transaction for everything would roll back the sign-in repairs when the
    pgvector statements fail (no superuser, extension not installed)."""
    from sqlalchemy import text
    from app.services import schema_ensure as se
    monkeypatch.setattr(se, "_VECTOR_STATEMENTS", ("CREATE EXTENSION IF NOT EXISTS this_extension_does_not_exist",))
    engine = replay_sessionmaker.kw["bind"]
    async with engine.begin() as conn:                       # take the core repairs away first
        await conn.execute(text("ALTER TABLE users DROP COLUMN token_version"))
    assert await se.ensure_trip_edit_schema(engine) is True
    async with engine.connect() as conn:
        core = (await conn.execute(text(
            "SELECT count(*) FROM information_schema.columns WHERE table_name='users' AND column_name='token_version'"))).scalar_one()
        plain = (await conn.execute(text(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name = ANY(:n)"),
            {"n": [t for t in se.MIGRATION_ONLY_TABLE_NAMES if t != "ai_embeddings"]})).scalar_one()
        ai = (await conn.execute(text(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='ai_embeddings'"))).scalar_one()
    assert core == 1 and plain == len(se.MIGRATION_ONLY_TABLE_NAMES) - 1 and ai == 0


@pytest.mark.asyncio
async def test_a_missing_battery_levels_table_is_created_at_startup(replay_sessionmaker):
    """v1.5.0 (#247): the collector inserts into battery_levels on every poll, so an install that
    skipped the migration must get the table before the first poll."""
    engine = replay_sessionmaker.kw["bind"]
    async with engine.begin() as conn:
        await conn.execute(text("DROP TABLE IF EXISTS battery_levels"))
    assert await ensure_trip_edit_schema(engine, attempts=1) is True
    async with engine.connect() as conn:
        cols = (await conn.execute(text(
            "SELECT column_name FROM information_schema.columns WHERE table_name='battery_levels' ORDER BY ordinal_position"
        ))).scalars().all()
    assert cols == ["id", "user_vehicle_id", "captured_at", "soc_pct", "source"]


@pytest.mark.asyncio
async def test_the_refusal_reason_column_is_widened_and_the_reason_saves(replay_sessionmaker, vehicle_id):
    """#246: an install whose connector_sessions.needs_user_reauth_reason is still VARCHAR(255) (every
    install before v1.5.5) could not save the 291-character refused-sign-in reason, so a refused
    Reconnect ended in a database error. The startup repair widens it and the reason saves."""
    from app.models.vehicle import ConnectorSession
    from app.services.login_guard import REFUSED_LOGIN_REASON

    engine = replay_sessionmaker.kw["bind"]
    async with engine.begin() as conn:
        await conn.execute(text("ALTER TABLE connector_sessions ALTER COLUMN needs_user_reauth_reason TYPE VARCHAR(255)"))
    async with replay_sessionmaker() as s:
        s.add(ConnectorSession(user_vehicle_id=vehicle_id, status="auth_failed", needs_user_reauth_reason=REFUSED_LOGIN_REASON))
        with pytest.raises(Exception, match="value too long"):
            await s.commit()

    assert len(REFUSED_LOGIN_REASON) > 255
    assert await ensure_trip_edit_schema(engine) is True
    async with engine.connect() as conn:
        dtype = (await conn.execute(text(
            "SELECT data_type FROM information_schema.columns WHERE table_name = 'connector_sessions' "
            "AND column_name = 'needs_user_reauth_reason'"))).scalar_one()
    assert dtype == "text"
    async with replay_sessionmaker() as s:
        s.add(ConnectorSession(user_vehicle_id=vehicle_id, status="auth_failed", needs_user_reauth_reason=REFUSED_LOGIN_REASON))
        await s.commit()
        saved = (await s.execute(select(ConnectorSession.needs_user_reauth_reason)
                                 .where(ConnectorSession.user_vehicle_id == vehicle_id))).scalar_one()
    assert saved == REFUSED_LOGIN_REASON
