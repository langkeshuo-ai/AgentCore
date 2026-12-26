"""Generic OpenAI-compatible LLM provider — the single production implementation."""

from __future__ import annotations

import asyncio
import json
import os
import time
from collections.abc import AsyncIterator
from dataclasses import replace
from typing import Literal
from urllib.parse import urlsplit

import httpx

from agentcore.core.errors import (
    RETRY_AFTER_UNKNOWN,
    InferenceTokenExpiredError,
    LLMAuthError,
    LLMClientClosedError,
    LLMError,
    LLMInsufficientBalanceError,
    LLMInvalidResponseError,
    LLMQuotaExceededError,
    LLMRateLimitError,
    LLMTimeoutError,
    LLMUpstreamError,
    mark_llm_leaf_exhausted,
    upstream_rate_limit_error,
)
from agentcore.core.logging import get_logger
from agentcore.core.net import abort_httpx_response
from agentcore.core.task_cancel import raise_if_task_cancelled
from agentcore.llm.errors import (
    body_preview,
    client_error_message,
    diagnose_empty_response,
    is_auth_rejection,
    is_balance_exhausted,
    magpie_inference_error,
    opencode_credits_product_message,
    opencode_go_limit_name,
    opencode_structured_error_type,
    opencode_typed_client_error,
    upstream_client_error,
    upstream_error,
)
from agentcore.llm.http_pool import acquire_llm_http_client, origin_key
from agentcore.llm.provider.call_budget import provider_retry_ceiling
from agentcore.llm.provider.cooldown_gate import (
    arm_cooldown,
    clear_cooldown,
    cooldown_key,
    cooldown_remaining,
    cooldown_slot_key,
    peek_cooldown,
)
from agentcore.llm.provider.error_mapping import raise_for_status as _raise_http_status
from agentcore.llm.provider.protocol import (
    TURN_SCALE_SCENARIOS,
    LLMChunk,
    LLMRequest,
    LLMResponse,
    ToolCall,
    ToolCallDelta,
    ToolCallFunction,
    connect_retry_policy,
    normalize_thinking_blocks,
)
from agentcore.llm.provider.retry import (  # noqa: F401
    _BACKOFF_MULTIPLIER,
    _CONNECT_INITIAL_BACKOFF,
    _CONNECT_MAX_RETRIES,
    _INITIAL_BACKOFF,
    _IO_ATTEMPT_CEILING,
    _MAX_RETRIES,
    _MAX_RETRY_AFTER,
    _RATE_LIMIT_MAX_RETRIES,
    RetryPolicy,
    _cooldown_fields,
    _error_cooldown,
    _no_retry_reason,
    _parse_retry_after,
    _rate_limit_should_retry,
    _retry_wait,
)
from agentcore.llm.provider.stream import StreamAttempt
from agentcore.llm.provider.transport import HttpTransport
from agentcore.llm.provider.wire import (  # noqa: F401
    _PROBE_TOOLS_MAX_TOKENS,
    _PROBE_TOOLS_RETRY,
    WireContext,
    WirePayloadBuilder,
    _is_images_unsupported_rejection,
    _is_tools_unsupported_rejection,
    _note_images_rejected,
    _payload_has_image_url,
    _reasoning_text,
    _usage_from,
)
from agentcore.llm.provider.wire_dialect import resolve_wire_dialect
from agentcore.llm.retry_after import RetryAfter

logger = get_logger(__name__)

# Re-exported transport helpers: native_leaf / anthropic and tests import them here.
_leaf_http_headers = HttpTransport.leaf_http_headers
_outbound_call_headers = HttpTransport.outbound_call_headers
_request_attribution_headers = HttpTransport.request_attribution_headers

_RETRY_POLICY = RetryPolicy()


class OpenAICompatibleProvider:
    """OpenAI-compatible ``/chat/completions`` provider."""

    def __init__(
        self,
        *,
        name: str,
        api_key: str,
        base_url: str,
        extra_headers: dict[str, str] | None = None,
        display_name: str | None = None,
        provider_id: str | None = None,
    ) -> None:
        from agentcore.llm.magpie import require_local_egress

        require_local_egress(name=name, base_url=base_url, api_key=api_key, provider_id=provider_id)
        self._provider_id = provider_id
        from agentcore.config.local import is_local_mode

        # Only Magpie and the scoped API hop own opaque IDs and request replay.
        self._gateway_owned = name == "magpie" or (is_local_mode() and provider_id is None)
        self._name = name
        # User-facing label for error copy. Logs / pricing keep ``_name``.
        # Never fall back to internal credential sources ``user`` / ``platform``.
        shown = (display_name or "").strip()
        if shown:
            self._display_name = shown
        elif name == "platform":
            self._display_name = "平台"
        elif name == "user":
            self._display_name = "服务商"
        else:
            self._display_name = name
        from agentcore.llm.credentials import require_http_header_safe_api_key

        self._api_key = require_http_header_safe_api_key(api_key)
        self._base_url = base_url.rstrip("/")
        self._extra_headers = dict(extra_headers) if extra_headers else None
        if self._extra_headers:
            for _hk, hv in self._extra_headers.items():
                try:
                    str(hv).encode("ascii")
                except UnicodeEncodeError as e:
                    from agentcore.core.errors import ValidationError

                    raise ValidationError(
                        "自定义请求头含有非 ASCII 字符，无法发送。请检查服务商额外 Header。"
                    ) from e
        self._closed = False
        self._wire = WirePayloadBuilder()
        self._client = acquire_llm_http_client(self._base_url)
        self._cooldown_key = cooldown_key(self._name, self._api_key, self._base_url)

    def _cooldown_slot(self, scenario: str) -> str:
        """Credential key plus scenario lane (turn vs title vs compaction)."""
        return cooldown_slot_key(self._cooldown_key, scenario)

    @property
    def name(self) -> str:
        return self._name

    @property
    def display_name(self) -> str:
        return self._display_name

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def _is_inference_hop(self) -> bool:
        """True when this leaf talks to our own cloud proxy instead of a vendor."""
        try:
            path = urlsplit(self._base_url).path.rstrip("/")
        except ValueError:
            return False
        return path.endswith("/v1/inference/v1")

    @property
    def _credential_source(self) -> str | None:
        """Who funds this leaf's key — the platform-vs-BYOK CTA split (平台LLM接入 §二).

        ``None`` on the inference hop: the sidecar's local carrier defaults its
        source to ``user`` whoever actually pays, so the payer is only knowable
        from the cloud's own envelope (``inference_envelope_error``). Guessing
        there would brand a BYOK wall as a platform one.
        """
        if self._is_inference_hop:
            return None
        if self._name == "magpie":
            return "magpie"
        return "platform" if self._name == "platform" else "user"

    def _insufficient_balance_error(
        self, *, status: int, body: bytes | str | None = None
    ) -> LLMInsufficientBalanceError:
        """Balance wall with OpenCode CreditsError family copy when typed."""
        message = None
        if opencode_structured_error_type(body) == "creditserror":
            message = opencode_credits_product_message(
                platform=self._name == "platform"
            )
        return LLMInsufficientBalanceError(
            message,
            provider_name=self._name,
            display_name=self._display_name,
            upstream_status=status,
            upstream_body_preview=body_preview(body),
        )

    def _opencode_typed_client_error(
        self, *, status: int, body: bytes | str | None
    ) -> LLMError | None:
        return opencode_typed_client_error(
            body,
            status=status,
            platform=self._name == "platform",
        )

    def _note_images_rejected(self, model_id: str) -> None:
        _note_images_rejected(model_id)

    async def _await_shared_cooldown(
        self, *, scenario: str, ceiling: float, attempt: int, stream: bool
    ) -> None:
        """If a sibling on this lane armed a slot, raise immediately — do not sleep or probe.

        Turn-scale chat/agent also consult the platform-pool member remaining.
        Background one-shots (title / compaction / …) do not: a title day-reset
        must not skip compaction's own probe via the pool cooling stamp.
        """
        slot_key = self._cooldown_slot(scenario)
        remaining = cooldown_remaining(slot_key)
        if remaining <= 0 and scenario in TURN_SCALE_SCENARIOS:
            remaining = self._platform_account_remaining()
        if remaining <= 0:
            return
        if await self._try_platform_pool_failover():
            return
        slot = peek_cooldown(slot_key)
        source = slot.source if slot is not None else RETRY_AFTER_UNKNOWN
        seconds = slot.seconds if slot is not None else remaining
        logger.info(
            "llm.rate_limit_no_retry",
            provider=self._name,
            scenario=scenario,
            attempt=attempt + 1,
            **_cooldown_fields(seconds, source),
            ceiling_sec=ceiling,
            stream=stream,
            reason="shared_cooldown",
        )
        err = upstream_rate_limit_error(
            seconds,
            credential_source=self._credential_source,
            retry_ceiling=ceiling,
            retry_after_source=source,
        )
        mark_llm_leaf_exhausted(err)
        raise err

    def _uses_platform_pool(self) -> bool:
        return self._name == "platform" and not self._is_inference_hop

    def _enforce_declared_tool_surface(self, payload: dict) -> None:
        """Fail locally when this pool member declared a cap the assembled tools exceed."""
        self._wire.enforce_declared_tool_surface(
            payload,
            uses_platform_pool=self._uses_platform_pool(),
            api_key=self._api_key,
            base_url=self._base_url,
        )

    def _is_pool_failover_signal(self, error: LLMError) -> bool:
        # Long attested 429s become LLMQuotaExceededError on the platform leaf;
        # that is the fill-first switch signal, not a reason to stick to the key.
        # 403 RegionError is a per-workspace config miss: hop before commit.
        # CreditsError / workspace month-or-member caps: this key is empty, hop.
        # AuthError (ban / bad key) stays off this list — must not walk the pool.
        if isinstance(error, LLMAuthError):
            return False
        if isinstance(error, (LLMRateLimitError, LLMQuotaExceededError)):
            return True
        if isinstance(error, LLMInsufficientBalanceError):
            return self._uses_platform_pool()
        preview = error.details.get("upstream_body_preview")
        if not isinstance(preview, str):
            return False
        kind = opencode_structured_error_type(preview)
        if kind == "regionerror":
            return True
        return kind in {"monthlylimiterror", "userlimiterror"} and self._uses_platform_pool()

    def _platform_account_remaining(self) -> float:
        if not self._uses_platform_pool():
            return 0.0
        from agentcore.llm.platform_pool_scheduler import platform_account_remaining

        return platform_account_remaining(self._api_key, self._base_url)

    def _record_platform_pool_rate_limit(
        self, *, retry_after: RetryAfter, body: bytes | str | None
    ) -> None:
        if not self._uses_platform_pool():
            return
        from agentcore.llm.platform_pool_scheduler import record_platform_rate_limit

        record_platform_rate_limit(
            api_key=self._api_key,
            base_url=self._base_url,
            retry_after_seconds=retry_after.declared,
            retry_after_source=retry_after.source,
            limit_name=opencode_go_limit_name(body),
        )

    def _record_platform_pool_block(self, *, reason: str = "upstream_401") -> None:
        if not self._uses_platform_pool():
            return
        from agentcore.llm.platform_pool_scheduler import record_platform_auth_block

        record_platform_auth_block(
            api_key=self._api_key, base_url=self._base_url, reason=reason
        )

    def _record_platform_pool_exhausted(
        self, *, reason: str, retry_after: RetryAfter | None = None
    ) -> None:
        if not self._uses_platform_pool():
            return
        from agentcore.llm.platform_pool_scheduler import record_platform_account_exhausted

        declared = (
            retry_after.declared
            if retry_after is not None and retry_after.declared is not None
            else None
        )
        record_platform_account_exhausted(
            api_key=self._api_key,
            base_url=self._base_url,
            reason=reason,
            retry_after_seconds=declared,
        )

    async def _try_platform_pool_failover(self) -> bool:
        """Rebind to the next fill-first member. True = retry now, do not sleep."""
        if not self._uses_platform_pool():
            return False
        from agentcore.llm.credentials import (
            bind_platform_credential_id,
            require_http_header_safe_api_key,
        )
        from agentcore.llm.platform_pool_scheduler import failover_member, member_for_credentials

        current = member_for_credentials(self._api_key, self._base_url)
        nxt = failover_member(api_key=self._api_key, base_url=self._base_url)
        if nxt is None:
            return False
        new_key = require_http_header_safe_api_key(nxt.api_key)
        new_url = nxt.base_url.rstrip("/")
        from_id = current.id if current is not None else ""
        old_origin = origin_key(self._base_url)
        self._api_key = new_key
        self._base_url = new_url
        if origin_key(new_url) != old_origin:
            self._client = acquire_llm_http_client(new_url)
        self._cooldown_key = cooldown_key(self._name, self._api_key, self._base_url)
        bind_platform_credential_id(nxt.id)
        logger.info(
            "platform_pool.failover",
            from_credential_id=from_id,
            to_credential_id=nxt.id,
        )
        return True

    def _rate_limit_retry_plan(
        self,
        error: LLMError,
        *,
        attempt: int,
        ceiling: float,
        scenario: str,
        backoff: float,
        stream: bool,
    ) -> float:
        """Arm the shared gate. Return seconds to sleep, or raise (leaf exhausted)."""
        retry_after, cooldown_source = _error_cooldown(error)
        if retry_after is not None and retry_after > 0:
            arm_cooldown(
                self._cooldown_slot(scenario),
                retry_after,
                cooldown_source or RETRY_AFTER_UNKNOWN,
            )
        decision = _RETRY_POLICY.plan(
            error,
            attempt=attempt,
            ceiling=ceiling,
            scenario=scenario,
            backoff=backoff,
            gateway_owned=self._gateway_owned,
        )
        if decision.action == "fail":
            if isinstance(error, LLMRateLimitError):
                if decision.reason is not None:
                    logger.info(
                        "llm.rate_limit_no_retry",
                        provider=self._name,
                        scenario=scenario,
                        attempt=attempt + 1,
                        **_cooldown_fields(decision.retry_after, decision.cooldown_source),
                        ceiling_sec=ceiling,
                        stream=stream,
                        reason=decision.reason,
                    )
                mark_llm_leaf_exhausted(error)
            raise error
        logger.info(
            "llm.call_retried",
            provider=self._name,
            attempt=attempt + 1,
            max_attempts=decision.max_attempts,
            wait_sec=decision.wait,
            **_cooldown_fields(decision.retry_after, decision.cooldown_source),
            stream=stream,
            reason=type(error).__name__,
        )
        return decision.wait

    def _auth_headers(self) -> dict[str, str]:
        return HttpTransport.leaf_http_headers(
            api_key=self._api_key,
            base_url=self._base_url,
            extra=self._extra_headers,
        )

    def _request_headers(self) -> dict[str, str]:
        """Auth + billing/session. The pooled client has no tenant secrets."""
        return {
            **self._auth_headers(),
            **HttpTransport.outbound_call_headers(self._base_url),
        }

    def clone(self) -> OpenAICompatibleProvider:
        """Independent instance (own close flag); HTTP transport is origin-pooled."""
        return OpenAICompatibleProvider(
            name=self._name,
            api_key=self._api_key,
            base_url=self._base_url,
            extra_headers=self._extra_headers,
            display_name=self._display_name,
            provider_id=self._provider_id,
        )

    async def complete(self, request: LLMRequest) -> LLMResponse:
        payload = self._build_payload(request, stream=False)
        start = time.monotonic()
        data = await self._request_with_retry(
            payload, scenario=request.scenario, patience=request.retry_patience_seconds
        )
        latency_ms = int((time.monotonic() - start) * 1000)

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
                raw_body=raw_body_preview,
                finish_reason=finish_reason,
            )
            empty_diagnosis = diagnosis.value
            logger.warning(
                "llm.empty_response",
                model=data.get("model", request.model),
                scenario=request.scenario,
                raw_body_preview=raw_body_preview,
                finish_reason=finish_reason,
                usage=usage.as_dict(),
                diagnosis=empty_diagnosis,
                base_url=self._base_url,
            )
        # Success / failure metrics: ``observe_provider`` fence (build_provider).
        return LLMResponse(
            content=content,
            reasoning_content=_reasoning_text(message) or message.get("reasoning_content"),
            tool_calls=tool_calls,
            usage=usage,
            finish_reason=finish_reason,
            model=data.get("model", request.model),
            latency_ms=latency_ms,
            empty_diagnosis=empty_diagnosis,
            empty_raw_preview=raw_body_preview if empty_diagnosis else None,
            thinking_blocks=normalize_thinking_blocks(message.get("thinking_blocks")),
        )

    async def stream(self, request: LLMRequest) -> AsyncIterator[LLMChunk]:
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
            and self._is_inference_hop
        ):
            logger.info(
                "llm.inference_unary_bypass",
                base_url=self._base_url,
                scenario=request.scenario,
            )
            resp = await self.complete(request)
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
            return

        payload = self._build_payload(request, stream=True)
        last_error: Exception | None = None
        backoff = _INITIAL_BACKOFF
        # Connect-class failures run their own budget/backoff chain (a dropped
        # turn costs far more than a dropped one-shot); tracked separately so a
        # 5xx retry in between does not reset or inflate it.
        connect_max, connect_backoff = connect_retry_policy(request.scenario)
        yielded_ephemeral = False
        started = time.monotonic()
        self._ensure_client_open()

        for attempt in range(_IO_ATTEMPT_CEILING):
            raise_if_task_cancelled()
            self._enforce_declared_tool_surface(payload)
            # Same per-attempt narrowing as the unary loop. Streaming turns are the
            # interactive ones and carry no patience, so this is normally the
            # unchanged ``MAX_RETRY_AFTER`` — and a request that arrived carrying one
            # anyway is refused there rather than quietly re-timing the turn.
            ceiling = provider_retry_ceiling(
                scenario=request.scenario,
                patience=request.retry_patience_seconds,
                elapsed=time.monotonic() - started,
            )
            await self._await_shared_cooldown(
                scenario=request.scenario,
                ceiling=ceiling,
                attempt=attempt,
                stream=True,
            )
            attempt_state = StreamAttempt(
                provider_name=self._name,
                display_name=self._display_name,
            )
            in_flight: httpx.Response | None = None
            try:
                self._ensure_client_open()
                async with self._client.stream(
                    "POST",
                    "/chat/completions",
                    json=payload,
                    headers=self._request_headers() or None,
                ) as response:
                    in_flight = response
                    body = await response.aread() if response.status_code >= 400 else None
                    if body is not None and self._try_omit_temperature_once(
                        payload, response.status_code, body, stream=True
                    ):
                        continue
                    self._raise_for_status(
                        response.status_code,
                        backoff,
                        response.headers,
                        body=body,
                        attempt=attempt,
                        scenario=request.scenario,
                        retry_ceiling=ceiling,
                        payload=payload,
                    )
                    clear_cooldown(self._cooldown_slot(request.scenario))
                    async for line in response.aiter_lines():
                        for chunk in attempt_state.feed(line):
                            if chunk.delta_reasoning:
                                yielded_ephemeral = True
                            yield chunk
                        if attempt_state.done:
                            break

                    outcome = attempt_state.finish(yielded_ephemeral=yielded_ephemeral)
                    if outcome.kind == "aborted":
                        return
                    if outcome.kind == "committed":
                        return
                    if outcome.kind == "retryable" and self._can_retry_attempt(attempt):
                        yield LLMChunk(stream_reset=True)
                        yielded_ephemeral = False
                        backoff = await self._sleep_before_retry(
                            attempt=attempt,
                            backoff=backoff,
                            stream=True,
                            reason="reasoning_only_incomplete",
                            partial_sse_lines=attempt_state.lines_seen,
                        )
                        continue
                    if not outcome.forwarded:
                        logger.warning(
                            "llm.empty_response",
                            model=request.model,
                            scenario=request.scenario,
                            raw_body_preview=outcome.raw_body_preview,
                            finish_reason=outcome.last_finish_reason,
                            usage=outcome.last_usage.as_dict() if outcome.last_usage else {},
                            diagnosis=outcome.diagnosis,
                            base_url=self._base_url,
                            sse_tail=outcome.last_lines,
                        )
                    for chunk in outcome.chunks:
                        yield chunk
                    return

            except asyncio.CancelledError:
                await abort_httpx_response(in_flight)
                raise
            except LLMUpstreamError as e:
                last_error = e
                if attempt_state.committed:
                    logger.warning(
                        "llm.stream_partial_disconnect",
                        provider=self._name,
                        partial_sse_lines=attempt_state.lines_seen,
                        reason=f"upstream_{e.details.get('upstream_status', 500)}",
                        committed=True,
                    )
                    yield LLMChunk(aborted=True)
                    return
                if not e.retryable or not self._can_retry_attempt(attempt):
                    self._finalize_upstream_error(e, attempt)
                if yielded_ephemeral:
                    yield LLMChunk(stream_reset=True)
                    yielded_ephemeral = False
                backoff = await self._sleep_before_retry(
                    attempt=attempt,
                    backoff=backoff,
                    stream=True,
                    reason=f"upstream_{e.details.get('upstream_status', 500)}",
                    partial_sse_lines=attempt_state.lines_seen,
                )
            except (LLMRateLimitError, LLMError) as e:
                last_error = e
                if attempt_state.committed:
                    logger.warning(
                        "llm.stream_partial_disconnect",
                        provider=self._name,
                        partial_sse_lines=attempt_state.lines_seen,
                        reason=type(e).__name__,
                        committed=True,
                    )
                    yield LLMChunk(aborted=True)
                    return
                if self._is_pool_failover_signal(e) and (
                    await self._try_platform_pool_failover()
                ):
                    if yielded_ephemeral:
                        yield LLMChunk(stream_reset=True)
                        yielded_ephemeral = False
                    continue
                wait = self._rate_limit_retry_plan(
                    e,
                    attempt=attempt,
                    ceiling=ceiling,
                    scenario=request.scenario,
                    backoff=backoff,
                    stream=True,
                )
                if yielded_ephemeral:
                    yield LLMChunk(stream_reset=True)
                    yielded_ephemeral = False
                await asyncio.sleep(wait)
                clear_cooldown(self._cooldown_slot(request.scenario))
                backoff *= _BACKOFF_MULTIPLIER
            except httpx.TimeoutException as e:
                raise_if_task_cancelled(e)
                last_error = (
                    self._network_error_to_llm(e) if self._name == "magpie"
                    else LLMTimeoutError(f"连接 {self._display_name} 超时，请检查网络后重试")
                )
                if attempt_state.committed:
                    logger.warning(
                        "llm.stream_partial_disconnect",
                        provider=self._name,
                        partial_sse_lines=attempt_state.lines_seen,
                        reason="timeout",
                        committed=True,
                    )
                    yield LLMChunk(aborted=True)
                    return
                is_connect = isinstance(e, httpx.ConnectTimeout)
                max_attempts = connect_max if is_connect else _MAX_RETRIES
                if not self._can_retry_attempt(attempt, max_attempts=max_attempts):
                    raise last_error from e
                if yielded_ephemeral:
                    yield LLMChunk(stream_reset=True)
                    yielded_ephemeral = False
                next_backoff = await self._sleep_before_retry(
                    attempt=attempt,
                    backoff=connect_backoff if is_connect else backoff,
                    stream=True,
                    reason="connect_timeout" if is_connect else "timeout",
                    partial_sse_lines=attempt_state.lines_seen,
                    max_attempts=max_attempts,
                )
                if is_connect:
                    connect_backoff = next_backoff
                else:
                    backoff = next_backoff
            except httpx.HTTPError as e:
                raise_if_task_cancelled(e)
                last_error = self._network_error_to_llm(e)
                if attempt_state.committed:
                    logger.warning(
                        "llm.stream_partial_disconnect",
                        provider=self._name,
                        partial_sse_lines=attempt_state.lines_seen,
                        reason=type(e).__name__,
                        committed=True,
                    )
                    yield LLMChunk(aborted=True)
                    return
                is_connect = self._is_connect_failure(e)
                max_attempts = connect_max if is_connect else _MAX_RETRIES
                if not last_error.retryable or not self._can_retry_attempt(
                    attempt, max_attempts=max_attempts
                ):
                    raise last_error from e
                if yielded_ephemeral:
                    yield LLMChunk(stream_reset=True)
                    yielded_ephemeral = False
                next_backoff = await self._sleep_before_retry(
                    attempt=attempt,
                    backoff=connect_backoff if is_connect else backoff,
                    stream=True,
                    reason=type(e).__name__,
                    partial_sse_lines=attempt_state.lines_seen,
                    max_attempts=max_attempts,
                )
                if is_connect:
                    connect_backoff = next_backoff
                else:
                    backoff = next_backoff
            except RuntimeError as e:
                translated = self._translate_closed_client(e)
                if isinstance(translated, LLMClientClosedError):
                    raise translated from e
                raise

        raise last_error or LLMError(f"{self._display_name} 多次重试后仍失败，请稍后重试")

    def _build_payload(self, request: LLMRequest, *, stream: bool) -> dict:
        return self._wire.build(
            request,
            stream=stream,
            ctx=WireContext(
                gateway_owned=self._gateway_owned,
                base_url=self._base_url,
                is_inference_hop=self._is_inference_hop,
            ),
        )

    def _raise_for_status(
        self,
        status_code: int,
        backoff: float,
        headers,
        *,
        body: bytes | None = None,
        attempt: int = 0,
        scenario: str = "chat",
        retry_ceiling: float | None = None,
        payload: dict | None = None,
    ) -> None:
        _raise_http_status(
            self,
            status_code,
            backoff,
            headers,
            body=body,
            attempt=attempt,
            scenario=scenario,
            retry_ceiling=retry_ceiling,
            payload=payload,
            log=logger,
        )

    @staticmethod
    def _is_dns_failure(exc: BaseException) -> bool:
        """True when the transport failure is hostname resolution (not TCP/TLS)."""
        detail = str(exc).strip().lower()
        return any(
            needle in detail
            for needle in (
                "name or service not known",
                "getaddrinfo failed",
                "nodename nor servname",
                "temporary failure in name resolution",
                "errno -2",
            )
        )

    def _probe_connect_error(self, exc: httpx.HTTPError) -> LLMError:
        """User-facing connect error for settings「测试连接」/ model discovery."""
        if isinstance(exc, httpx.TimeoutException):
            return LLMTimeoutError(f"连接 {self._display_name} 超时，请检查网络后重试")
        if self._is_dns_failure(exc):
            return LLMError(
                f"无法连接 {self._display_name}：域名无法解析。"
                "请确认 Base URL 拼写正确，且为公网可达地址"
                "（公司内网域名通常无法从云端访问）"
            )
        return LLMError(
            f"无法连接 {self._display_name}：端点不可达，请确认 Base URL 可从公网访问"
        )

    def _network_error_to_llm(self, exc: httpx.HTTPError) -> LLMError:
        """Map transport failures without replaying a gateway-owned request."""
        if self._name == "magpie":
            from agentcore.llm.magpie import MagpieError

            return MagpieError("unavailable")
        if isinstance(exc, httpx.TimeoutException):
            return LLMTimeoutError("连接上游模型服务超时，请检查网络后重试")
        if self._is_dns_failure(exc):
            return upstream_error(
                "上游域名无法解析；请确认 Base URL 为公网可达地址"
                "（公司内网域名通常无法从云端访问）",
                status=502,
                body=str(exc).strip().encode() or b"dns",
                provider=self._name,
            )
        detail = str(exc).strip() or type(exc).__name__
        return upstream_error(
            "上游模型服务连接中断，请稍后再试",
            status=502,
            body=detail.encode(),
            provider=self._name,
        )

    @staticmethod
    def _is_connect_failure(exc: BaseException) -> bool:
        """True for httpx connect-class failures (not read / write timeouts)."""
        return isinstance(exc, (httpx.ConnectTimeout, httpx.ConnectError))

    def _can_retry_attempt(self, attempt: int, *, max_attempts: int | None = None) -> bool:
        return _RETRY_POLICY.can_retry_attempt(
            attempt,
            max_attempts=max_attempts,
            gateway_owned=self._gateway_owned,
        )

    def _try_omit_temperature_once(
        self,
        payload: dict,
        status_code: int,
        body: bytes | None,
        *,
        stream: bool,
    ) -> bool:
        """Strip ``temperature`` and signal one retry when upstream rejects it."""
        return self._wire.try_omit_temperature_once(
            payload,
            status_code,
            body,
            gateway_owned=self._gateway_owned,
            provider_name=self._name,
            stream=stream,
            log=logger,
        )

    async def _sleep_before_retry(
        self,
        *,
        attempt: int,
        backoff: float,
        stream: bool,
        reason: str,
        partial_sse_lines: int = 0,
        max_attempts: int | None = None,
    ) -> float:
        raise_if_task_cancelled()
        wait = backoff
        logger.info(
            "llm.call_retried",
            provider=self._name,
            attempt=attempt + 1,
            max_attempts=max_attempts if max_attempts is not None else _MAX_RETRIES,
            wait_sec=wait,
            stream=stream,
            reason=reason,
            partial_sse_lines=partial_sse_lines or None,
        )
        await asyncio.sleep(wait)
        return backoff * _BACKOFF_MULTIPLIER

    def _finalize_upstream_error(
        self, err: LLMUpstreamError, attempt: int
    ) -> None:
        upstream = err.upstream
        if upstream is not None:
            upstream = replace(upstream, attempts=attempt + 1)
        raise upstream_error(
            err.message,
            status=err.details.get("upstream_status", 500),
            body=err.details.get("upstream_body_preview"),
            retry_attempts=attempt + 1,
            provider=self._name,
            upstream=upstream,
        ) from err

    async def _request_with_retry(
        self, payload: dict, *, scenario: str = "chat", patience: float | None = None
    ) -> dict:
        last_error: Exception | None = None
        backoff = _INITIAL_BACKOFF
        # Mirrors ``stream``: connect-class failures keep their own budget/backoff.
        connect_max, connect_backoff = connect_retry_policy(scenario)
        started = time.monotonic()
        self._ensure_client_open()
        for attempt in range(_IO_ATTEMPT_CEILING):
            raise_if_task_cancelled()
            self._enforce_declared_tool_surface(payload)
            # Recomputed each attempt: a 429 we already slept off spent part of the
            # caller's wall clock, so the next cooldown is judged against what is
            # actually left rather than the patience we started with.
            ceiling = provider_retry_ceiling(
                scenario=scenario, patience=patience, elapsed=time.monotonic() - started
            )
            await self._await_shared_cooldown(
                scenario=scenario, ceiling=ceiling, attempt=attempt, stream=False
            )
            try:
                self._ensure_client_open()
                response = await self._client.post(
                    "/chat/completions",
                    json=payload,
                    headers=self._request_headers() or None,
                )
                body = response.content if response.status_code >= 400 else None
                if body is not None and self._try_omit_temperature_once(
                    payload, response.status_code, body, stream=False
                ):
                    continue
                self._raise_for_status(
                    response.status_code,
                    backoff,
                    response.headers,
                    body=body,
                    attempt=attempt,
                    scenario=scenario,
                    retry_ceiling=ceiling,
                    payload=payload,
                )
                clear_cooldown(self._cooldown_slot(scenario))
                try:
                    data = response.json()
                except ValueError as e:
                    # 2xx HTML / non-JSON (gateway login page, etc.): not transient —
                    # retrying the same endpoint just spins. Mirror list_models.
                    raise LLMInvalidResponseError(
                        f"{self._display_name} 响应格式无效"
                    ) from e
                if isinstance(data, dict) and data.get("error"):
                    raw = json.dumps(data, ensure_ascii=False)
                    if self._name == "magpie":
                        raise magpie_inference_error(error=data["error"], body=raw)
                    detail = data["error"]
                    if isinstance(detail, dict):
                        detail = detail.get("message") or json.dumps(
                            detail, ensure_ascii=False
                        )
                    raise LLMError(
                        f"{self._display_name}: {str(detail)[:300]}",
                        upstream_status=502,
                        upstream_body_preview=body_preview(raw),
                    )
                return data
            except asyncio.CancelledError:
                raise
            except LLMUpstreamError as e:
                last_error = e
                if not e.retryable or not self._can_retry_attempt(attempt):
                    self._finalize_upstream_error(e, attempt)
                backoff = await self._sleep_before_retry(
                    attempt=attempt,
                    backoff=backoff,
                    stream=False,
                    reason=f"upstream_{e.details.get('upstream_status', 500)}",
                )
            except (LLMRateLimitError, LLMError) as e:
                last_error = e
                if self._is_pool_failover_signal(e) and (
                    await self._try_platform_pool_failover()
                ):
                    continue
                wait = self._rate_limit_retry_plan(
                    e,
                    attempt=attempt,
                    ceiling=ceiling,
                    scenario=scenario,
                    backoff=backoff,
                    stream=False,
                )
                await asyncio.sleep(wait)
                clear_cooldown(self._cooldown_slot(scenario))
                backoff *= _BACKOFF_MULTIPLIER
            except RuntimeError as e:
                translated = self._translate_closed_client(e)
                if isinstance(translated, LLMClientClosedError):
                    raise translated from e
                raise
            except httpx.TimeoutException as e:
                raise_if_task_cancelled(e)
                last_error = (
                    self._network_error_to_llm(e) if self._name == "magpie"
                    else LLMTimeoutError(f"连接 {self._display_name} 超时，请检查网络后重试")
                )
                is_connect = isinstance(e, httpx.ConnectTimeout)
                max_attempts = connect_max if is_connect else _MAX_RETRIES
                if not self._can_retry_attempt(attempt, max_attempts=max_attempts):
                    raise last_error from e
                next_backoff = await self._sleep_before_retry(
                    attempt=attempt,
                    backoff=connect_backoff if is_connect else backoff,
                    stream=False,
                    reason="connect_timeout" if is_connect else "timeout",
                    max_attempts=max_attempts,
                )
                if is_connect:
                    connect_backoff = next_backoff
                else:
                    backoff = next_backoff
            except httpx.HTTPError as e:
                raise_if_task_cancelled(e)
                last_error = self._network_error_to_llm(e)
                is_connect = self._is_connect_failure(e)
                max_attempts = connect_max if is_connect else _MAX_RETRIES
                if not last_error.retryable or not self._can_retry_attempt(
                    attempt, max_attempts=max_attempts
                ):
                    raise last_error from e
                next_backoff = await self._sleep_before_retry(
                    attempt=attempt,
                    backoff=connect_backoff if is_connect else backoff,
                    stream=False,
                    reason=type(e).__name__,
                    max_attempts=max_attempts,
                )
                if is_connect:
                    connect_backoff = next_backoff
                else:
                    backoff = next_backoff
        raise last_error or LLMError(f"{self._display_name} 多次重试后仍失败，请稍后重试")

    async def probe(self, *, model: str) -> None:
        dialect = resolve_wire_dialect(model, base_url=self._base_url)
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": False,
        }
        dialect.apply_token_limit(payload, 1)
        try:
            response = await self._client.post(
                "/chat/completions",
                json=payload,
                headers=self._request_headers() or None,
            )
        except httpx.HTTPError as e:
            raise_if_task_cancelled(e)
            raise self._probe_connect_error(e) from e
        code = response.status_code
        # 429 = authenticated but throttled — treat as reachable without body parse.
        if code == 429:
            return
        if code < 300:
            self._require_chat_completions_body(response.content)
            return
        if 400 <= code < 500:
            typed = self._opencode_typed_client_error(
                status=code, body=response.content
            )
            if typed is not None:
                raise typed
        if code in (401, 403):
            preview = body_preview(response.content)
            logger.warning(
                "llm.client_error",
                provider=self._name,
                status_code=code,
                body_preview=preview,
            )
            if is_balance_exhausted(response.content):
                raise self._insufficient_balance_error(status=code, body=response.content)
            if is_auth_rejection(code, response.content):
                raise LLMError(
                    f"{self._display_name} API Key 无效或无权限（鉴权失败），请检查后重试",
                    upstream_status=code,
                    upstream_body_preview=preview,
                )
            raise upstream_client_error(
                client_error_message(self._display_name, code, response.content),
                status=code,
                body=response.content,
            )
        if code == 402:
            raise self._insufficient_balance_error(status=code, body=response.content)
        if code == 404:
            # Must read body: model-id 404s (Not found the model / resource_not_found)
            # must not be mislabelled as a bad base_url.
            raise LLMError(client_error_message(self._display_name, code, response.content))
        if code >= 500:
            raise LLMError(f"上游模型服务暂时不可用（{code}），请稍后再试")
        raise LLMError(f"{self._display_name} 连通测试失败（HTTP {code}）")

    def _require_chat_completions_body(self, content: bytes | str | None) -> None:
        """Reject 2xx HTML / non-JSON / non-chat shells that used to soft-green probe."""
        if isinstance(content, bytes):
            text = content.decode("utf-8", errors="replace").strip()
        else:
            text = (content or "").strip()
        if not text:
            raise LLMError(
                f"{self._display_name} 连通测试返回空响应。"
                "请确认 Base URL 是 API 根（控制台域名会补 /v1）与 API Key。"
            )
        lowered = text[:2000].lower()
        if "<html" in lowered or "<!doctype" in lowered or '<div id="root"' in lowered:
            raise LLMError(
                f"{self._display_name} 连通测试返回了网页而非模型接口。"
                "请确认 Base URL 是 API 根（控制台域名会补 /v1）。"
            )
        try:
            data = json.loads(text)
        except json.JSONDecodeError as e:
            raise LLMError(
                f"{self._display_name} 连通测试响应不是合法 JSON。"
                "请确认 Base URL 是 API 根（控制台域名会补 /v1）。"
            ) from e
        if not isinstance(data, dict):
            raise LLMError(f"{self._display_name} 连通测试响应格式无效（非对象）")
        if data.get("error"):
            err = data["error"]
            err_text = err if isinstance(err, str) else json.dumps(err, ensure_ascii=False)
            raise LLMError(
                f"{self._display_name} 连通测试被上游拒绝：{err_text[:200]}"
            )
        choices = data.get("choices")
        if not isinstance(choices, list):
            raise LLMError(
                f"{self._display_name} 连通测试响应缺少 choices，不是 chat completions。"
                "请检查 Base URL 是否指向 OpenAI 兼容接口（通常含 /v1）。"
            )
    async def probe_tools(self, *, model: str) -> bool | None:
        """Probe whether the endpoint *accepts* tool calling (three-state).

        - ``True``: strong evidence — response included ``tool_calls``
        - ``False``: 4xx body clearly rejects tools / tools parameters
        - ``None``: unknown — 2xx without tool_calls, timeout, network, 429,
          auth errors, or any ambiguous failure (never pretend False)

        Strategy: try ``tool_choice="required"`` first; on HTTP 400 when the
        dialect allows (``retry_forced_tool_choice_on_400``, e.g. DeepSeek V4)
        fall back to omitting tool_choice.
        """
        outcome = await self._probe_tools_once(model=model, tool_choice="required")
        if outcome == _PROBE_TOOLS_RETRY:
            outcome = await self._probe_tools_once(model=model, tool_choice=None)
        if outcome == _PROBE_TOOLS_RETRY:
            return None
        return outcome

    async def _probe_tools_once(
        self, *, model: str, tool_choice: str | None
    ) -> bool | None | Literal["retry_without_required"]:
        dialect = resolve_wire_dialect(model, base_url=self._base_url)
        payload: dict = {
            "model": model,
            "messages": [{"role": "user", "content": "Call the dummy tool."}],
            "tools": [
                {
                    "type": "function",
                    "function": {
                        "name": "dummy_probe",
                        "description": "Connectivity probe",
                        "parameters": {"type": "object", "properties": {}},
                    },
                }
            ],
            "stream": False,
        }
        dialect.apply_token_limit(payload, _PROBE_TOOLS_MAX_TOKENS)
        if tool_choice is not None:
            payload["tool_choice"] = tool_choice
        try:
            response = await self._client.post(
                "/chat/completions",
                json=payload,
                headers=self._request_headers() or None,
            )
        except (httpx.TimeoutException, httpx.HTTPError):
            return None
        code = response.status_code
        if code == 429 or code >= 500:
            return None
        if 200 <= code < 300:
            try:
                data = response.json()
            except ValueError:
                return None
            choices = data.get("choices") or []
            if not choices:
                return None
            message = choices[0].get("message") or {}
            return True if message.get("tool_calls") else None
        # Dialect-gated: forced tool_choice 400 → retry without it.
        if (
            code == 400
            and tool_choice == "required"
            and dialect.retry_forced_tool_choice_on_400
        ):
            return _PROBE_TOOLS_RETRY
        try:
            body = response.text or ""
        except Exception:  # noqa: BLE001 — body read is best-effort for classification
            body = ""
        if _is_tools_unsupported_rejection(code, body):
            return False
        return None

    async def list_models(self) -> list[str]:
        """Discover the endpoint's real model ids via the OpenAI-standard ``GET /models``.

        Returns the ``data[].id`` list (order preserved, de-duped). Raises ``LLMError``
        on any transport / non-2xx / malformed-body failure so the caller (the model
        catalog) can degrade gracefully instead of surfacing a 500 — this is a
        best-effort discovery probe, never a turn-critical path.
        """
        try:
            response = await self._client.get(
                "/models", headers=self._auth_headers() or None
            )
        except httpx.HTTPError as e:
            raise_if_task_cancelled(e)
            raise self._probe_connect_error(e) from e
        code = response.status_code
        if 400 <= code < 500:
            typed = self._opencode_typed_client_error(
                status=code, body=response.content
            )
            if typed is not None:
                raise typed
        if code in (401, 403):
            if self._is_inference_hop:
                raise InferenceTokenExpiredError(
                    upstream_status=code,
                    upstream_body_preview=body_preview(response.content),
                )
            if is_balance_exhausted(response.content):
                raise self._insufficient_balance_error(status=code, body=response.content)
            raise LLMAuthError(
                provider_name=self._name,
                display_name=self._display_name,
                upstream_status=code,
                upstream_body_preview=body_preview(response.content),
            )
        if code == 402:
            raise self._insufficient_balance_error(status=code, body=response.content)
        if code >= 400:
            raise LLMError(f"{self._display_name} 列出模型失败（HTTP {code}）")
        try:
            data = response.json()
        except ValueError as e:
            raise LLMInvalidResponseError(
                f"{self._display_name} 模型列表响应格式无效"
            ) from e
        items = data.get("data") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise LLMError(f"{self._display_name} 模型列表响应缺少 data 字段")
        ids: list[str] = []
        seen: set[str] = set()
        for item in items:
            if not isinstance(item, dict):
                continue
            model_id = str(item.get("id") or "").strip()
            if model_id and model_id not in seen:
                seen.add(model_id)
                ids.append(model_id)
        return ids

    def _ensure_client_open(self) -> None:
        """Fail fast when *this instance* was closed. The pooled transport stays up."""
        HttpTransport.ensure_client_open(self._closed)

    @staticmethod
    def _translate_closed_client(exc: BaseException) -> BaseException:
        return HttpTransport.translate_closed_client(exc)

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        await HttpTransport.close_client(self._client, self._base_url)
