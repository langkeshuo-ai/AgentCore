"""Read and fork immutable tails saved before conversation regeneration."""

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from agentcore.api.dependencies import AuthUser, get_conversation_repo
from agentcore.api.schemas.conversations import ConversationSummary, conversation_summary_from_orm
from agentcore.core.errors import NotFoundError
from agentcore.db.repositories import ConversationRepository, TurnArchiveRepository

router = APIRouter(prefix="/conversations", tags=["conversations"])


class TurnArchiveSummary(BaseModel):
    id: str
    conversation_id: str
    cutoff_at: str
    created_at: str
    message_count: int


class TurnArchiveDetail(TurnArchiveSummary):
    messages: list[dict[str, Any]]
    journal: list[dict[str, Any]] = Field(default_factory=list)
    stream_state: list[dict[str, Any]] = Field(default_factory=list)
    paused: list[dict[str, Any]] = Field(default_factory=list)
    paused_outcomes: list[dict[str, Any]] = Field(default_factory=list)
    leases: list[dict[str, Any]] = Field(default_factory=list)
    metrics: list[dict[str, Any]] = Field(default_factory=list)


class CopyTurnArchiveRequest(BaseModel):
    title: str | None = Field(default=None, max_length=200)


def _summary(row: dict) -> TurnArchiveSummary:
    return TurnArchiveSummary(
        id=row["id"],
        conversation_id=row["conversation_id"],
        cutoff_at=row["cutoff_at"],
        created_at=row["created_at"],
        message_count=len(row.get("messages", [])),
    )


async def _owned_archive(
    conversation_id: str,
    archive_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository,
) -> tuple[object, dict]:
    conversation = await conv_repo.get_by_id(conversation_id, user_id=user.user_id)
    if conversation is None:
        raise NotFoundError("对话不存在")
    rows = await TurnArchiveRepository(conv_repo._session).list_for_conversation(conversation_id)
    row = next((item for item in rows if item["id"] == archive_id), None)
    if row is None:
        raise NotFoundError("历史轮次不存在")
    return conversation, row


@router.get("/{conversation_id}/turn-archives", response_model=list[TurnArchiveSummary])
async def list_turn_archives(
    conversation_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
) -> list[TurnArchiveSummary]:
    conversation = await conv_repo.get_by_id(conversation_id, user_id=user.user_id)
    if conversation is None:
        raise NotFoundError("对话不存在")
    rows = await TurnArchiveRepository(conv_repo._session).list_for_conversation(conversation_id)
    return [_summary(row) for row in rows]


@router.get(
    "/{conversation_id}/turn-archives/{archive_id}",
    response_model=TurnArchiveDetail,
)
async def get_turn_archive(
    conversation_id: str,
    archive_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
) -> TurnArchiveDetail:
    _, row = await _owned_archive(conversation_id, archive_id, user, conv_repo)
    return TurnArchiveDetail(**row, message_count=len(row.get("messages", [])))


@router.post(
    "/{conversation_id}/turn-archives/{archive_id}/copy",
    response_model=ConversationSummary,
    status_code=201,
)
async def copy_turn_archive(
    conversation_id: str,
    archive_id: str,
    body: CopyTurnArchiveRequest,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
) -> ConversationSummary:
    source, archive = await _owned_archive(conversation_id, archive_id, user, conv_repo)
    title = (body.title or f"{(source.title or '新对话').strip()}（历史轮次）").strip()
    new_conversation = await conv_repo.create(
        user_id=user.user_id,
        title=title,
        folder_id=source.folder_id,
        local_container_root_id=source.local_container_root_id,
        permission_axes=dict(source.permission_axes or {}),
        assembly_id=getattr(source, "assembly_id", None),
        model_override=(
            dict(source.model_override)
            if isinstance(getattr(source, "model_override", None), dict)
            else None
        ),
        delegate_mode=bool(getattr(source, "delegate_mode", False)),
    )
    # Copy content-level facts only. Runtime journal/lease state is not executable in a new chat.
    from agentcore.db.repositories import MessageRepository

    message_repo = MessageRepository(conv_repo._session)
    for message in archive.get("messages", []):
        await message_repo.create(
            conversation_id=new_conversation.id,
            role=message["role"],
            content=message.get("content") or "",
            reasoning_content=message.get("reasoning_content"),
            metadata=message.get("usage"),
            attachments=message.get("attachments"),
            agent_mentions=message.get("agent_mentions"),
            citations=message.get("citations"),
            evidence_ledger=message.get("evidence_ledger"),
            trace_id=message.get("trace_id"),
        )
    return conversation_summary_from_orm(
        new_conversation, message_count=len(archive.get("messages", []))
    )
