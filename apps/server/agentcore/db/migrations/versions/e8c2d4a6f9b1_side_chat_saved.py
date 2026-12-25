"""Save a side chat to the index without cloning its Conversation.

Revision ID: e8c2d4a6f9b1
Revises: d7b1c9e3f2a4
Create Date: 2026-12-07
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e8c2d4a6f9b1"
down_revision: str | None = "d7b1c9e3f2a4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "conversations",
        sa.Column("side_chat_saved", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("conversations", "side_chat_saved")
