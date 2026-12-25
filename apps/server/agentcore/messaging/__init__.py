"""消息 page (找人 IM) domain: people-search, dms, messages, blocks, privacy.

See ``docs/05-平台与运维/消息IM.md``. The frontend chat core is shared with the
对话 page (找 AI); the backend is a separate set of tables/repos and this service."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.messaging.events import ChatEventPublisher, NullChatEventPublisher
    from agentcore.messaging.hub import (
        ChatHub,
        HubChatEventPublisher,
        Subscription,
        default_chat_hub,
    )
    from agentcore.messaging.service import (
        AttachmentUpload,
        ChatView,
        DirectoryView,
        FriendRequestBox,
        MessagePage,
        MessagingService,
        ProfileView,
    )

_EXPORTS: dict[str, str] = {
    "AttachmentUpload": ".service",
    "ChatEventPublisher": ".events",
    "ChatHub": ".hub",
    "ChatView": ".service",
    "DirectoryView": ".service",
    "FriendRequestBox": ".service",
    "HubChatEventPublisher": ".hub",
    "MessagePage": ".service",
    "MessagingService": ".service",
    "NullChatEventPublisher": ".events",
    "ProfileView": ".service",
    "Subscription": ".hub",
    "default_chat_hub": ".hub",
}

__all__ = [
    "AttachmentUpload",
    "ChatEventPublisher",
    "ChatHub",
    "ChatView",
    "DirectoryView",
    "FriendRequestBox",
    "HubChatEventPublisher",
    "MessagePage",
    "MessagingService",
    "NullChatEventPublisher",
    "ProfileView",
    "Subscription",
    "default_chat_hub",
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
