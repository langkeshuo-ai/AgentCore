"""Unary request retry loop and response parsing for OpenAI-compatible calls."""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx

from agentcore.core.errors import (
    LLMClientClosedError,
    LLMError,
    LLMInvalidResponseError,
    LLMRateLimitError,
    LLMUpstreamError,
)
from agentcore.core.task_cancel import raise_if_task_cancelled
from agentcore.llm.errors import (
    body_preview,
    diagnose_empty_response,
    magpie_inference_error,
)
from agentcore.llm.provider import pool
from agentcore.llm.provider.call_budget import provider_retry_ceiling
from agentcore.llm.provider.cooldown_gate import clear_cooldown
from agentcore.llm.provider.network import (
    is_connect_failure,
    network_error_to_llm,
    timeout_error,
)
from agentcore.llm.provider.protocol import (
    LLMRequest,
    LLMResponse,
    ToolCall,
    ToolCallFunction,
    connect_retry_policy,
    normalize_thinking_blocks,
)
from agentcore.llm.provider.retry import (
    _BACKOFF_MULTIPLIER,
    _INITIAL_BACKOFF,
    _IO_ATTEMPT_CEILING,
    _MAX_RETRIES,
    rate_limit_retry_plan,
    sleep_before_retry,
)
from agentcore.llm.provider.wire import _reasoning_text, _usage_from


async def request_with_retry(
    provider: Any,
    payload: dict,
    *,
    scenario: str = "chat",
    patience: float | None = None,
    monotonic: Any,
    log: Any,
) -> dict:
    last_error: Exception | None = None
    backoff = _INITIAL_BACKOFF
    # Mirrors ``stream``: connect-class failures keep their own budget/backoff.
    connect_max, connect_backoff = connect_retry_policy(scenario)
    started = monotonic()
    provider._ensure_client_open()
    for attempt in range(_IO_ATTEMPT_CEILING):
        raise_if_task_cancelled()
        provider._enforce_declared_tool_surface(payload)
        # Recomputed each attempt: a 429 we already slept off spent part of the
        # caller's wall clock, so the next cooldown is judged against what is
        # actually left rather than the patience we started with.
        ceiling = provider_retry_ceiling(
            scenario=scenario, patience=patience, elapsed=monotonic() - started
        )
        await pool.await_shared_cooldown(
            provider, scenario=scenario, ceiling=ceiling, attempt=attempt,
            stream=False, log=log,
        )
        try:
            provider._ensure_client_open()
            response = await provider._client.post(
                "/chat/completions", json=payload,
                headers=provider._request_headers() or None,
            )
            body = response.content if response.status_code >= 400 else None
            if body is not None and provider._try_omit_temperature_once(
                payload, response.status_code, body, stream=False
            ):
                continue
            provider._raise_for_status(
                response.status_code, backoff, response.headers, body=body,
                attempt=attempt, scenario=scenario, retry_ceiling=ceiling, payload=payload,
            )
            clear_cooldown(provider._cooldown_slot(scenario))
            try:
                data = response.json()
            except ValueError as e:
                # 2xx HTML / non-JSON (gateway login page, etc.): not transient —
                # retrying the same endpoint just spins. Mirror list_models.
                raise LLMInvalidResponseError(f"{provider._display_name} 响应格式无效") from e
            if isinstance(data, dict) and data.get("error"):
                raw = json.dumps(data, ensure_ascii=False)
                if provider._name == "magpie":
                    raise magpie_inference_error(error=data["error"], body=raw)
                detail = data["error"]
                if isinstance(detail, dict):
                    detail = detail.get("message") or json.dumps(detail, ensure_ascii=False)
                raise LLMError(
                    f"{provider._display_name}: {str(detail)[:300]}",
                    upstream_status=502, upstream_body_preview=body_preview(raw),
                )
            return data
        except asyncio.CancelledError:
            raise
        except LLMUpstreamError as e:
            last_error = e
            if not e.retryable or not provider._can_retry_attempt(attempt):
                provider._finalize_upstream_error(e, attempt)
            backoff = await sleep_before_retry(
                attempt=attempt, backoff=backoff, stream=False,
                reason=f"upstream_{e.details.get('upstream_status', 500)}",
                provider_name=provider._name, log=log,
            )
        except (LLMRateLimitError, LLMError) as e:
            last_error = e
            if pool.is_pool_failover_signal(provider, e) and (
                await pool.try_platform_pool_failover(provider, log=log)
            ):
                continue
            wait = rate_limit_retry_plan(
                provider, e, attempt=attempt, ceiling=ceiling, scenario=scenario,
                backoff=backoff, stream=False, log=log,
            )
            await asyncio.sleep(wait)
            clear_cooldown(provider._cooldown_slot(scenario))
            backoff *= _BACKOFF_MULTIPLIER
        except RuntimeError as e:
            translated = provider._translate_closed_client(e)
            if isinstance(translated, LLMClientClosedError):
                raise translated from e
            raise
        except httpx.TimeoutException as e:
            raise_if_task_cancelled(e)
            last_error = timeout_error(provider._name, provider._display_name, e)
            is_connect = isinstance(e, httpx.ConnectTimeout)
            max_attempts = connect_max if is_connect else _MAX_RETRIES
            if not provider._can_retry_attempt(attempt, max_attempts=max_attempts):
                raise last_error from e
            next_backoff = await sleep_before_retry(
                attempt=attempt, backoff=connect_backoff if is_connect else backoff,
                stream=False, reason="connect_timeout" if is_connect else "timeout",
                max_attempts=max_attempts, provider_name=provider._name, log=log,
            )
            if is_connect:
                connect_backoff = next_backoff
            else:
                backoff = next_backoff
        except httpx.HTTPError as e:
            raise_if_task_cancelled(e)
            last_error = network_error_to_llm(provider._name, e)
            is_connect = is_connect_failure(e)
            max_attempts = connect_max if is_connect else _MAX_RETRIES
            if not last_error.retryable or not provider._can_retry_attempt(
                attempt, max_attempts=max_attempts
            ):
                raise last_error from e
            next_backoff = await sleep_before_retry(
                attempt=attempt, backoff=connect_backoff if is_connect else backoff,
                stream=False, reason=type(e).__name__,
                max_attempts=max_attempts, provider_name=provider._name, log=log,
            )
            if is_connect:
                connect_backoff = next_backoff
            else:
                backoff = next_backoff
    raise last_error or LLMError(f"{provider._display_name} 多次重试后仍失败，请稍后重试")


def parse_response(
    data: dict,
    *,
    request: LLMRequest,
    base_url: str,
    latency_ms: int,
    log: Any,
) -> LLMResponse:
    choice = data["choices"][0]
    message = choice["message"]
    tool_calls = None
    if message.get("tool_calls"):
        tool_calls = [
            ToolCall(
                id=tc["id"],
                function=ToolCallFunction(
                    name=tc["function"]["name"],
                    arguments=tc["function"]["arguments"],
                ),
            )
            for tc in message["tool_calls"]
        ]
    usage = _usage_from(data.get("usage", {}))
    finish_reason = choice.get("finish_reason", "stop")
    content = message.get("content") or ""
    raw_body_preview = body_preview(json.dumps(data, ensure_ascii=False))
    empty_diagnosis: str | None = None
    if not content and not tool_calls:
        diagnosis = diagnose_empty_response(
            raw_body=raw_body_preview, finish_reason=finish_reason,
        )
        empty_diagnosis = diagnosis.value
        log.warning(
            "llm.empty_response", model=data.get("model", request.model),
            scenario=request.scenario, raw_body_preview=raw_body_preview,
            finish_reason=finish_reason, usage=usage.as_dict(),
            diagnosis=empty_diagnosis, base_url=base_url,
        )
    # Success / failure metrics: ``observe_provider`` fence (build_provider).
    return LLMResponse(
        content=content,
        reasoning_content=_reasoning_text(message) or message.get("reasoning_content"),
        tool_calls=tool_calls, usage=usage, finish_reason=finish_reason,
        model=data.get("model", request.model), latency_ms=latency_ms,
        empty_diagnosis=empty_diagnosis,
        empty_raw_preview=raw_body_preview if empty_diagnosis else None,
        thinking_blocks=normalize_thinking_blocks(message.get("thinking_blocks")),
    )
