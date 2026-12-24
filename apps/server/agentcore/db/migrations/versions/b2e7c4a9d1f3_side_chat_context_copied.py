"""Snapshot a side chat's initial transcript from its owner conversation.

Revision ID: b2e7c4a9d1f3
Revises: c4e8a1f2b6d9
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b2e7c4a9d1f3"
down_revision: str | None = "c4e8a1f2b6d9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "conversations",
        sa.Column(
            "side_chat_context_copied",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("conversations", "side_chat_context_copied")
