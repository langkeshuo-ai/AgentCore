"""Explicit main/side delivery acceptance ledger (not another execution queue).

Revision ID: f9d3e5b7a1c2
Revises: e8c2d4a6f9b1
Create Date: 2026-12-07
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "f9d3e5b7a1c2"
down_revision: str | None = "e8c2d4a6f9b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "workspace_root_devices",
        sa.Column("user_id", postgresql.UUID(as_uuid=False), primary_key=True),
        sa.Column("root_id", sa.String(200), primary_key=True),
        sa.Column("device_id", sa.String(64), nullable=False),
    )
    op.create_table(
        "conversation_deliveries",
        sa.Column("request_id", postgresql.UUID(as_uuid=False), primary_key=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=False), nullable=False),
        sa.Column("source_conversation_id", postgresql.UUID(as_uuid=False),
                  sa.ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("target_conversation_id", postgresql.UUID(as_uuid=False),
                  sa.ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_message_ids", postgresql.JSONB(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("target_title", sa.Text(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("intent_hash", sa.String(64), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.Column("engine", sa.String(16), nullable=False),
        sa.Column("local_root_id", sa.String(200), nullable=True),
        sa.Column("local_subpath", sa.Text(), nullable=True),
        sa.Column("target_device_id", sa.String(64), nullable=True),
        sa.Column("user_message_id", postgresql.UUID(as_uuid=False), nullable=False, unique=True),
        sa.Column("message_id", postgresql.UUID(as_uuid=False), nullable=False, unique=True),
        sa.Column("trace_id", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("status in ('accepted','queued','processing','completed','failed','needs-confirmation')",
                           name="ck_conversation_deliveries_status"),
        sa.CheckConstraint("engine in ('cloud','sidecar')", name="ck_conversation_deliveries_engine"),
    )
    op.create_index("ix_conversation_deliveries_pending", "conversation_deliveries",
                    ["user_id", "target_device_id", "status"])


def downgrade() -> None:
    op.drop_table("conversation_deliveries")
    op.drop_table("workspace_root_devices")
