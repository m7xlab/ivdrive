"""Idempotent Battery Passport tier defaults (#222).

The documented self-host flow is `init_db` (ORM create_all) followed by `alembic stamp head`, so the
seed rows of migration a1b2c3d4e5g7 never run and `battery_tier_configs` stays empty: the admin page
shows no tiers and the monthly job finds no tier for anyone. Same problem and same fix as the AI tiers
(issue #203, app.services.ai_seed). Existing rows (admin edits) are never overwritten.
"""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

_TABLES = ("battery_tier_configs", "battery_user_overrides", "battery_soh_usage_log")

# Mirrors the seed in migration a1b2c3d4e5g7.
_SEED = text("""
    INSERT INTO battery_tier_configs
      (tier, pdf_enabled, alerts_enabled, resale_calc_enabled, estimate_frequency, min_confidence_required, monthly_price_eur, description)
    VALUES
      ('free', FALSE, FALSE, TRUE,  'weekly',  'medium', 0,
        'Free tier: live dashboard only. No PDF, no alerts.'),
      ('plus', TRUE,  TRUE,  TRUE,  'daily',   'medium', 0,
        'Plus tier: monthly Passport PDF, alerts, resale calc. €5/mo (placeholder).'),
      ('pro',  TRUE,  TRUE,  TRUE,  'daily',   'low',    0,
        'Pro tier: everything in Plus, faster estimates, lower confidence threshold. €12/mo (placeholder).')
    ON CONFLICT (tier) DO NOTHING
""")


async def ensure_battery_defaults(conn: AsyncConnection) -> bool:
    """Seed the three tiers if the battery ops tables exist. Returns False when they don't."""
    for table in _TABLES:
        if (await conn.execute(text("SELECT to_regclass(:t)"), {"t": f"public.{table}"})).scalar() is None:
            return False
    await conn.execute(_SEED)
    return True
