"""Main-session side-chat task: create a linked side chat and start one turn."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from agentcore.conversation import side_chat_task
from agentcore.core.errors import NotFoundError, ValidationError
from agentcore.tools.builtin import side_chat_task as side_chat_tool_module
from agentcore.tools.builtin.side_chat_task import SideChatTaskTool
from agentcore.tools.protocol import ToolContext


class FakeSession:
    def __init__(self, user):
        self.user = user
        self.committed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def get(self, model, key):
        return self.user if key == self.user.user_id else None

    async def commit(self):
        self.committed = True


def context(conversation_id="owner-1", user_id="user-1"):
    return ToolContext(
        execution_id="exec-1",
        run_id="run-1",
        agent_id="ceo",
        user_id=user_id,
        conversation_id=conversation_id,
        _workspace=MagicMock(),
    )


@pytest.mark.asyncio
async def test_tool_rejects_empty_task_without_creating_side_chat():
    tool = SideChatTaskTool()
    with patch.object(side_chat_tool_module, "start_side_chat_task") as start:
        result = await tool.execute({"task": "  "}, context())
    assert result.success is False
    assert "不能为空" in result.output
    start.assert_not_called()


@pytest.mark.asyncio
async def test_tool_returns_receipt_and_display_for_desktop_open():
    tool = SideChatTaskTool()
    receipt = {
        "conversation_id": "side-1",
        "title": "旁聊",
        "status": "started",
        "auto_delivery": "side-to-main",
    }
    with patch.object(
        side_chat_tool_module, "start_side_chat_task", AsyncMock(return_value=receipt)
    ) as start:
        result = await tool.execute({"task": "查一下", "title": "旁聊"}, context())
    assert result.success is True
    assert result.display == {
        "kind": "side_chat_task",
        "conversation_id": "side-1",
        "title": "旁聊",
        "status": "started",
    }
    assert "side-1" in result.output
    start.assert_awaited_once_with(
        owner_conversation_id="owner-1",
        user_id="user-1",
        task="查一下",
        title="旁聊",
    )


@pytest.mark.asyncio
async def test_start_creates_linked_side_chat_enables_delivery_and_starts_turn():
    user = SimpleNamespace(user_id="user-1")
    owner = SimpleNamespace(
        id="owner-1",
        side_chat_owner_id=None,
        folder_id=None,
        local_container_root_id="root-1",
        local_root_id=None,
    )
    side = SimpleNamespace(
        id="side-1",
        title="旁聊",
        side_chat_auto_delivery=None,
        side_chat_auto_delivery_started_at=None,
    )
    session = FakeSession(user)
    repo = MagicMock()
    repo.get_by_id = AsyncMock(return_value=owner)
    repo.create = AsyncMock(return_value=side)
    message_repo = MagicMock()
    message_repo.copy_side_chat_history = AsyncMock(return_value=2)
    profile = MagicMock()
    profile.snapshot_default_profile_id = AsyncMock(return_value="profile-1")
    stream = AsyncMock()
    register = MagicMock()

    with (
        patch.object(side_chat_task, "async_session_factory", return_value=session),
        patch.object(side_chat_task, "ConversationRepository", return_value=repo),
        patch.object(side_chat_task, "MessageRepository", return_value=message_repo),
        patch.object(
            side_chat_task,
            "default_permission_axes_for_user",
            AsyncMock(return_value=SimpleNamespace(to_dict=lambda: {"boundary": "computer"})),
        ),
        patch.object(
            side_chat_task, "LlmModelProfileService", return_value=profile
        ),
        patch.object(
            side_chat_task,
            "resolve_conversation_model_selection",
            AsyncMock(
                return_value=SimpleNamespace(
                    origin="platform", model="deepseek-chat", provider_id=None
                )
            ),
        ),
        patch.object(
            side_chat_task, "preflight_llm_credentials", AsyncMock(return_value=None)
        ),
        patch.object(
            side_chat_task, "platform_llm_credentials", return_value="platform-creds"
        ),
        patch("agentcore.conversation.turns.stream_chat", stream),
        patch.object(side_chat_task.turn_runs, "register", register),
    ):
        receipt = await side_chat_task.start_side_chat_task(
            owner_conversation_id="owner-1",
            user_id="user-1",
            task="查一下",
            title="旁聊",
        )
        await asyncio.sleep(0)

    assert receipt == {
        "conversation_id": "side-1",
        "title": "旁聊",
        "status": "started",
        "auto_delivery": "side-to-main",
    }
    repo.create.assert_awaited_once()
    kwargs = repo.create.await_args.kwargs
    assert kwargs["side_chat_owner_id"] == "owner-1"
    assert kwargs["local_container_root_id"] == "root-1"
    assert kwargs["assembly_id"] == "profile-1"
    assert kwargs["commit"] is False
    message_repo.copy_side_chat_history.assert_awaited_once_with(
        "owner-1", "side-1", commit=False
    )
    assert side.side_chat_context_copied is True
    assert side.side_chat_auto_delivery == {
        "enabled": True,
        "direction": "side-to-main",
    }
    assert side.side_chat_auto_delivery_started_at is not None
    assert session.committed is True
    stream.assert_awaited_once()
    assert stream.await_args.kwargs["conversation_id"] == "side-1"
    assert stream.await_args.kwargs["user_message"] == "查一下"
    assert stream.await_args.kwargs["llm_credentials"] == "platform-creds"
    register.assert_called_once()
    assert register.call_args.kwargs["conversation_id"] == "side-1"


@pytest.mark.asyncio
async def test_start_rejects_nested_side_chat():
    user = SimpleNamespace(user_id="user-1")
    owner = SimpleNamespace(
        id="side-owner",
        side_chat_owner_id="main-1",
        folder_id=None,
        local_container_root_id=None,
        local_root_id=None,
    )
    session = FakeSession(user)
    repo = MagicMock()
    repo.get_by_id = AsyncMock(return_value=owner)
    with (
        patch.object(side_chat_task, "async_session_factory", return_value=session),
        patch.object(side_chat_task, "ConversationRepository", return_value=repo),
        pytest.raises(ValidationError, match="旁聊内不能再开旁聊"),
    ):
        await side_chat_task.start_side_chat_task(
            owner_conversation_id="side-owner",
            user_id="user-1",
            task="查一下",
        )
    repo.create.assert_not_called()


@pytest.mark.asyncio
async def test_start_rejects_missing_owner():
    user = SimpleNamespace(user_id="user-1")
    session = FakeSession(user)
    repo = MagicMock()
    repo.get_by_id = AsyncMock(return_value=None)
    with (
        patch.object(side_chat_task, "async_session_factory", return_value=session),
        patch.object(side_chat_task, "ConversationRepository", return_value=repo),
        pytest.raises(NotFoundError, match="主对话不存在"),
    ):
        await side_chat_task.start_side_chat_task(
            owner_conversation_id="missing",
            user_id="user-1",
            task="查一下",
        )
