"""side_chat_task — main session opens a linked side chat and assigns one task."""

from __future__ import annotations

from typing import Any

from agentcore.conversation.side_chat_task import start_side_chat_task
from agentcore.core.errors import AgentCoreError
from agentcore.core.logging import get_logger
from agentcore.core.types import ToolApproval, ToolFace
from agentcore.tools.protocol import ToolContext, ToolResult, ToolSchema
from agentcore.tools.registration import (
    AUDIENCE_CEO_ONLY,
    CeoWire,
    ToolRegistration,
    ToolSurface,
)

logger = get_logger(__name__)


class SideChatTaskTool:
    """CEO tool: create a side chat owned by this conversation and start its turn."""

    registration = ToolRegistration(
        surface=ToolSurface.CEO_ORCHESTRATION,
        audience=AUDIENCE_CEO_ONLY,
        ceo_wire=CeoWire.ALWAYS,
        catalog_summary="开旁聊交办任务",
        blurb="在旁聊里独立处理一项任务，结果自动同步回主会话",
    )

    @property
    def schema(self) -> ToolSchema:
        return ToolSchema(
            name="side_chat_task",
            description=(
                "在当前主会话下开一个旁聊，把一项独立任务交给它执行。"
                "旁聊会复制主会话上下文快照并独立跑完，结果显式同步回主会话。"
                "适合需要单独探索、不打断主会话的任务；旁聊内不能再开旁聊。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "task": {
                        "type": "string",
                        "description": "交给旁聊的完整任务说明。",
                    },
                    "title": {
                        "type": "string",
                        "description": "旁聊标题（可选，默认“旁聊”）。",
                    },
                },
                "required": ["task"],
            },
            face=ToolFace.ORCHESTRATION,
            approval=ToolApproval.NEVER,
        )

    async def execute(
        self, arguments: dict[str, Any], context: ToolContext
    ) -> ToolResult:
        task = str(arguments.get("task") or "").strip()
        title = str(arguments.get("title") or "").strip() or None
        if not task:
            return ToolResult(
                tool_call_id="",
                success=False,
                output="旁聊任务不能为空。",
                error="invalid task",
            )
        if not context.conversation_id:
            return ToolResult(
                tool_call_id="",
                success=False,
                output="当前没有可关联的主对话，无法开旁聊。",
                error="missing conversation",
            )
        try:
            receipt = await start_side_chat_task(
                owner_conversation_id=context.conversation_id,
                user_id=context.user_id,
                task=task,
                title=title,
            )
        except AgentCoreError as exc:
            logger.info(
                "side_chat.task_rejected",
                owner_conversation_id=context.conversation_id,
                user_id=context.user_id,
                code=exc.code,
                error=exc.message,
            )
            return ToolResult(
                tool_call_id="",
                success=False,
                output=exc.message or "旁聊任务未能启动。",
                error=exc.code,
            )
        return ToolResult(
            tool_call_id="",
            success=True,
            output=(
                f"已开旁聊并交办任务。\n"
                f"conversation_id: {receipt['conversation_id']}\n"
                f"title: {receipt['title']}\n"
                f"status: {receipt['status']}\n"
                f"auto_delivery: {receipt['auto_delivery']}"
            ),
            display={
                "kind": "side_chat_task",
                "conversation_id": receipt["conversation_id"],
                "title": receipt["title"],
                "status": receipt["status"],
            },
            metadata={
                "conversation_id": receipt["conversation_id"],
                "title": receipt["title"],
                "status": receipt["status"],
            },
        )
