"""Pure HTTP status → LLM error mapping for the OpenAI-compatible provider.

``map_http_error`` classifies status/body/headers into an error plus explicit
side-effect and log records; ``raise_for_status`` applies those records to the
provider and raises. Keeping the classification pure lets tests feed status/body
fixtures without constructing a provider.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from agentcore.core.errors import (
    InferenceTokenExpiredError,
    LLMAuthError,
    LLMError,
    LLMInsufficientBalanceError,
    upstream_rate_limit_error,
)
from agentcore.core.logging import get_logger
from agentcore.llm.errors import (
    apply_locator_context,
    body_preview,
    client_error_message,
    inference_envelope_error,
    is_auth_rejection,
    is_balance_exhausted,
    is_non_retryable_client_status,
    magpie_inference_error,
    opencode_credits_product_message,
    opencode_pool_account_exhausted_reason,
    opencode_structured_error_type,
    opencode_typed_client_error,
    opencode_typed_rate_limit_message,
    our_inference_service_5xx_error,
    parse_agentcore_error_envelope,
    unsupported_tool_schema_error_details,
    upstream_client_error,
    upstream_error,
    vendor_5xx_product_message,
)
from agentcore.llm.provider.retry import (
    _MAX_RETRY_AFTER,
    _cooldown_fields,
    _no_retry_reason,
    _parse_retry_after,
    _rate_limit_should_retry,
)
from agentcore.llm.provider.wire import (
    _error_body_text,
    _is_images_unsupported_rejection,
    _note_images_rejected,
    _payload_has_image_url,
)

logger = get_logger(__name__)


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


def _insufficient_balance_error(
    ctx: ErrorMappingContext, *, status: int, body: bytes | str | None
) -> LLMInsufficientBalanceError:
    message = None
    if opencode_structured_error_type(body) == "creditserror":
        message = opencode_credits_product_message(platform=ctx.provider_name == "platform")
    return LLMInsufficientBalanceError(
        message,
        provider_name=ctx.provider_name,
        display_name=ctx.display_name,
        upstream_status=status,
        upstream_body_preview=body_preview(body),
    )


def _map_429(
    status_code: int,
    headers: Any,
    body: bytes | str | None,
    ctx: ErrorMappingContext,
) -> MappedError:
    cooldown = _parse_retry_after(headers.get("retry-after"), ctx.backoff)
    logs: list[tuple[str, str, dict[str, Any]]] = []
    if not _rate_limit_should_retry(
        cooldown.seconds,
        ceiling=ctx.retry_ceiling,
        scenario=ctx.scenario,
        cooldown_source=cooldown.source,
        attempt=ctx.attempt,
    ):
        # Ceiling refusals come back non-retryable and skip the loop's
        # own guard. Interactive fail-fast stays retryable, so the loop
        # emits this line.
        limit = _MAX_RETRY_AFTER if ctx.retry_ceiling is None else ctx.retry_ceiling
        if cooldown.seconds is not None and cooldown.seconds > limit:
            logs.append(
                (
                    "info",
                    "llm.rate_limit_no_retry",
                    {
                        "provider": ctx.provider_name,
                        "scenario": ctx.scenario,
                        "attempt": ctx.attempt + 1,
                        **_cooldown_fields(cooldown.seconds, cooldown.source),
                        "ceiling_sec": limit,
                        "reason": _no_retry_reason(
                            cooldown.source,
                            retry_after=cooldown.seconds,
                            ceiling=ctx.retry_ceiling,
                            scenario=ctx.scenario,
                            attempt=ctx.attempt,
                        ),
                    },
                )
            )
    err = upstream_rate_limit_error(
        cooldown.seconds,
        credential_source=ctx.credential_source,
        retry_ceiling=ctx.retry_ceiling,
        retry_after_source=cooldown.source,
    )
    overlay = opencode_typed_rate_limit_message(
        body, platform=ctx.provider_name == "platform"
    )
    if overlay:
        err.message = overlay
    return MappedError(
        error=err,
        effects=[("platform_pool_rate_limit", (cooldown, body))],
        logs=logs,
    )


def _map_auth(
    status_code: int,
    headers: Any,
    body: bytes | str | None,
    ctx: ErrorMappingContext,
) -> MappedError:
    logs: list[tuple[str, str, dict[str, Any]]] = [
        (
            "warning",
            "llm.client_error",
            {
                "provider": ctx.provider_name,
                "status_code": status_code,
                "body_preview": body_preview(body),
            },
        )
    ]
    # Sidecar cloud proxy: Bearer is the short-lived inference JWT, not a BYOK key.
    # Map to a distinct code so the client remints / retries instead of
    # offering a Key-config CTA.
    if ctx.is_inference_hop:
        return MappedError(
            error=InferenceTokenExpiredError(
                upstream_status=status_code,
                upstream_body_preview=body_preview(body),
            ),
            logs=logs,
        )
    typed = opencode_typed_client_error(
        body,
        status=status_code,
        platform=ctx.provider_name == "platform",
    )
    kind = opencode_structured_error_type(body)
    effects: list[tuple[str, Any]] = []
    if typed is not None:
        if kind == "regionerror":
            effects.append(("platform_pool_block", "regionerror"))
        exhausted = opencode_pool_account_exhausted_reason(body)
        if exhausted is not None:
            effects.append(("platform_pool_exhausted", exhausted))
        return MappedError(error=typed, effects=effects, logs=logs)
    exhausted = opencode_pool_account_exhausted_reason(body)
    if exhausted is not None:
        effects.append(("platform_pool_exhausted", exhausted))
    if is_balance_exhausted(body):
        return MappedError(
            error=_insufficient_balance_error(ctx, status=status_code, body=body),
            effects=effects,
            logs=logs,
        )
    if is_auth_rejection(status_code, body):
        # Product copy only (platform + BYOK): never echo upstream gateway
        # tutorials (e.g. CC Switch). Upstream text stays in preview / logs.
        effects.append(("platform_pool_block", "upstream_401"))
        return MappedError(
            error=LLMAuthError(
                provider_name=ctx.provider_name,
                display_name=ctx.display_name,
                upstream_status=status_code,
                upstream_body_preview=body_preview(body),
            ),
            effects=effects,
            logs=logs,
        )
    return MappedError(
        error=upstream_client_error(
            client_error_message(ctx.display_name, status_code, body),
            status=status_code,
            body=body,
            **unsupported_tool_schema_error_details(
                body, payload=ctx.payload, profile=ctx.scenario
            ),
        ),
        effects=effects,
        logs=logs,
    )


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


def _map_4xx(
    status_code: int,
    headers: Any,
    body: bytes | str | None,
    ctx: ErrorMappingContext,
) -> MappedError:
    logs: list[tuple[str, str, dict[str, Any]]] = [
        (
            "warning",
            "llm.client_error",
            {
                "provider": ctx.provider_name,
                "status_code": status_code,
                "body_preview": body_preview(body),
            },
        )
    ]
    if (
        status_code == 400
        and _payload_has_image_url(ctx.payload)
        and _is_images_unsupported_rejection(status_code, _error_body_text(body))
    ):
        model = str((ctx.payload or {}).get("model") or "")
        return MappedError(
            error=LLMError(
                "该模型不接受图片",
                upstream_status=400,
                upstream_body_preview=body_preview(body),
            ),
            effects=[("note_images_rejected", model)],
            logs=logs,
        )
    typed = opencode_typed_client_error(
        body,
        status=status_code,
        platform=ctx.provider_name == "platform",
    )
    if typed is not None:
        return MappedError(error=typed, logs=logs)
    # Go answers "subscription ended / payment method" as a plain 400.
    # That payer is spent; title chrome must see a balance error so it
    # can try the other key once.
    if is_balance_exhausted(body):
        return MappedError(
            error=_insufficient_balance_error(ctx, status=status_code, body=body),
            effects=[("platform_pool_exhausted", "creditserror")],
            logs=logs,
        )
    return MappedError(
        error=upstream_client_error(
            client_error_message(ctx.display_name, status_code, body),
            status=status_code,
            body=body,
            **unsupported_tool_schema_error_details(
                body, payload=ctx.payload, profile=ctx.scenario
            ),
        ),
        logs=logs,
    )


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
            error=_insufficient_balance_error(ctx, status=status_code, body=body),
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
            provider._record_platform_pool_rate_limit(
                retry_after=retry_after, body=effect_body
            )
        elif effect == "platform_pool_block":
            provider._record_platform_pool_block(reason=value)
        elif effect == "platform_pool_exhausted":
            provider._record_platform_pool_exhausted(reason=value)
        elif effect == "note_images_rejected":
            hook = getattr(provider, "_note_images_rejected", None)
            if hook is not None:
                hook(value)
            else:
                _note_images_rejected(value)
    raise mapped.error
