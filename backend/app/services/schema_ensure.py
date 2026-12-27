"""Startup repair for schema changes that would otherwise need a manual `alembic upgrade head`.

The documented upgrade flow asks operators to run migrations by hand. Anyone who forgets would get an
error on every query that touches `trips` the moment the ORM expects a new column. So the API and the
collector make sure the v1.3.12 trip edit/delete schema exists when they start. It is idempotent (the
same SQL as migration c5d7e9f1a3b4, which then has nothing left to do), serialized across the two
processes, and skipped entirely when the schema is already there.
"""
from __future__ import annotations

import asyncio
import logging

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

logger = logging.getLogger(__name__)

_LOCK_KEY = 73120001
_STATEMENTS = (
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS data_quality VARCHAR(30)",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS manually_edited BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS edit_history JSONB",
    """CREATE TABLE IF NOT EXISTS deleted_trips (
        id BIGSERIAL PRIMARY KEY,
        user_vehicle_id UUID NOT NULL REFERENCES user_vehicles(id) ON DELETE CASCADE,
        start_date TIMESTAMPTZ NOT NULL,
        end_date TIMESTAMPTZ,
        start_odometer DOUBLE PRECISION,
        end_odometer DOUBLE PRECISION,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS ix_deleted_trips_user_vehicle_id ON deleted_trips (user_vehicle_id)",
    # v1.3.14 (migration d6e8f0a2b4c6): every login reads users.*, so a missing column would break sign-in
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS show_commands BOOLEAN NOT NULL DEFAULT FALSE",
    # v1.4.0 (migration d2b5f1c8e3a0): session revocation; tokens carry this number.
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1",
    # admin monitoring (migration e7a1c2d3f4b5): dead-login reminder tracking
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS login_reminder_count INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS login_reminder_last_at TIMESTAMPTZ",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS login_removal_flagged BOOLEAN NOT NULL DEFAULT FALSE",
    # admin user announcements (migration f8b2d4a6c1e9): per-rule strike tracking + removal reason
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS removal_reason VARCHAR(40)",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS cred_strikes INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS cred_strike_last_at TIMESTAMPTZ",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS novehicle_strikes INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS novehicle_strike_last_at TIMESTAMPTZ",
    "ALTER TABLE invite_requests ADD COLUMN IF NOT EXISTS finalize_strikes INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE invite_requests ADD COLUMN IF NOT EXISTS finalize_strike_last_at TIMESTAMPTZ",
    "ALTER TABLE invite_requests ADD COLUMN IF NOT EXISTS finalize_removal_flagged BOOLEAN NOT NULL DEFAULT FALSE",
    # v1.3.15 (migration e7f9a1b3c5d7): a method with no result is stored as NULL, not 0 %
    "ALTER TABLE battery_health_analytics ALTER COLUMN soh_pct DROP NOT NULL",
    # #246: the refused-sign-in reason is 291 chars; VARCHAR(255) made the refusal path crash.
    "ALTER TABLE connector_sessions ADD COLUMN IF NOT EXISTS needs_user_reauth_reason TEXT",
    "ALTER TABLE connector_sessions ALTER COLUMN needs_user_reauth_reason TYPE TEXT",
    # #188 phase 1 (migration b7c1d9e3f5a2): charging places and per-place tariffs. The API reads
    # these on every geofence / charging-session query and the collector writes geofence_id when a
    # session closes, so both must exist before either process serves its first request.
    "ALTER TABLE geofences ADD COLUMN IF NOT EXISTS tariff_eur_per_kwh NUMERIC(8,4)",
    "ALTER TABLE geofences ADD COLUMN IF NOT EXISTS charging_loss_pct NUMERIC(5,2)",
    "ALTER TABLE geofences ADD COLUMN IF NOT EXISTS is_charging_place BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE charging_sessions ADD COLUMN IF NOT EXISTS geofence_id UUID REFERENCES geofences(id) ON DELETE SET NULL",
    "ALTER TABLE charging_sessions ADD COLUMN IF NOT EXISTS place_manual BOOLEAN NOT NULL DEFAULT FALSE",
    "CREATE INDEX IF NOT EXISTS ix_charging_sessions_geofence_id ON charging_sessions (geofence_id)",
    # v1.5.0 (migration a7b9c1d3e5f7): immutable SoC history, written by the collector on every poll (#247)
    """CREATE TABLE IF NOT EXISTS battery_levels (
        id BIGSERIAL PRIMARY KEY,
        user_vehicle_id UUID NOT NULL REFERENCES user_vehicles(id) ON DELETE CASCADE,
        captured_at TIMESTAMPTZ NOT NULL,
        soc_pct INTEGER NOT NULL,
        source VARCHAR(20) NOT NULL,
        CONSTRAINT uq_battery_levels_vehicle_captured UNIQUE (user_vehicle_id, captured_at)
    )""",
    "CREATE INDEX IF NOT EXISTS ix_battery_levels_user_vehicle_id ON battery_levels (user_vehicle_id)",
    "CREATE INDEX IF NOT EXISTS ix_battery_levels_vehicle_captured_at ON battery_levels (user_vehicle_id, captured_at)",
)

# Tables that only ever existed as migration DDL (no ORM model). The documented fresh install is
# `init_db` (ORM create_all) followed by `alembic stamp head`, which records those migrations as
# applied without running them, so a fresh installation had none of these nine tables: the AI
# assistant's embeddings and queue, missed-intent logging, the Battery Passport tier/estimate/alert
# tables and the geocoding cache all failed with "relation does not exist" (found 2026-12-15 when CI
# first ran the queue tests). Shapes copied from a migrated production database; every statement is
# IF NOT EXISTS, so an installation that ran the migrations is left alone.
_MIGRATION_ONLY_TABLES = (
    "CREATE EXTENSION IF NOT EXISTS vector",
    """CREATE TABLE IF NOT EXISTS geocoded_locations (
    latitude NUMERIC(9, 6) NOT NULL,
    longitude NUMERIC(9, 6) NOT NULL,
    display_name VARCHAR NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (latitude, longitude)
    )""",
    "CREATE INDEX IF NOT EXISTS ix_geocoded_coords ON geocoded_locations USING btree (latitude, longitude)",
    """CREATE TABLE IF NOT EXISTS ai_embeddings (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    vehicle_id UUID,
    content_type VARCHAR(50) NOT NULL,
    content_id VARCHAR(100) NOT NULL,
    content_hash VARCHAR(64) NOT NULL,
    chunk_index INTEGER NOT NULL DEFAULT 0,
    content_chunk TEXT NOT NULL,
    embedding vector(768),
    extra_metadata JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    embedding_provider VARCHAR(50) NOT NULL DEFAULT 'gemini-embedding-001'::character varying,
    embedding_model VARCHAR(100) NOT NULL DEFAULT 'gemini-embedding-001@768'::character varying,
    PRIMARY KEY (id),
    CONSTRAINT ai_embeddings_content_type_content_id_chunk_index_key UNIQUE (content_type, content_id, chunk_index),
    CONSTRAINT ai_embeddings_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )""",
    "CREATE INDEX IF NOT EXISTS idx_embeddings_embedding ON ai_embeddings USING hnsw (embedding vector_cosine_ops) WITH (m='16', ef_construction='200')",
    "CREATE INDEX IF NOT EXISTS idx_embeddings_user_content ON ai_embeddings USING btree (user_id, content_type)",
    "CREATE INDEX IF NOT EXISTS idx_embeddings_vehicle ON ai_embeddings USING btree (vehicle_id) WHERE (vehicle_id IS NOT NULL)",
    """CREATE TABLE IF NOT EXISTS ai_embeddings_queue (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    vehicle_id UUID,
    content_type VARCHAR(50) NOT NULL,
    content_id VARCHAR(100) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'::character varying,
    priority INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (id),
    CONSTRAINT ai_embeddings_queue_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )""",
    "CREATE INDEX IF NOT EXISTS idx_queue_status ON ai_embeddings_queue USING btree (status, priority, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_queue_user ON ai_embeddings_queue USING btree (user_id)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_pending_dedup ON ai_embeddings_queue USING btree (content_type, content_id) WHERE ((status)::text = 'pending'::text)",
    """CREATE TABLE IF NOT EXISTS ai_missed_intents (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    query TEXT NOT NULL,
    session_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (id),
    CONSTRAINT ai_missed_intents_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )""",
    "CREATE INDEX IF NOT EXISTS idx_missed_intents_user_created ON ai_missed_intents USING btree (user_id, created_at DESC)",
    """CREATE TABLE IF NOT EXISTS battery_soh_estimates (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    user_vehicle_id UUID NOT NULL,
    estimated_at TIMESTAMPTZ NOT NULL,
    method VARCHAR(30) NOT NULL,
    soh_pct NUMERIC(5, 2) NOT NULL,
    estimated_kwh NUMERIC(6, 2),
    sample_count INTEGER,
    inputs_json JSONB,
    anomalies_json JSONB,
    confidence VARCHAR(10),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (id),
    CONSTRAINT battery_soh_estimates_confidence_check CHECK ((confidence IS NULL OR confidence IN ('high', 'medium', 'low'))),
    CONSTRAINT battery_soh_estimates_method_check CHECK (method IN ('capacity', 'throughput', 'resistance', 'aggregate')),
    CONSTRAINT battery_soh_estimates_user_vehicle_id_fkey FOREIGN KEY (user_vehicle_id) REFERENCES user_vehicles(id) ON DELETE CASCADE
    )""",
    "CREATE INDEX IF NOT EXISTS ix_battery_soh_estimates_method ON battery_soh_estimates USING btree (method)",
    "CREATE INDEX IF NOT EXISTS ix_battery_soh_estimates_vehicle_time ON battery_soh_estimates USING btree (user_vehicle_id, estimated_at DESC)",
    """CREATE TABLE IF NOT EXISTS battery_soh_alerts (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    user_vehicle_id UUID NOT NULL,
    alert_type VARCHAR(50) NOT NULL,
    severity VARCHAR(10) NOT NULL,
    soh_before NUMERIC(5, 2),
    soh_after NUMERIC(5, 2),
    delta_pct NUMERIC(5, 2),
    message TEXT,
    detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    acknowledged_at TIMESTAMPTZ,
    acknowledged_by UUID,
    PRIMARY KEY (id),
    CONSTRAINT battery_soh_alerts_acknowledged_by_fkey FOREIGN KEY (acknowledged_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT battery_soh_alerts_alert_type_check CHECK (alert_type IN ('sudden_drop', 'degradation_acceleration', 'low_confidence', 'invalid_data')),
    CONSTRAINT battery_soh_alerts_severity_check CHECK (severity IN ('info', 'warn', 'critical')),
    CONSTRAINT battery_soh_alerts_user_vehicle_id_fkey FOREIGN KEY (user_vehicle_id) REFERENCES user_vehicles(id) ON DELETE CASCADE
    )""",
    "CREATE INDEX IF NOT EXISTS ix_battery_soh_alerts_open ON battery_soh_alerts USING btree (user_vehicle_id) WHERE (acknowledged_at IS NULL)",
    "CREATE INDEX IF NOT EXISTS ix_battery_soh_alerts_vehicle ON battery_soh_alerts USING btree (user_vehicle_id)",
    """CREATE TABLE IF NOT EXISTS battery_tier_configs (
    tier VARCHAR(20) NOT NULL,
    pdf_enabled BOOLEAN NOT NULL DEFAULT false,
    alerts_enabled BOOLEAN NOT NULL DEFAULT false,
    resale_calc_enabled BOOLEAN NOT NULL DEFAULT false,
    estimate_frequency VARCHAR(20) NOT NULL DEFAULT 'weekly'::character varying,
    min_confidence_required VARCHAR(10) NOT NULL DEFAULT 'medium'::character varying,
    monthly_price_eur NUMERIC(8, 2) NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT ''::text,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tier),
    CONSTRAINT battery_tier_configs_estimate_frequency_check CHECK (estimate_frequency IN ('daily', 'weekly', 'monthly')),
    CONSTRAINT battery_tier_configs_min_confidence_required_check CHECK (min_confidence_required IN ('low', 'medium', 'high')),
    CONSTRAINT battery_tier_configs_tier_check CHECK (tier IN ('free', 'plus', 'pro'))
    )""",
    """CREATE TABLE IF NOT EXISTS battery_user_overrides (
    user_id UUID NOT NULL,
    tier_override VARCHAR(20),
    pdf_enabled_override BOOLEAN,
    alerts_enabled_override BOOLEAN,
    note TEXT,
    updated_by_user_id UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id),
    CONSTRAINT battery_user_overrides_tier_override_check CHECK ((tier_override IS NULL OR tier_override IN ('free', 'plus', 'pro'))),
    CONSTRAINT battery_user_overrides_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT battery_user_overrides_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )""",
    """CREATE TABLE IF NOT EXISTS battery_soh_usage_log (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    user_id UUID,
    user_vehicle_id UUID,
    event_type VARCHAR(30) NOT NULL,
    event_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    soh_pct NUMERIC(5, 2),
    confidence VARCHAR(10),
    metadata_json JSONB,
    PRIMARY KEY (id),
    CONSTRAINT battery_soh_usage_log_event_type_check CHECK (event_type IN ('estimate_generated', 'pdf_sent', 'alert_fired', 'admin_override', 'tier_change')),
    CONSTRAINT battery_soh_usage_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT battery_soh_usage_log_user_vehicle_id_fkey FOREIGN KEY (user_vehicle_id) REFERENCES user_vehicles(id) ON DELETE SET NULL
    )""",
    "CREATE INDEX IF NOT EXISTS ix_battery_soh_usage_log_event_type ON battery_soh_usage_log USING btree (event_type)",
    "CREATE INDEX IF NOT EXISTS ix_battery_soh_usage_log_user_time ON battery_soh_usage_log USING btree (user_id, event_at DESC)",
    "CREATE INDEX IF NOT EXISTS ix_battery_soh_usage_log_vehicle_time ON battery_soh_usage_log USING btree (user_vehicle_id, event_at DESC)",

    """INSERT INTO battery_tier_configs
         (tier, pdf_enabled, alerts_enabled, resale_calc_enabled, estimate_frequency, min_confidence_required, monthly_price_eur, description)
       VALUES
         ('free', FALSE, FALSE, TRUE,  'weekly', 'medium', 0, 'Free tier: live dashboard only. No PDF, no alerts.'),
         ('plus', TRUE,  TRUE,  TRUE,  'daily',  'medium', 0, 'Plus tier: monthly Passport PDF, alerts, resale calc.'),
         ('pro',  TRUE,  TRUE,  TRUE,  'daily',  'low',    0, 'Pro tier: everything in Plus, faster estimates, lower confidence threshold.')
       ON CONFLICT (tier) DO NOTHING""",
)
MIGRATION_ONLY_TABLE_NAMES = (
    "geocoded_locations", "ai_embeddings", "ai_embeddings_queue", "ai_missed_intents", "battery_soh_estimates",
    "battery_soh_alerts", "battery_tier_configs", "battery_user_overrides", "battery_soh_usage_log",
)

_PRESENT = text("""
    SELECT
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'trips'
          AND column_name IN ('data_quality', 'manually_edited', 'edit_history')) AS cols,
      (SELECT count(*) FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name IN ('deleted_trips', 'battery_levels')) AS tbl,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'battery_levels'
          AND column_name IN ('user_vehicle_id', 'captured_at', 'soc_pct', 'source')) AS blcol,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'users'
          AND column_name IN ('show_commands', 'token_version',
                               'login_reminder_count', 'login_reminder_last_at', 'login_removal_flagged')) AS ucol,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'battery_health_analytics'
          AND column_name = 'soh_pct' AND is_nullable = 'YES') AS soh_nullable,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'connector_sessions'
          AND column_name = 'needs_user_reauth_reason' AND data_type = 'text') AS reason_text,
      (SELECT count(*) FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name IN (
          'geocoded_locations', 'ai_embeddings', 'ai_embeddings_queue', 'ai_missed_intents', 'battery_soh_estimates',
          'battery_soh_alerts', 'battery_tier_configs', 'battery_user_overrides', 'battery_soh_usage_log')) AS mtbl,
      (SELECT count(*) FROM pg_indexes
        WHERE schemaname = current_schema() AND indexname = 'idx_queue_pending_dedup') AS dedup_idx,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'geofences'
          AND column_name IN ('tariff_eur_per_kwh', 'charging_loss_pct', 'is_charging_place')) AS gcol,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'charging_sessions'
          AND column_name IN ('geofence_id', 'place_manual')) AS cscol,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'users'
          AND column_name IN ('removal_reason', 'cred_strikes', 'cred_strike_last_at',
                               'novehicle_strikes', 'novehicle_strike_last_at')) AS acol,
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'invite_requests'
          AND column_name IN ('finalize_strikes', 'finalize_strike_last_at', 'finalize_removal_flagged')) AS icol
""")


# pgvector is not a trusted extension: creating it needs a superuser and the package on the server.
# Those statements run in their own transaction so that a Postgres without pgvector still gets the
# sign-in repairs and the eight plain tables (review of PR #253).
_VECTOR_STATEMENTS = tuple(
    s for s in _MIGRATION_ONLY_TABLES
    if "CREATE EXTENSION" in s or "ai_embeddings (" in s or " ON ai_embeddings " in s
)
_PLAIN_STATEMENTS = tuple(s for s in _MIGRATION_ONLY_TABLES if s not in _VECTOR_STATEMENTS)


async def _run_group(engine: AsyncEngine, statements: tuple[str, ...]) -> None:
    """One transaction per group: every statement is IF NOT EXISTS, so a repeat is harmless and a
    failing group never rolls back another."""
    async with engine.begin() as conn:
        await conn.execute(text("SET LOCAL lock_timeout = '10s'"))
        await conn.execute(text(f"SELECT pg_advisory_xact_lock({_LOCK_KEY})"))
        for stmt in statements:
            await conn.execute(text(stmt))


async def ensure_trip_edit_schema(engine: AsyncEngine, attempts: int = 3) -> bool:
    """True when the columns every login needs are in place afterwards. Never raises: the app should
    still start. The migration-only tables are created on a best-effort basis (logged, not fatal)."""
    for attempt in range(1, attempts + 1):
        try:
            async with engine.connect() as conn:
                row = (await conn.execute(_PRESENT)).one()
            core_ok = (row.cols == 3 and row.tbl == 2 and row.ucol == 5 and row.soh_nullable == 1
                       and row.reason_text == 1                # refusal reason fits (#246)
                       and row.gcol == 3 and row.cscol == 2    # charging places (#188)
                       and row.acol == 5 and row.icol == 3     # admin user-announcement strikes
                       and row.blcol == 4)                     # deleted_trips + battery_levels with its four columns (#247)
            tables_ok = row.mtbl == len(MIGRATION_ONLY_TABLE_NAMES) and row.dedup_idx == 1
            if core_ok and tables_ok:
                return True
            if not core_ok:
                await _run_group(engine, _STATEMENTS)
                logger.warning("Schema additions (trip edit/delete, users.show_commands, users.token_version, "
                               "nullable SoH) were missing and have been created.")
            if not tables_ok:
                await _run_group(engine, _PLAIN_STATEMENTS)
                try:
                    await _run_group(engine, _VECTOR_STATEMENTS)
                    logger.warning("Migration-only tables (AI, Battery Passport, geocoding) were missing and have been created.")
                except Exception as exc:  # noqa: BLE001
                    logger.error("The AI tables (ai_embeddings) could not be created: %s. Install the pgvector "
                                 "extension (the pgvector/pgvector image has it) or run `alembic upgrade head` "
                                 "as a superuser; everything else was repaired.", exc)
            return True
        except Exception:  # noqa: BLE001
            logger.warning("ensure_trip_edit_schema attempt %d/%d failed", attempt, attempts, exc_info=attempt == attempts)
            if attempt < attempts:
                await asyncio.sleep(3)
    return False
