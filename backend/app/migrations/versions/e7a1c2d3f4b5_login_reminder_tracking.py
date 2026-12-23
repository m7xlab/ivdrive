"""login reminder tracking for admin monitoring

Revision ID: e7a1c2d3f4b5
Revises: d4f6b8a0c2e4
Create Date: 2026-12-23

Adds per-user dead-login reminder state: how many reminders were sent, when the last one went out,
and whether the user is flagged for admin removal after 3 reminders.
"""
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "e7a1c2d3f4b5"
down_revision: Union[str, None] = "d4f6b8a0c2e4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("login_reminder_count", sa.Integer(), server_default="0", nullable=False))
    op.add_column("users", sa.Column("login_reminder_last_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("login_removal_flagged", sa.Boolean(), server_default="false", nullable=False))


def downgrade() -> None:
    op.drop_column("users", "login_removal_flagged")
    op.drop_column("users", "login_reminder_last_at")
    op.drop_column("users", "login_reminder_count")
