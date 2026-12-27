"""Client-side HTTP status mapping (429 / auth / 4xx) for OpenAI-compatible calls."""

from __future__ import annotations

from typing import Any

from agentcore.core.errors import (
    InferenceTokenExpiredError,
    LLMAuthError,
    LLMError,
    upstream_rate_limit_error,
)
from agentcore.llm.errors import (
    body_preview,
    client_error_message,
    is_auth_rejection,
    is_balance_exhausted,
    opencode_pool_account_exhausted_reason,
    opencode_structured_error_type,
    opencode_typed_rate_limit_message,
    unsupported_tool_schema_error_details,
    upstream_client_error,
)
from agentcore.llm.provider.cooldown import (
    _MAX_RETRY_AFTER,
    _cooldown_fields,
    _no_retry_reason,
    _parse_retry_after,
    _rate_limit_should_retry,
)
from agentcore.llm.provider.error_mapping_types import (
    ErrorMappingContext,
    MappedError,
    insufficient_balance_error,
    typed_client_error,
)
from agentcore.llm.provider.wire_rejections import (
    _error_body_text,
    _is_images_unsupported_rejection,
    _payload_has_image_url,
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
    typed = typed_client_error(ctx.provider_name, status=status_code, body=body)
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
            error=insufficient_balance_error(
                provider_name=ctx.provider_name,
                display_name=ctx.display_name,
                status=status_code,
                body=body,
            ),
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
    typed = typed_client_error(ctx.provider_name, status=status_code, body=body)
    if typed is not None:
        return MappedError(error=typed, logs=logs)
    # Go answers "subscription ended / payment method" as a plain 400.
    # That payer is spent; title chrome must see a balance error so it
    # can try the other key once.
    if is_balance_exhausted(body):
        return MappedError(
            error=insufficient_balance_error(
                provider_name=ctx.provider_name,
                display_name=ctx.display_name,
                status=status_code,
                body=body,
            ),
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
