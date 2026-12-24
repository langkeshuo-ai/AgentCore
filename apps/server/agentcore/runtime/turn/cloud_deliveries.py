"""Conversation-owned transaction handlers used by the durable turn queue."""

from collections.abc import Awaitable, Callable
from typing import Any

ClaimHandler = Callable[[Any, Any], Awaitable[bool]]
CancelHandler = Callable[[Any, str], Awaitable[bool]]

_claim: ClaimHandler | None = None
_cancel: CancelHandler | None = None


def bind_cloud_delivery_handlers(claim: ClaimHandler, cancel: CancelHandler) -> None:
    global _claim, _cancel
    _claim = claim
    _cancel = cancel


async def claim_cloud_delivery(session: Any, item: Any) -> bool:
    if _claim is None:
        raise RuntimeError("Cloud delivery handlers are not bound")
    return await _claim(session, item)


async def cancel_cloud_delivery(session: Any, queue_id: str) -> bool:
    if _cancel is None:
        raise RuntimeError("Cloud delivery handlers are not bound")
    return await _cancel(session, queue_id)
