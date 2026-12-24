"""persist tails replaced by regenerate"""
from collections.abc import Sequence
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "f9e4c7b2a1d8"
down_revision: str | None = "f9d3e5b7a1c2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "conversation_turn_archives",
        sa.Column("id", postgresql.UUID(as_uuid=False), nullable=False),
        sa.Column("conversation_id", postgresql.UUID(as_uuid=False), nullable=False),
        sa.Column("cutoff_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["conversation_id"], ["conversations.id"], ondelete="CASCADE", name="fk_turn_archives_conversation_id"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_turn_archives_conversation_created", "conversation_turn_archives", ["conversation_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_turn_archives_conversation_created", table_name="conversation_turn_archives")
    op.drop_table("conversation_turn_archives")
