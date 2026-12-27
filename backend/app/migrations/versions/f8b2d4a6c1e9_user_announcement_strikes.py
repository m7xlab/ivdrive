"""user announcement strike tracking (admin user emails)

Revision ID: f8b2d4a6c1e9
Revises: e7a1c2d3f4b5
Create Date: 2026-12-27

Adds admin-triggered announcement strike state: per-user credential and no-vehicle counters plus a
removal_reason, and per-invite "finish your sign-up" counters/flag for approved-but-unused invites.
After 3 strikes of a rule the user/invite is flagged for one-click admin removal (never auto-deleted).
"""
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "f8b2d4a6c1e9"
down_revision: Union[str, None] = "e7a1c2d3f4b5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("removal_reason", sa.String(length=40), nullable=True))
    op.add_column("users", sa.Column("cred_strikes", sa.Integer(), server_default="0", nullable=False))
    op.add_column("users", sa.Column("cred_strike_last_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("novehicle_strikes", sa.Integer(), server_default="0", nullable=False))
    op.add_column("users", sa.Column("novehicle_strike_last_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("invite_requests", sa.Column("finalize_strikes", sa.Integer(), server_default="0", nullable=False))
    op.add_column("invite_requests", sa.Column("finalize_strike_last_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("invite_requests", sa.Column("finalize_removal_flagged", sa.Boolean(), server_default="false", nullable=False))


def downgrade() -> None:
    op.drop_column("invite_requests", "finalize_removal_flagged")
    op.drop_column("invite_requests", "finalize_strike_last_at")
    op.drop_column("invite_requests", "finalize_strikes")
    op.drop_column("users", "novehicle_strike_last_at")
    op.drop_column("users", "novehicle_strikes")
    op.drop_column("users", "cred_strike_last_at")
    op.drop_column("users", "cred_strikes")
    op.drop_column("users", "removal_reason")
