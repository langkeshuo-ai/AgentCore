"""Provider package — protocol, OpenAI-compatible implementation, multi-vendor router."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.llm.provider.openai_compatible import (
        OpenAICompatibleProvider,
    )
    from agentcore.llm.provider.protocol import (
        BACKOFF_MULTIPLIER,
        INITIAL_BACKOFF,
        MAX_RETRIES,
        LLMChunk,
        LLMContent,
        LLMMessage,
        LLMProvider,
        LLMRequest,
        LLMResponse,
        TokenUsage,
        ToolCall,
        build_multimodal_user_content,
        llm_content_text,
    )
    from agentcore.llm.provider.router import (
        ProviderRouter,
    )

_EXPORTS: dict[str, str] = {
    "OpenAICompatibleProvider": ".openai_compatible",
    "BACKOFF_MULTIPLIER": ".protocol",
    "INITIAL_BACKOFF": ".protocol",
    "MAX_RETRIES": ".protocol",
    "LLMChunk": ".protocol",
    "LLMContent": ".protocol",
    "LLMMessage": ".protocol",
    "LLMProvider": ".protocol",
    "LLMRequest": ".protocol",
    "LLMResponse": ".protocol",
    "TokenUsage": ".protocol",
    "ToolCall": ".protocol",
    "build_multimodal_user_content": ".protocol",
    "llm_content_text": ".protocol",
    "ProviderRouter": ".router",
}

__all__ = list(_EXPORTS)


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

__all__ = [
    "BACKOFF_MULTIPLIER",
    "INITIAL_BACKOFF",
    "LLMChunk",
    "LLMContent",
    "LLMMessage",
    "LLMProvider",
    "LLMRequest",
    "LLMResponse",
    "MAX_RETRIES",
    "OpenAICompatibleProvider",
    "ProviderRouter",
    "TokenUsage",
    "ToolCall",
    "build_multimodal_user_content",
    "llm_content_text",
]
