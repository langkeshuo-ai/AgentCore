"""Acceptance receipts for explicit transfers, not another execution runtime."""

from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from agentcore.db.base import Base


class ConversationDelivery(Base):
    __tablename__ = "conversation_deliveries"
    __table_args__ = (
        CheckConstraint(
            "status in ('accepted','queued','processing','completed','failed',"
            "'needs-confirmation')",
            name="ck_conversation_deliveries_status",
        ),
        CheckConstraint("engine in ('cloud','sidecar')", name="ck_conversation_deliveries_engine"),
        Index("ix_conversation_deliveries_pending", "user_id", "target_device_id", "status"),
    )

    request_id: Mapped[str] = mapped_column(PG_UUID(as_uuid=False), primary_key=True)
    user_id: Mapped[str] = mapped_column(PG_UUID(as_uuid=False), nullable=False)
    source_conversation_id: Mapped[str] = mapped_column(
        PG_UUID(as_uuid=False), ForeignKey("conversations.id", ondelete="CASCADE")
    )
    target_conversation_id: Mapped[str] = mapped_column(
        PG_UUID(as_uuid=False), ForeignKey("conversations.id", ondelete="CASCADE")
    )
    # Automatic records are passive material, never execution admission.
    automatic_event: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    source_message_ids: Mapped[list] = mapped_column(JSONB, nullable=False)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    target_title: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    intent_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    engine: Mapped[str] = mapped_column(String(16), nullable=False)
    local_root_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    local_subpath: Mapped[str | None] = mapped_column(Text, nullable=True)
    target_device_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # The assistant id is also the existing journal's turn_id. No second turn key.
    user_message_id: Mapped[str] = mapped_column(
        PG_UUID(as_uuid=False), nullable=False, unique=True
    )
    message_id: Mapped[str] = mapped_column(PG_UUID(as_uuid=False), nullable=False, unique=True)
    trace_id: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )
