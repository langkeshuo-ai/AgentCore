"""Database layer: ORM models, session management.

Repositories stay under ``agentcore.db.repositories`` — this package init must
not import them. ``import agentcore.db`` (sidecar tickets, file tools) would
otherwise drag workflows → engine while ``tool_exec`` is still loading."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.db.base import (
        Base,
        async_session_factory,
        get_session,
        telemetry_session_factory,
    )
    from agentcore.db.models import (
        Conversation,
        Credentials,
        Message,
        RefreshToken,
        User,
    )

_EXPORTS: dict[str, str] = {
    "Base": ".base",
    "Conversation": ".models",
    "Credentials": ".models",
    "Message": ".models",
    "RefreshToken": ".models",
    "User": ".models",
    "async_session_factory": ".base",
    "get_session": ".base",
    "telemetry_session_factory": ".base",
}

__all__ = [
    "Base",
    "Conversation",
    "Credentials",
    "Message",
    "RefreshToken",
    "User",
    "async_session_factory",
    "get_session",
    "telemetry_session_factory",
]


def __getattr__(name: str) -> Any:
    module_name = _EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module = import_module(module_name, __name__)
    value = getattr(module, name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
