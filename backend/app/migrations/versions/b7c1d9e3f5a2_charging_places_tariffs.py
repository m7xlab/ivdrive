"""charging places and per-place tariffs (#188 phase 1)

Revision ID: b7c1d9e3f5a2
Revises: f4a7c2d9e1b3
Create Date: 2026-12-15

geofences.is_charging_place / tariff_eur_per_kwh / charging_loss_pct: a user geofence that is a
charging place, with the price it charges and the charger-to-battery loss to bill for.
charging_sessions.geofence_id / place_manual: the place a closed session was matched to (NULL =
unknown) and whether the user set it by hand (matching never overwrites a manual assignment).

Every statement is IF NOT EXISTS: the API and collector create the same columns at startup
(app/services/schema_ensure.py), so this migration has nothing left to do on such an install.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "b7c1d9e3f5a2"
down_revision: Union[str, None] = "f4a7c2d9e1b3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE geofences ADD COLUMN IF NOT EXISTS tariff_eur_per_kwh NUMERIC(8,4);")
    op.execute("ALTER TABLE geofences ADD COLUMN IF NOT EXISTS charging_loss_pct NUMERIC(5,2);")
    op.execute("ALTER TABLE geofences ADD COLUMN IF NOT EXISTS is_charging_place BOOLEAN NOT NULL DEFAULT FALSE;")
    op.execute(
        "ALTER TABLE charging_sessions ADD COLUMN IF NOT EXISTS geofence_id UUID "
        "REFERENCES geofences(id) ON DELETE SET NULL;"
    )
    op.execute("ALTER TABLE charging_sessions ADD COLUMN IF NOT EXISTS place_manual BOOLEAN NOT NULL DEFAULT FALSE;")
    op.execute("CREATE INDEX IF NOT EXISTS ix_charging_sessions_geofence_id ON charging_sessions (geofence_id);")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_charging_sessions_geofence_id;")
    op.execute("ALTER TABLE charging_sessions DROP COLUMN IF EXISTS place_manual;")
    op.execute("ALTER TABLE charging_sessions DROP COLUMN IF EXISTS geofence_id;")
    op.execute("ALTER TABLE geofences DROP COLUMN IF EXISTS is_charging_place;")
    op.execute("ALTER TABLE geofences DROP COLUMN IF EXISTS charging_loss_pct;")
    op.execute("ALTER TABLE geofences DROP COLUMN IF EXISTS tariff_eur_per_kwh;")
