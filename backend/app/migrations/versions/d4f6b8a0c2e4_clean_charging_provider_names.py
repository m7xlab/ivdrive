"""charging_sessions.provider_name: trim, collapse inner whitespace, empty -> NULL

Revision ID: d4f6b8a0c2e4
Revises: c3e5a7b9d1f2
Create Date: 2026-12-21

The provider is free text, so stored names carried trailing spaces ("ProviderA "), doubled inner
spaces and empty strings. The API now cleans a name on write (services/charging_providers.py); this
cleans the rows written before. Whitespace only: different spellings ("Provider A" / "ProviderA",
case, typos) are NOT merged, within or across users. That is each user's own choice (the Merge
action in the provider picker). Idempotent: a second run matches no rows. Not undoable (the old
whitespace is not kept), so downgrade does nothing.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "d4f6b8a0c2e4"
down_revision: Union[str, None] = "c3e5a7b9d1f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Python's str.split() whitespace, so the stored result equals what clean_provider_name() writes.
_WS = r"[\s\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\u001c-\u001f]+"
_CLEAN = f"NULLIF(btrim(regexp_replace(provider_name, '{_WS}', ' ', 'g')), '')"

CLEAN_PROVIDER_NAMES_SQL = (
    f"UPDATE charging_sessions SET provider_name = {_CLEAN} "
    f"WHERE provider_name IS NOT NULL AND provider_name IS DISTINCT FROM {_CLEAN}"
)


def upgrade() -> None:
    op.execute(sa.text(CLEAN_PROVIDER_NAMES_SQL))


def downgrade() -> None:
    pass
