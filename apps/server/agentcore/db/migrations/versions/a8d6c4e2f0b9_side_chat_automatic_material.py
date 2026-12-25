"""Linked-chat forward-only passive material and visible policy.

Revision ID: a8d6c4e2f0b9
Revises: f9d3e5b7a1c2
[INPUT]: Existing conversations and conversation_deliveries tables.
[OUTPUT]: Policy epoch/error and trusted automatic receipt provenance.
[POS]: Additive automatic-delivery migration; downgrade removes these columns.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "a8d6c4e2f0b9"
down_revision = "f9d3e5b7a1c2"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("conversations", sa.Column("side_chat_auto_delivery", postgresql.JSONB(), nullable=True))
    # Existing associations begin NOW, never from the conversation creation date.
    op.add_column("conversations", sa.Column(
        "side_chat_auto_delivery_started_at", sa.DateTime(timezone=True),
        nullable=False, server_default=sa.text("now()"),
    ))
    op.add_column("conversations", sa.Column("side_chat_auto_delivery_error", sa.Text(), nullable=True))
    op.add_column("conversation_deliveries", sa.Column("automatic_event", postgresql.JSONB(), nullable=True))


def downgrade():
    # Removing provenance while a receipt survives would let older code treat
    # passive material as manual execution admission. Never erase it silently.
    automatic_receipts = op.get_bind().execute(sa.text(
        "SELECT EXISTS (SELECT 1 FROM conversation_deliveries "
        "WHERE automatic_event IS NOT NULL)"
    )).scalar_one()
    if automatic_receipts:
        raise RuntimeError(
            "Automatic delivery receipts remain: stop producers/consumers, back up "
            "and review/archive automatic receipts and their FIFO rows before downgrade"
        )
    op.drop_column("conversation_deliveries", "automatic_event")
    op.drop_column("conversations", "side_chat_auto_delivery_error")
    op.drop_column("conversations", "side_chat_auto_delivery_started_at")
    op.drop_column("conversations", "side_chat_auto_delivery")
