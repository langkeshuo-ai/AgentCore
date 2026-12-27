"""Server-side HTTP status mapping (5xx) for OpenAI-compatible calls."""

from __future__ import annotations

from typing import Any

from agentcore.llm.errors import (
    apply_locator_context,
    body_preview,
    our_inference_service_5xx_error,
    parse_agentcore_error_envelope,
    upstream_error,
    vendor_5xx_product_message,
)
from agentcore.llm.provider.error_mapping_types import ErrorMappingContext, MappedError


def _map_5xx(
    status_code: int,
    headers: Any,
    body: bytes | str | None,
    ctx: ErrorMappingContext,
) -> MappedError:
    preview = body_preview(body)
    logs: list[tuple[str, str, dict[str, Any]]] = [
        (
            "warning",
            "llm.upstream_error",
            {
                "provider": ctx.provider_name,
                "status_code": status_code,
                "attempt": ctx.attempt + 1,
                "body_preview": preview,
            },
        )
    ]
    # Sidecar→cloud /inference/: 5xx is our cloud unless the body is our
    # envelope with an LLM_* code (true upstream, wrapped by the proxy).
    # Never sniff free text / vendor gateway tutorials.
    relayed: str | None = None
    envelope = None
    if ctx.is_inference_hop:
        our_err = our_inference_service_5xx_error(status=status_code, body=body)
        if our_err is not None:
            return MappedError(error=our_err, logs=logs)
        # True upstream behind the proxy: the cloud leaf already phrased the
        # vendor's real status, while ours is only the proxy's 502 relay code.
        # Reuse that sentence (our own copy, never vendor text) so the number
        # on the bubble is the one the vendor actually returned.
        envelope = parse_agentcore_error_envelope(body)
        relayed = envelope.message if envelope else None
    # Product face (A′ · 2026-08-04): never put credential leaf names
    # (``platform`` / BYOK ``user`` / vendor) or「服务端错误」on the bubble —
    # those read as AgentCore itself failing. Upstream body stays in preview.
    # 530 names the selected model, not us (even when the hop HTTP is 502).
    message = vendor_5xx_product_message(
        http_status=status_code,
        relayed=relayed,
        envelope=envelope,
    )
    vendor_status = status_code
    if envelope is not None and isinstance(envelope.context, dict):
        raw = envelope.context.get("upstream_status")
        if isinstance(raw, int):
            vendor_status = raw
    model = ctx.payload.get("model") if isinstance(ctx.payload, dict) else None
    err = upstream_error(
        message,
        status=vendor_status,
        body=body,
        retry_attempts=ctx.attempt,
        provider=ctx.provider_name,
        model=model if isinstance(model, str) else None,
    )
    if envelope is not None:
        apply_locator_context(err, envelope.context)
    if headers.get("x-upstream-retried"):
        err.retryable = False
    return MappedError(error=err, logs=logs)
