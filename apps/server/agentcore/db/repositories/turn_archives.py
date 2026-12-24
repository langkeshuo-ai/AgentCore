"""Durable snapshots of conversation tails replaced by regenerate."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from agentcore.db.models import (
    Message,
    PausedTurnOutcomeRow,
    PausedTurnRow,
    TurnArchiveRow,
    TurnJournalRow,
    TurnLeaseRow,
    TurnMetricsRow,
    TurnStreamStateRow,
)
from agentcore.db.models._helpers import _new_uuid


class TurnArchiveRepository:
    def __init__(self, session: AsyncSession):
        self._session = session

    async def archive_tail(
        self, conversation_id: str, *, after_created_at: datetime, commit: bool = False
    ) -> str | None:
        messages = (
            (
                await self._session.execute(
                    select(Message)
                    .where(
                        Message.conversation_id == conversation_id,
                        Message.created_at > after_created_at,
                    )
                    .order_by(Message.created_at, Message.id)
                )
            )
            .scalars()
            .all()
        )
        if not messages:
            return None
        ids = [m.id for m in messages]
        journal = (
            (
                await self._session.execute(
                    select(TurnJournalRow).where(TurnJournalRow.turn_id.in_(ids))
                )
            )
            .scalars()
            .all()
        )
        stream = (
            (
                await self._session.execute(
                    select(TurnStreamStateRow).where(TurnStreamStateRow.turn_id.in_(ids))
                )
            )
            .scalars()
            .all()
        )
        paused = (
            (
                await self._session.execute(
                    select(PausedTurnRow).where(PausedTurnRow.message_id.in_(ids))
                )
            )
            .scalars()
            .all()
        )
        outcomes = (
            (
                await self._session.execute(
                    select(PausedTurnOutcomeRow).where(PausedTurnOutcomeRow.message_id.in_(ids))
                )
            )
            .scalars()
            .all()
        )
        leases = (
            (
                await self._session.execute(
                    select(TurnLeaseRow).where(TurnLeaseRow.message_id.in_(ids))
                )
            )
            .scalars()
            .all()
        )
        metrics = (
            (
                await self._session.execute(
                    select(TurnMetricsRow).where(TurnMetricsRow.turn_id.in_(ids))
                )
            )
            .scalars()
            .all()
        )

        def message_payload(row: Message) -> dict:
            return {
                "id": row.id,
                "conversation_id": row.conversation_id,
                "role": row.role,
                "content": row.content,
                "reasoning_content": row.reasoning_content,
                "usage": row.usage,
                "attachments": row.attachments,
                "agent_mentions": row.agent_mentions,
                "citations": row.citations,
                "evidence_ledger": row.evidence_ledger,
                "cost": row.cost,
                "trace_id": row.trace_id,
                "baseline_snapshot_id": row.baseline_snapshot_id,
                "created_at": row.created_at.isoformat() if row.created_at else None,
            }

        def row_payload(row, fields: tuple[str, ...]) -> dict:
            return {field: getattr(row, field) for field in fields}

        snapshot = {
            "messages": [message_payload(m) for m in messages],
            "journal": [
                row_payload(
                    r,
                    (
                        "turn_id",
                        "band",
                        "seq",
                        "kind",
                        "payload",
                        "ts",
                        "conversation_id",
                        "trace_id",
                    ),
                )
                for r in journal
            ],
            "stream_state": [
                row_payload(r, ("turn_id", "channel", "generation", "text")) for r in stream
            ],
            "paused": [
                row_payload(r, ("message_id", "conversation_id", "user_id", "frame", "trace_id"))
                for r in paused
            ],
            "paused_outcomes": [
                row_payload(
                    r,
                    (
                        "message_id",
                        "conversation_id",
                        "outcome",
                        "card_kind",
                        "checkpoint_id",
                        "decision",
                        "settled_by",
                    ),
                )
                for r in outcomes
            ],
            "leases": [
                row_payload(
                    r,
                    (
                        "message_id",
                        "conversation_id",
                        "user_id",
                        "owner_id",
                        "phase",
                        "meta",
                    ),
                )
                for r in leases
            ],
            "metrics": [
                row_payload(
                    r,
                    (
                        "turn_id",
                        "conversation_id",
                        "user_id",
                        "trace_id",
                        "kind",
                        "mode",
                        "status",
                        "finish_reason",
                        "error",
                        "error_code",
                        "error_type",
                        "rounds",
                        "duration_ms",
                        "delegated",
                        "workers",
                        "input_tokens",
                        "output_tokens",
                    ),
                )
                for r in metrics
            ],
        }
        archive = TurnArchiveRow(
            id=_new_uuid(),
            conversation_id=conversation_id,
            cutoff_at=after_created_at,
            snapshot=snapshot,
        )
        self._session.add(archive)
        if commit:
            await self._session.commit()
        else:
            await self._session.flush()
        return archive.id

    async def list_for_conversation(self, conversation_id: str) -> list[dict]:
        rows = (
            (
                await self._session.execute(
                    select(TurnArchiveRow)
                    .where(TurnArchiveRow.conversation_id == conversation_id)
                    .order_by(TurnArchiveRow.created_at.desc())
                )
            )
            .scalars()
            .all()
        )
        return [
            {
                "id": row.id,
                "conversation_id": row.conversation_id,
                "cutoff_at": row.cutoff_at.isoformat(),
                "created_at": row.created_at.isoformat(),
                **row.snapshot,
            }
            for row in rows
        ]
