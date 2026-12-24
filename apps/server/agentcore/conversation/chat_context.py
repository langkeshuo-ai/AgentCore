"""Owner-scoped chat-window read for the sidecar's prior-turn history.

Returns the stored summary/recent window exactly as ``load_chat_context`` does.
Optional LLM compaction belongs to turn execution, not to this read.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from agentcore.conversation.history import load_chat_context
from agentcore.core.errors import NotFoundError
from agentcore.db.base import async_session_factory
from agentcore.db.repositories import ConversationRepository


async def assemble_owned_chat_context(
    session: AsyncSession,
    conversation_id: str,
    *,
    user_id: str,
) -> list[dict[str, Any]]:
    """Return the saved owner-scoped chat window without running the LLM summarizer.

    History loading is a read. Optional compaction may still run after real turns
    and before cloud sends; a slow or unavailable summarizer must not hide or
    refuse history that is already stored. Raises :class:`NotFoundError` when the
    conversation is missing, not owned, or handoff.
    """
    conv = await ConversationRepository(session).get_by_id(conversation_id, user_id=user_id)
    if conv is None or getattr(conv, "mode", None) == "handoff":
        raise NotFoundError("对话不存在")
    async with async_session_factory() as fresh:
        return await load_chat_context(fresh, conversation_id)
