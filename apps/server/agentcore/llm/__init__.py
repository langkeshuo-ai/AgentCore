"""LLM abstraction layer — public re-exports."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.llm.credentials import LLMCredentials
    from agentcore.llm.factory import build_provider, build_router
    from agentcore.llm.model_selection import (
        SelectedCall,
        build_selected_request,
        select_call,
        select_for_scenario,
        select_model_config,
        select_turn_model,
    )
    from agentcore.llm.profiles import (
        DEEPSEEK_V4_FLASH,
        DEEPSEEK_V4_FLASH_FREE,
        DEEPSEEK_V4_PRO,
        ProfileParams,
        agent_profile,
        build_request,
        get_profile,
    )
    from agentcore.llm.provider import (
        LLMChunk,
        LLMMessage,
        LLMProvider,
        LLMRequest,
        LLMResponse,
        OpenAICompatibleProvider,
        TokenUsage,
        ToolCall,
    )
    from agentcore.llm.resolve import ModelConfig, resolve_model_config, resolve_turn_model

_EXPORTS: dict[str, str] = {
    "DEEPSEEK_V4_FLASH": ".profiles",
    "DEEPSEEK_V4_FLASH_FREE": ".profiles",
    "DEEPSEEK_V4_PRO": ".profiles",
    "LLMChunk": ".provider",
    "LLMCredentials": ".credentials",
    "LLMMessage": ".provider",
    "LLMProvider": ".provider",
    "LLMRequest": ".provider",
    "LLMResponse": ".provider",
    "ModelConfig": ".resolve",
    "OpenAICompatibleProvider": ".provider",
    "ProfileParams": ".profiles",
    "SelectedCall": ".model_selection",
    "TokenUsage": ".provider",
    "ToolCall": ".provider",
    "agent_profile": ".profiles",
    "build_provider": ".factory",
    "build_request": ".profiles",
    "build_router": ".factory",
    "build_selected_request": ".model_selection",
    "get_profile": ".profiles",
    "resolve_model_config": ".resolve",
    "resolve_turn_model": ".resolve",
    "select_call": ".model_selection",
    "select_for_scenario": ".model_selection",
    "select_model_config": ".model_selection",
    "select_turn_model": ".model_selection",
}

__all__ = [
    "DEEPSEEK_V4_FLASH",
    "DEEPSEEK_V4_FLASH_FREE",
    "DEEPSEEK_V4_PRO",
    "LLMChunk",
    "LLMCredentials",
    "LLMMessage",
    "LLMProvider",
    "LLMRequest",
    "LLMResponse",
    "ModelConfig",
    "OpenAICompatibleProvider",
    "ProfileParams",
    "SelectedCall",
    "TokenUsage",
    "ToolCall",
    "agent_profile",
    "build_provider",
    "build_request",
    "build_router",
    "build_selected_request",
    "get_profile",
    "resolve_model_config",
    "resolve_turn_model",
    "select_call",
    "select_for_scenario",
    "select_model_config",
    "select_turn_model",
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
