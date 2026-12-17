"""connector_sessions.needs_user_reauth_reason: VARCHAR(255) -> TEXT

Revision ID: c3e5a7b9d1f2
Revises: a7b9c1d3e5f7
Create Date: 2026-12-17

The refused-sign-in explanation (login_guard.REFUSED_LOGIN_REASON) is 291 characters. Saving it
raised "value too long for type character varying(255)", so a refused Reconnect ended in a database
error instead of its 400 message and the old wrong-password banner stayed (#246). The column holds a
sentence shown to the user, not an identifier: TEXT. Also repaired at startup by schema_ensure.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c3e5a7b9d1f2"
down_revision: Union[str, None] = "a7b9c1d3e5f7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column("connector_sessions", "needs_user_reauth_reason",
                    existing_type=sa.String(length=255), type_=sa.Text(), existing_nullable=True)


def downgrade() -> None:
    op.execute("UPDATE connector_sessions SET needs_user_reauth_reason = left(needs_user_reauth_reason, 255)")
    op.alter_column("connector_sessions", "needs_user_reauth_reason",
                    existing_type=sa.Text(), type_=sa.String(length=255), existing_nullable=True)
