"""Stream-attempt failure handling for the OpenAI-compatible provider."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import httpx

from agentcore.core.errors import LLMError, LLMUpstreamError
from agentcore.core.task_cancel import raise_if_task_cancelled
from agentcore.llm.provider import pool
from agentcore.llm.provider.cooldown_gate import clear_cooldown
from agentcore.llm.provider.network import (
    is_connect_failure,
    network_error_to_llm,
    timeout_error,
)
from agentcore.llm.provider.protocol import LLMChunk, LLMRequest, connect_retry_policy
from agentcore.llm.provider.retry import (
    _BACKOFF_MULTIPLIER,
    _INITIAL_BACKOFF,
    _MAX_RETRIES,
    rate_limit_retry_plan,
    sleep_before_retry,
)
from agentcore.llm.provider.stream import StreamAttempt


class StreamRetryState:
    """Mutable retry state and failure handlers for one streaming call."""

    def __init__(self, provider: Any, request: LLMRequest, *, log: Any) -> None:
        self.provider = provider
        self.request = request
        self.log = log
        self.last_error: Exception | None = None
        self.backoff = _INITIAL_BACKOFF
        self.connect_max, self.connect_backoff = connect_retry_policy(request.scenario)
        self.yielded_ephemeral = False
        self.stop = False

    def _partial_disconnect(
        self, attempt_state: StreamAttempt, reason: str
    ) -> LLMChunk:
        self.log.warning(
            "llm.stream_partial_disconnect",
            provider=self.provider._name,
            partial_sse_lines=attempt_state.lines_seen,
            reason=reason,
            committed=True,
        )
        return LLMChunk(aborted=True)

    async def handle_upstream(
        self, e: LLMUpstreamError, attempt_state: StreamAttempt, attempt: int
    ) -> AsyncIterator[LLMChunk]:
        self.last_error = e
        if attempt_state.committed:
            yield self._partial_disconnect(
                attempt_state, f"upstream_{e.details.get('upstream_status', 500)}"
            )
            self.stop = True
            return
        if not e.retryable or not self.provider._can_retry_attempt(attempt):
            self.provider._finalize_upstream_error(e, attempt)
        if self.yielded_ephemeral:
            yield LLMChunk(stream_reset=True)
            self.yielded_ephemeral = False
        self.backoff = await sleep_before_retry(
            attempt=attempt,
            backoff=self.backoff,
            stream=True,
            reason=f"upstream_{e.details.get('upstream_status', 500)}",
            partial_sse_lines=attempt_state.lines_seen,
            provider_name=self.provider._name,
            log=self.log,
        )

    async def handle_llm(
        self, e: LLMError, attempt_state: StreamAttempt, attempt: int, ceiling: float
    ) -> AsyncIterator[LLMChunk]:
        self.last_error = e
        if attempt_state.committed:
            yield self._partial_disconnect(attempt_state, type(e).__name__)
            self.stop = True
            return
        if pool.is_pool_failover_signal(self.provider, e) and (
            await pool.try_platform_pool_failover(self.provider, log=self.log)
        ):
            if self.yielded_ephemeral:
                yield LLMChunk(stream_reset=True)
                self.yielded_ephemeral = False
            return
        wait = rate_limit_retry_plan(
            self.provider,
            e,
            attempt=attempt,
            ceiling=ceiling,
            scenario=self.request.scenario,
            backoff=self.backoff,
            stream=True,
            log=self.log,
        )
        if self.yielded_ephemeral:
            yield LLMChunk(stream_reset=True)
            self.yielded_ephemeral = False
        await asyncio.sleep(wait)
        clear_cooldown(self.provider._cooldown_slot(self.request.scenario))
        self.backoff *= _BACKOFF_MULTIPLIER

    async def handle_timeout(
        self, e: httpx.TimeoutException, attempt_state: StreamAttempt, attempt: int
    ) -> AsyncIterator[LLMChunk]:
        raise_if_task_cancelled(e)
        last_error = timeout_error(self.provider._name, self.provider._display_name, e)
        self.last_error = last_error
        if attempt_state.committed:
            yield self._partial_disconnect(attempt_state, "timeout")
            self.stop = True
            return
        is_connect = isinstance(e, httpx.ConnectTimeout)
        max_attempts = self.connect_max if is_connect else _MAX_RETRIES
        if not self.provider._can_retry_attempt(attempt, max_attempts=max_attempts):
            raise last_error from e
        if self.yielded_ephemeral:
            yield LLMChunk(stream_reset=True)
            self.yielded_ephemeral = False
        next_backoff = await sleep_before_retry(
            attempt=attempt,
            backoff=self.connect_backoff if is_connect else self.backoff,
            stream=True,
            reason="connect_timeout" if is_connect else "timeout",
            partial_sse_lines=attempt_state.lines_seen,
            max_attempts=max_attempts,
            provider_name=self.provider._name,
            log=self.log,
        )
        if is_connect:
            self.connect_backoff = next_backoff
        else:
            self.backoff = next_backoff

    async def handle_http(
        self, e: httpx.HTTPError, attempt_state: StreamAttempt, attempt: int
    ) -> AsyncIterator[LLMChunk]:
        raise_if_task_cancelled(e)
        last_error = network_error_to_llm(self.provider._name, e)
        self.last_error = last_error
        if attempt_state.committed:
            yield self._partial_disconnect(attempt_state, type(e).__name__)
            self.stop = True
            return
        is_connect = is_connect_failure(e)
        max_attempts = self.connect_max if is_connect else _MAX_RETRIES
        if not last_error.retryable or not self.provider._can_retry_attempt(
            attempt, max_attempts=max_attempts
        ):
            raise last_error from e
        if self.yielded_ephemeral:
            yield LLMChunk(stream_reset=True)
            self.yielded_ephemeral = False
        next_backoff = await sleep_before_retry(
            attempt=attempt,
            backoff=self.connect_backoff if is_connect else self.backoff,
            stream=True,
            reason=type(e).__name__,
            partial_sse_lines=attempt_state.lines_seen,
            max_attempts=max_attempts,
            provider_name=self.provider._name,
            log=self.log,
        )
        if is_connect:
            self.connect_backoff = next_backoff
        else:
            self.backoff = next_backoff
