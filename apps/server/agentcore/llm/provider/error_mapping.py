"""Pure HTTP status → LLM error mapping for the OpenAI-compatible provider.

``map_http_error`` classifies status/body/headers into an error plus explicit
side-effect and log records; ``raise_for_status`` applies those records to the
provider and raises. Keeping the classification pure lets tests feed status/body
fixtures without constructing a provider.
"""

from __future__ import annotations

from typing import Any

from agentcore.core.logging import get_logger
from agentcore.llm.errors import (
    body_preview,
    inference_envelope_error,
    is_non_retryable_client_status,
    magpie_inference_error,
)
from agentcore.llm.provider import pool
from agentcore.llm.provider.error_mapping_client import _map_4xx, _map_429, _map_auth
from agentcore.llm.provider.error_mapping_server import _map_5xx
from agentcore.llm.provider.error_mapping_types import (
    ErrorMappingContext,
    MappedError,
    insufficient_balance_error,
)
from agentcore.llm.provider.wire_rejections import _note_images_rejected

logger = get_logger(__name__)

__all__ = [
    "ErrorMappingContext",
    "MappedError",
    "insufficient_balance_error",
    "map_http_error",
    "raise_for_status",
]


def map_http_error(
    status_code: int,
    headers: Any,
    body: bytes | str | None,
    *,
    ctx: ErrorMappingContext,
) -> MappedError | None:
    """Classify one non-2xx response into an error + effects/logs (pure).

    Returns ``None`` for 2xx / unclassified 3xx responses (caller treats as ok).
    """
    if ctx.provider_name == "magpie" and status_code >= 300:
        return MappedError(error=magpie_inference_error(status=status_code, body=body))
    # Sidecar→cloud hop: our own error envelope is the first truth source, and
    # the status-based classification below is the fallback for answers we did
    # not phrase (gateway pages, bare 401 on the JWT). The proxy flattens every
    # typed error onto 402 / 429 / 502, so reading the number instead of the
    # code turns an exhausted quota into vendor throttling and a missing BYOK
    # key into an empty wallet — see ``inference_envelope_error``.
    if ctx.is_inference_hop:
        envelope_error = inference_envelope_error(
            status=status_code, body=body, retry_ceiling=ctx.retry_ceiling
        )
        if envelope_error is not None:
            if headers.get("x-upstream-retried"):
                # The cloud leaf already spent a retry budget on this fault.
                envelope_error.retryable = False
            return MappedError(
                error=envelope_error,
                logs=[
                    (
                        "warning",
                        "llm.inference_envelope_relay",
                        {
                            "provider": ctx.provider_name,
                            "status_code": status_code,
                            "error_code": envelope_error.code,
                            "retryable": envelope_error.retryable,
                            "body_preview": body_preview(body),
                        },
                    )
                ],
            )
    if status_code == 429:
        return _map_429(status_code, headers, body, ctx)
    if status_code in (401, 403):
        return _map_auth(status_code, headers, body, ctx)
    if status_code == 402:
        return MappedError(
            error=insufficient_balance_error(
                provider_name=ctx.provider_name,
                display_name=ctx.display_name,
                status=status_code,
                body=body,
            ),
            effects=[("platform_pool_exhausted", "creditserror")],
        )
    if status_code >= 500:
        return _map_5xx(status_code, headers, body, ctx)
    if is_non_retryable_client_status(status_code) or 400 <= status_code < 500:
        return _map_4xx(status_code, headers, body, ctx)
    return None


def raise_for_status(
    provider: Any,
    status_code: int,
    backoff: float,
    headers: Any,
    *,
    body: bytes | None = None,
    attempt: int = 0,
    scenario: str = "chat",
    retry_ceiling: float | None = None,
    payload: dict | None = None,
    log: Any | None = None,
) -> None:
    """Map a non-2xx response, apply provider side effects/logs, then raise."""
    ctx = ErrorMappingContext(
        provider_name=provider._name,
        display_name=provider._display_name,
        is_inference_hop=provider._is_inference_hop,
        credential_source=provider._credential_source,
        backoff=backoff,
        attempt=attempt,
        scenario=scenario,
        retry_ceiling=retry_ceiling,
        payload=payload,
    )
    mapped = map_http_error(status_code, headers, body, ctx=ctx)
    if mapped is None:
        return
    for level, event, fields in mapped.logs:
        getattr(log or logger, level)(event, **fields)
    for effect, value in mapped.effects:
        if effect == "platform_pool_rate_limit":
            retry_after, effect_body = value
            pool.record_platform_pool_rate_limit(
                provider, retry_after=retry_after, body=effect_body
            )
        elif effect == "platform_pool_block":
            pool.record_platform_pool_block(provider, reason=value)
        elif effect == "platform_pool_exhausted":
            pool.record_platform_pool_exhausted(provider, reason=value)
        elif effect == "note_images_rejected":
            hook = getattr(provider, "_note_images_rejected", None)
            if hook is not None:
                hook(value)
            else:
                _note_images_rejected(value)
    raise mapped.error
