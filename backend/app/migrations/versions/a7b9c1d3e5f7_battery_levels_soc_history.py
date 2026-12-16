"""v1.5.0: immutable state-of-charge history (#247)

Revision ID: a7b9c1d3e5f7
Revises: f4a7c2d9e1b3
Create Date: 2026-12-15

battery_levels: one row per poll with the SoC the car reported at that instant. The collector only
ever inserts here. `charging_states.battery_pct` is refreshed in place while a same-state band grows
(a 07:43-08:25 band held the 08:25 value for the whole interval in the reporter's capture), so trip
start/end levels and the reconstruction of unseen movement read this table instead.

The API and the collector also create the table at startup (schema_ensure), so an install that skips
this migration keeps working; running it afterwards records the revision and changes nothing else.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "a7b9c1d3e5f7"
down_revision: Union[str, None] = "b7c1d9e3f5a2"   # after #188 phase 1 (one Alembic head)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS battery_levels (
            id BIGSERIAL PRIMARY KEY,
            user_vehicle_id UUID NOT NULL REFERENCES user_vehicles(id) ON DELETE CASCADE,
            captured_at TIMESTAMPTZ NOT NULL,
            soc_pct INTEGER NOT NULL,
            source VARCHAR(20) NOT NULL,
            CONSTRAINT uq_battery_levels_vehicle_captured UNIQUE (user_vehicle_id, captured_at)
        );
    """)
    op.execute("CREATE INDEX IF NOT EXISTS ix_battery_levels_user_vehicle_id ON battery_levels (user_vehicle_id);")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_battery_levels_vehicle_captured_at "
        "ON battery_levels (user_vehicle_id, captured_at);"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS battery_levels;")
