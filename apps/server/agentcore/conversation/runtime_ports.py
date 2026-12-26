"""Composition-root bindings for runtime host ports.

``agentcore.main._create_app`` calls :func:`bind_runtime_ports` so the API
process binds the conversation-owned implementations without importing the
heavy turn/delivery modules at app creation. Handlers resolve their
implementation on first use; ``conversation.service`` calls the same binder
when imported directly (tests, scripts).
"""

from __future__ import annotations

from typing import Any


class _ServiceTurnDriver:
    """conversation.service implements runtime ``TurnDriver`` (start / resume)."""

    async def start_turn(self, **kwargs: Any) -> None:
        from agentcore.conversation import service

        await service.stream_chat(**kwargs)

    async def resume_turn(self, **kwargs: Any) -> None:
        from agentcore.conversation import service

        await service.resume_chat(**kwargs)


async def _claim_cloud_delivery(session: Any, item: Any) -> bool:
    from agentcore.conversation.deliveries import claim_cloud_delivery

    return await claim_cloud_delivery(session, item)


async def _cancel_cloud_delivery(session: Any, queue_id: str) -> bool:
    from agentcore.conversation.deliveries import cancel_cloud_delivery

    return await cancel_cloud_delivery(session, queue_id)


async def _close_user_stop_turn(**kwargs: Any) -> bool:
    from agentcore.conversation.turn_persistence import close_user_stop_turn

    return await close_user_stop_turn(**kwargs)


def _cloud_store() -> Any:
    from agentcore.conversation.store.cloud import get_cloud_store

    return get_cloud_store()


def bind_runtime_ports() -> None:
    """Install the conversation-owned implementations on the runtime ports."""
    from agentcore.runtime.conversation_store import set_conversation_store_factory
    from agentcore.runtime.turn.closer import set_user_stop_closer
    from agentcore.runtime.turn.cloud_deliveries import bind_cloud_delivery_handlers
    from agentcore.runtime.turn.driver import bind_turn_driver

    bind_turn_driver(_ServiceTurnDriver())
    set_conversation_store_factory(_cloud_store)
    set_user_stop_closer(_close_user_stop_turn)
    bind_cloud_delivery_handlers(_claim_cloud_delivery, _cancel_cloud_delivery)
