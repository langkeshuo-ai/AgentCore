"""Durable delivery claim and receipt projection onto existing turn facts."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from agentcore.db.models import (
    ConversationDelivery,
    Message,
    TurnJournalRow,
    TurnLeaseRow,
    TurnQueueItem,
)

DELIVERY_QUEUE_PREFIX = "delivery:"


async def reconcile_delivery(
    session: AsyncSession, row: ConversationDelivery
) -> ConversationDelivery:
    """Read facts only; never infer permission to replay an uncertain execution."""
    if row.automatic_event is not None:
        return row
    if row.status in {"completed", "failed"}:
        return row
    message = await session.get(Message, row.message_id)
    valid_message = (
        message is not None
        and message.conversation_id == row.target_conversation_id
        and message.role == "assistant"
        and message.trace_id == row.trace_id
    )
    status = (message.usage or {}).get("status") if valid_message else None
    terminal = (
        await session.execute(
            select(TurnJournalRow)
            .where(
                TurnJournalRow.turn_id == row.message_id,
                TurnJournalRow.conversation_id == row.target_conversation_id,
                TurnJournalRow.trace_id == row.trace_id,
                TurnJournalRow.kind == "turn_end",
            )
            .order_by(TurnJournalRow.created_at.desc(), TurnJournalRow.seq.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    finish = (terminal.payload or {}).get("finish_reason") if terminal else None
    projected = None
    usage = (message.usage or {}) if valid_message else {}
    if (
        status in {"failed", "incomplete"}
        or finish in {"error", "cancelled", "aborted", "interrupted"}
        or usage.get("error")
    ):
        projected = "failed"
    elif finish == "paused" or usage.get("paused"):
        # Durable ask/resume is waiting, not completed and not a lost worker.
        projected = "processing"
    elif status == "complete" or finish in {
        "stop",
        "end_turn",
        "max_rounds",
        "degraded",
        "unproductive",
    }:
        projected = "completed"
    elif row.status == "processing" or (row.engine == "sidecar" and row.status == "queued"):
        # Normal runtime facts only: the local FIFO can wait longer than a lease.
        cutoff = datetime.now(UTC) - timedelta(seconds=60)
        lease = await session.get(TurnLeaseRow, row.message_id)
        live = (
            lease is not None
            and lease.conversation_id == row.target_conversation_id
            and lease.user_id == row.user_id
            and lease.heartbeat_at >= cutoff
        )
        queued = None
        if row.engine == "sidecar":
            queued = (
                await session.execute(
                    select(TurnQueueItem.queue_id)
                    .where(
                        TurnQueueItem.engine == "sidecar",
                        TurnQueueItem.user_id == row.user_id,
                        TurnQueueItem.conversation_id == row.target_conversation_id,
                        TurnQueueItem.local_root_id == row.local_root_id,
                        TurnQueueItem.content == row.content,
                        TurnQueueItem.user_message_id == row.user_message_id,
                        TurnQueueItem.message_id == row.message_id,
                        TurnQueueItem.trace_id == row.trace_id,
                        TurnQueueItem.attachments == [],
                        TurnQueueItem.agent_mentions == [],
                        TurnQueueItem.requires_tools.is_(False),
                        TurnQueueItem.interjection_id.is_(None),
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
        if live:
            projected = "processing"
        elif queued:
            projected = "queued"
        elif row.updated_at < cutoff:
            projected = "needs-confirmation"
    if projected and row.status != projected:
        row.status = projected
        row.detail = (
            "未能确定已领取执行的结果；不会自动重投，请核对目标历史。"
            if projected == "needs-confirmation"
            else None
        )
        row.updated_at = datetime.now(UTC)
        await session.commit()
    return row
