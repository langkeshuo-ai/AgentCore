"""Shared types and error constructors for HTTP status mapping."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from agentcore.core.errors import LLMError, LLMInsufficientBalanceError
from agentcore.llm.errors import (
    body_preview,
    opencode_credits_product_message,
    opencode_structured_error_type,
    opencode_typed_client_error,
)


@dataclass(frozen=True)
class ErrorMappingContext:
    """Provider facts needed to classify one HTTP error response."""

    provider_name: str
    display_name: str
    is_inference_hop: bool
    credential_source: str | None
    backoff: float
    attempt: int
    scenario: str
    retry_ceiling: float | None
    payload: dict | None


@dataclass(frozen=True)
class MappedError:
    """Error to raise plus side effects/logs the provider must apply first."""

    error: LLMError
    effects: list[tuple[str, Any]] = field(default_factory=list)
    logs: list[tuple[str, str, dict[str, Any]]] = field(default_factory=list)


def insufficient_balance_error(
    *,
    provider_name: str,
    display_name: str,
    status: int,
    body: bytes | str | None,
) -> LLMInsufficientBalanceError:
    message = None
    if opencode_structured_error_type(body) == "creditserror":
        message = opencode_credits_product_message(platform=provider_name == "platform")
    return LLMInsufficientBalanceError(
        message,
        provider_name=provider_name,
        display_name=display_name,
        upstream_status=status,
        upstream_body_preview=body_preview(body),
    )


def typed_client_error(
    provider_name: str, *, status: int, body: bytes | str | None
) -> LLMError | None:
    return opencode_typed_client_error(
        body,
        status=status,
        platform=provider_name == "platform",
    )
