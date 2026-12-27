"""Streaming retry loop for the OpenAI-compatible provider."""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from typing import Any

import httpx

from agentcore.core.errors import (
    LLMClientClosedError,
    LLMError,
    LLMRateLimitError,
    LLMUpstreamError,
)
from agentcore.core.net import abort_httpx_response
from agentcore.core.task_cancel import raise_if_task_cancelled
from agentcore.llm.provider import pool
from agentcore.llm.provider.call_budget import provider_retry_ceiling
from agentcore.llm.provider.cooldown_gate import clear_cooldown
from agentcore.llm.provider.protocol import LLMChunk, LLMRequest, ToolCallDelta
from agentcore.llm.provider.retry import (
    _IO_ATTEMPT_CEILING,
    sleep_before_retry,
)
from agentcore.llm.provider.stream import StreamAttempt
from agentcore.llm.provider.stream_retry import StreamRetryState


async def _unary_bypass(
    provider: Any, request: LLMRequest, *, log: Any
) -> AsyncIterator[LLMChunk]:
    log.info(
        "llm.inference_unary_bypass",
        base_url=provider._base_url,
        scenario=request.scenario,
    )
    resp = await provider.complete(request)
    if resp.reasoning_content:
        yield LLMChunk(delta_reasoning=resp.reasoning_content)
    if resp.content:
        yield LLMChunk(delta_content=resp.content)
    if resp.tool_calls:
        deltas = [
            ToolCallDelta(
                index=i,
                id=tc.id,
                function_name=tc.function.name,
                arguments_delta=tc.function.arguments,
            )
            for i, tc in enumerate(resp.tool_calls)
        ]
        yield LLMChunk(delta_tool_calls=deltas)
    yield LLMChunk(
        finish_reason=resp.finish_reason,
        usage=resp.usage,
        empty_diagnosis=resp.empty_diagnosis,
        empty_raw_preview=resp.empty_raw_preview,
        thinking_blocks=resp.thinking_blocks,
    )


async def run_stream(
    provider: Any,
    request: LLMRequest,
    *,
    monotonic: Any,
    log: Any,
) -> AsyncIterator[LLMChunk]:
    """Parse-and-retry stream: retry loop sees semantic commit state in-place.

    ``committed`` flips on the first content or tool_call delta. Reasoning,
    role-only, usage-only, and keepalive chunks do not commit. Pre-commit
    transport/upstream failures transparently retry the whole request;
    a clean EOF after reasoning-only (no ``finish_reason``, no content /
    tools) is the same class — some gateways close the SSE mid-think
    without raising. Post-commit disconnect yields ``aborted`` instead of
    raising so the engine can keep the partial. A transparent retry yields
    ``stream_reset`` so consumers drop ephemeral reasoning before the next
    attempt.
    """
    # Sidecar→localhost inference SSE can stall at 0 chunks while the proxy
    # still finishes upstream (proxy_spend_enqueued then llm.stream_stalled).
    # Opt-in unary bypass for dogfood / probe: AGENTCORE_INFERENCE_UNARY=1.
    if (
        os.environ.get("AGENTCORE_INFERENCE_UNARY", "").strip().lower()
        in {"1", "true", "yes"}
        and provider._is_inference_hop
    ):
        async for chunk in _unary_bypass(provider, request, log=log):
            yield chunk
        return

    payload = provider._build_payload(request, stream=True)
    retry_state = StreamRetryState(provider, request, log=log)
    started = monotonic()
    provider._ensure_client_open()

    for attempt in range(_IO_ATTEMPT_CEILING):
        raise_if_task_cancelled()
        provider._enforce_declared_tool_surface(payload)
        # Same per-attempt narrowing as the unary loop. Streaming turns are the
        # interactive ones and carry no patience, so this is normally the
        # unchanged ``MAX_RETRY_AFTER`` — and a request that arrived carrying one
        # anyway is refused there rather than quietly re-timing the turn.
        ceiling = provider_retry_ceiling(
            scenario=request.scenario,
            patience=request.retry_patience_seconds,
            elapsed=monotonic() - started,
        )
        await pool.await_shared_cooldown(
            provider,
            scenario=request.scenario,
            ceiling=ceiling,
            attempt=attempt,
            stream=True,
            log=log,
        )
        attempt_state = StreamAttempt(
            provider_name=provider._name,
            display_name=provider._display_name,
        )
        in_flight: httpx.Response | None = None
        try:
            provider._ensure_client_open()
            async with provider._client.stream(
                "POST",
                "/chat/completions",
                json=payload,
                headers=provider._request_headers() or None,
            ) as response:
                in_flight = response
                body = await response.aread() if response.status_code >= 400 else None
                if body is not None and provider._try_omit_temperature_once(
                    payload, response.status_code, body, stream=True
                ):
                    continue
                provider._raise_for_status(
                    response.status_code,
                    retry_state.backoff,
                    response.headers,
                    body=body,
                    attempt=attempt,
                    scenario=request.scenario,
                    retry_ceiling=ceiling,
                    payload=payload,
                )
                clear_cooldown(provider._cooldown_slot(request.scenario))
                async for line in response.aiter_lines():
                    for chunk in attempt_state.feed(line):
                        if chunk.delta_reasoning:
                            retry_state.yielded_ephemeral = True
                        yield chunk
                    if attempt_state.done:
                        break

                outcome = attempt_state.finish(
                    yielded_ephemeral=retry_state.yielded_ephemeral
                )
                if outcome.kind == "aborted":
                    return
                if outcome.kind == "committed":
                    return
                if outcome.kind == "retryable" and provider._can_retry_attempt(attempt):
                    yield LLMChunk(stream_reset=True)
                    retry_state.yielded_ephemeral = False
                    retry_state.backoff = await sleep_before_retry(
                        attempt=attempt,
                        backoff=retry_state.backoff,
                        stream=True,
                        reason="reasoning_only_incomplete",
                        partial_sse_lines=attempt_state.lines_seen,
                        provider_name=provider._name,
                        log=log,
                    )
                    continue
                if not outcome.forwarded:
                    log.warning(
                        "llm.empty_response",
                        model=request.model,
                        scenario=request.scenario,
                        raw_body_preview=outcome.raw_body_preview,
                        finish_reason=outcome.last_finish_reason,
                        usage=outcome.last_usage.as_dict() if outcome.last_usage else {},
                        diagnosis=outcome.diagnosis,
                        base_url=provider._base_url,
                        sse_tail=outcome.last_lines,
                    )
                for chunk in outcome.chunks:
                    yield chunk
                return

        except asyncio.CancelledError:
            await abort_httpx_response(in_flight)
            raise
        except LLMUpstreamError as e:
            async for chunk in retry_state.handle_upstream(e, attempt_state, attempt):
                yield chunk
            if retry_state.stop:
                return
        except (LLMRateLimitError, LLMError) as e:
            async for chunk in retry_state.handle_llm(e, attempt_state, attempt, ceiling):
                yield chunk
            if retry_state.stop:
                return
        except httpx.TimeoutException as e:
            async for chunk in retry_state.handle_timeout(e, attempt_state, attempt):
                yield chunk
            if retry_state.stop:
                return
        except httpx.HTTPError as e:
            async for chunk in retry_state.handle_http(e, attempt_state, attempt):
                yield chunk
            if retry_state.stop:
                return
        except RuntimeError as e:
            translated = provider._translate_closed_client(e)
            if isinstance(translated, LLMClientClosedError):
                raise translated from e
            raise

    raise retry_state.last_error or LLMError(
        f"{provider._display_name} 多次重试后仍失败，请稍后重试"
    )
