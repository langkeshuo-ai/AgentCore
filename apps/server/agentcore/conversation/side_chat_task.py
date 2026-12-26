"""Main-session initiated side-chat task: create a linked side chat and start its turn."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any

from agentcore.billing.gate import preflight_llm_credentials
from agentcore.conversation.common import default_permission_axes_for_user
from agentcore.core.errors import BYOK_KEY_REQUIRED_MESSAGE, NotFoundError, ValidationError
from agentcore.core.logging import get_logger
from agentcore.db.base import async_session_factory
from agentcore.db.models import User
from agentcore.db.repositories import (
    ConversationRepository,
    CostEventRepository,
    MessageRepository,
)
from agentcore.llm.model_profiles import LlmModelProfileService
from agentcore.llm.resolve import (
    platform_llm_credentials,
    resolve_conversation_model_selection,
)
from agentcore.runtime.events import EventSink
from agentcore.runtime.turn.runs import turn_runs

logger = get_logger(__name__)

MAX_TASK_CHARS = 12000
MAX_TITLE_CHARS = 80


async def start_side_chat_task(
    *,
    owner_conversation_id: str,
    user_id: str,
    task: str,
    title: str | None = None,
) -> dict[str, Any]:
    """Create a side chat owned by ``owner_conversation_id`` and start one turn.

    The side chat snapshots the owner transcript like a user-created side chat,
    but this explicit main-session task flow also enables side-to-main passive
    material so the result can flow back. The turn runs in the background; the
    caller gets a receipt immediately.
    """
    task_text = (task or "").strip()
    if not task_text:
        raise ValidationError("旁聊任务不能为空")
    if len(task_text) > MAX_TASK_CHARS:
        raise ValidationError(f"旁聊任务过长（最多 {MAX_TASK_CHARS} 字）")

    async with async_session_factory() as session:
        user = await session.get(User, user_id)
        if user is None:
            raise NotFoundError("用户不存在")
        repo = ConversationRepository(session)
        owner = await repo.get_by_id(owner_conversation_id, user_id=user_id)
        if owner is None:
            raise NotFoundError("主对话不存在")
        if owner.side_chat_owner_id:
            raise ValidationError("旁聊内不能再开旁聊")
        axes = (await default_permission_axes_for_user(session, user_id)).to_dict()
        pin = await LlmModelProfileService(session).snapshot_default_profile_id(user_id)
        local_root = (
            None
            if owner.folder_id
            else (owner.local_container_root_id or owner.local_root_id)
        )
        side = await repo.create(
            user_id=user_id,
            title=(title or "").strip()[:MAX_TITLE_CHARS] or "旁聊",
            side_chat_owner_id=owner.id,
            local_container_root_id=local_root,
            permission_axes=axes,
            assembly_id=pin,
            delegate_mode=False,
            commit=False,
        )
        side.side_chat_context_copied = True
        await MessageRepository(session).copy_side_chat_history(
            owner.id, side.id, commit=False
        )
        side.side_chat_auto_delivery = {
            "enabled": True,
            "direction": "side-to-main",
        }
        side.side_chat_auto_delivery_started_at = datetime.now(UTC)
        selection = await resolve_conversation_model_selection(session, side, user_id)
        credentials = await preflight_llm_credentials(
            session=session,
            user=user,
            cost_repo=CostEventRepository(session),
            byok_missing_message=BYOK_KEY_REQUIRED_MESSAGE,
            model_origin=selection.origin,
            provider_id=selection.provider_id,
        )
        if selection.origin == "platform":
            credentials = platform_llm_credentials(model=selection.model)
        await session.commit()
        side_id = side.id
        side_title = side.title

    from agentcore.conversation.turns import stream_chat

    sink = EventSink()
    turn_task = asyncio.create_task(
        stream_chat(
            conversation_id=side_id,
            user_message=task_text,
            user_id=user_id,
            sink=sink,
            llm_credentials=credentials,
        )
    )
    turn_runs.register(
        conversation_id=side_id,
        task=turn_task,
        sink=sink,
        user_id=user_id,
    )
    logger.info(
        "side_chat.task_started",
        owner_conversation_id=owner_conversation_id,
        side_conversation_id=side_id,
        user_id=user_id,
    )
    return {
        "conversation_id": side_id,
        "title": side_title,
        "status": "started",
        "auto_delivery": "side-to-main",
    }
