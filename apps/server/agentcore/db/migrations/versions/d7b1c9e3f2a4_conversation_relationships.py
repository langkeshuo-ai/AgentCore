"""Persist organization and side-chat ownership without guessing old relationships.

Revision ID: d7b1c9e3f2a4
Revises: c6a9e2f4b8d1
Create Date: 2026-12-07
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "d7b1c9e3f2a4"
down_revision: str | None = "c6a9e2f4b8d1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_RELATIONS = (
    ("parent_conversation_id", "parent"),
    ("side_chat_owner_id", "side_owner"),
)


def upgrade() -> None:
    for column, suffix in _RELATIONS:
        # Nullable and no backfill: activity/run lineage never implies parentage.
        op.add_column(
            "conversations",
            sa.Column(column, postgresql.UUID(as_uuid=False), nullable=True),
        )
        op.create_foreign_key(
            f"fk_conversations_{suffix}", "conversations", "conversations",
            [column], ["id"], ondelete="SET NULL",
        )
        op.create_check_constraint(
            f"ck_conversations_{suffix}_not_self", "conversations", f"{column} <> id",
        )
        op.create_index(f"ix_conversations_{column}", "conversations", [column])


def downgrade() -> None:
    for column, suffix in reversed(_RELATIONS):
        op.drop_index(f"ix_conversations_{column}", table_name="conversations")
        op.drop_constraint(f"ck_conversations_{suffix}_not_self", "conversations", type_="check")
        op.drop_constraint(f"fk_conversations_{suffix}", "conversations", type_="foreignkey")
        op.drop_column("conversations", column)
