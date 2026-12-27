"""Retry budget, backoff and rate-limit decisions for OpenAI-compatible calls."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any, Literal

from agentcore.core.errors import (
    RETRY_AFTER_UNKNOWN,
    LLMError,
    LLMRateLimitError,
    mark_llm_leaf_exhausted,
)
from agentcore.core.task_cancel import raise_if_task_cancelled
from agentcore.llm.provider.cooldown import (
    _MAX_RETRY_AFTER,
    _cooldown_fields,
    _error_cooldown,
    _interactive_rate_limit_fail_fast,
    _no_retry_reason,
    _parse_retry_after,
    _rate_limit_should_retry,
    _retry_wait,
)
from agentcore.llm.provider.cooldown_gate import arm_cooldown
from agentcore.llm.provider.protocol import (
    BACKOFF_MULTIPLIER,
    CONNECT_INITIAL_BACKOFF,
    CONNECT_MAX_RETRIES,
    INITIAL_BACKOFF,
    MAX_RETRIES,
    RATE_LIMIT_MAX_RETRIES,
    TURN_CONNECT_MAX_RETRIES,
)
from agentcore.llm.retry_after import RetryAfter

# Local aliases keep call sites readable; values live on the public protocol layer.
_MAX_RETRIES = MAX_RETRIES
_INITIAL_BACKOFF = INITIAL_BACKOFF
_BACKOFF_MULTIPLIER = BACKOFF_MULTIPLIER
_CONNECT_MAX_RETRIES = CONNECT_MAX_RETRIES
_CONNECT_INITIAL_BACKOFF = CONNECT_INITIAL_BACKOFF
_RATE_LIMIT_MAX_RETRIES = RATE_LIMIT_MAX_RETRIES
# Loop ceiling must cover the longest retry policy (429 chains need more slots
# than generic 5xx); per-error ``_can_retry_attempt`` still enforces the tighter
# cap for non-rate-limit failures.
_IO_ATTEMPT_CEILING = max(
    _MAX_RETRIES, _RATE_LIMIT_MAX_RETRIES, _CONNECT_MAX_RETRIES, TURN_CONNECT_MAX_RETRIES
)


@dataclass(frozen=True)
class RetryDecision:
    """Pure outcome of one retry-budget evaluation."""

    action: Literal["retry", "fail"]
    wait: float = 0.0
    reason: str | None = None
    retry_after: float | None = None
    cooldown_source: str | None = None
    max_attempts: int = _MAX_RETRIES


class RetryPolicy:
    """Unified attempt budget / backoff / cooldown decisions for unary and stream."""

    def can_retry_attempt(
        self,
        attempt: int,
        *,
        max_attempts: int | None = None,
        gateway_owned: bool = False,
    ) -> bool:
        if gateway_owned:
            return False
        limit = _MAX_RETRIES if max_attempts is None else max_attempts
        return attempt < limit - 1

    def plan(
        self,
        error: LLMError,
        *,
        attempt: int,
        ceiling: float,
        scenario: str,
        backoff: float,
        gateway_owned: bool = False,
    ) -> RetryDecision:
        """Decide retry vs fail for a rate-limit / generic LLM error."""
        retry_after, cooldown_source = _error_cooldown(error)
        max_attempts = (
            _RATE_LIMIT_MAX_RETRIES
            if isinstance(error, LLMRateLimitError)
            else _MAX_RETRIES
        )
        if not error.retryable or not self.can_retry_attempt(
            attempt, max_attempts=max_attempts, gateway_owned=gateway_owned
        ):
            return RetryDecision(
                action="fail",
                retry_after=retry_after,
                cooldown_source=cooldown_source,
                max_attempts=max_attempts,
            )
        if isinstance(error, LLMRateLimitError) and not _rate_limit_should_retry(
            retry_after,
            ceiling=ceiling,
            scenario=scenario,
            cooldown_source=cooldown_source,
            attempt=attempt,
        ):
            return RetryDecision(
                action="fail",
                reason=_no_retry_reason(
                    cooldown_source,
                    retry_after=retry_after,
                    ceiling=ceiling,
                    scenario=scenario,
                    attempt=attempt,
                ),
                retry_after=retry_after,
                cooldown_source=cooldown_source,
                max_attempts=max_attempts,
            )
        wait = _retry_wait(retry_after, backoff, ceiling=ceiling)
        return RetryDecision(
            action="retry",
            wait=wait,
            retry_after=retry_after,
            cooldown_source=cooldown_source,
            max_attempts=max_attempts,
        )


_RETRY_POLICY = RetryPolicy()


def rate_limit_retry_plan(
    provider: Any,
    error: LLMError,
    *,
    attempt: int,
    ceiling: float,
    scenario: str,
    backoff: float,
    stream: bool,
    log: Any,
) -> float:
    """Arm the shared gate. Return seconds to sleep, or raise (leaf exhausted)."""
    retry_after, cooldown_source = _error_cooldown(error)
    if retry_after is not None and retry_after > 0:
        arm_cooldown(
            provider._cooldown_slot(scenario),
            retry_after,
            cooldown_source or RETRY_AFTER_UNKNOWN,
        )
    decision = _RETRY_POLICY.plan(
        error,
        attempt=attempt,
        ceiling=ceiling,
        scenario=scenario,
        backoff=backoff,
        gateway_owned=provider._gateway_owned,
    )
    if decision.action == "fail":
        if isinstance(error, LLMRateLimitError):
            if decision.reason is not None:
                log.info(
                    "llm.rate_limit_no_retry",
                    provider=provider._name,
                    scenario=scenario,
                    attempt=attempt + 1,
                    **_cooldown_fields(decision.retry_after, decision.cooldown_source),
                    ceiling_sec=ceiling,
                    stream=stream,
                    reason=decision.reason,
                )
            mark_llm_leaf_exhausted(error)
        raise error
    log.info(
        "llm.call_retried",
        provider=provider._name,
        attempt=attempt + 1,
        max_attempts=decision.max_attempts,
        wait_sec=decision.wait,
        **_cooldown_fields(decision.retry_after, decision.cooldown_source),
        stream=stream,
        reason=type(error).__name__,
    )
    return decision.wait


async def sleep_before_retry(
    *,
    attempt: int,
    backoff: float,
    stream: bool,
    reason: str,
    partial_sse_lines: int = 0,
    max_attempts: int | None = None,
    provider_name: str,
    log: Any,
) -> float:
    raise_if_task_cancelled()
    wait = backoff
    log.info(
        "llm.call_retried",
        provider=provider_name,
        attempt=attempt + 1,
        max_attempts=max_attempts if max_attempts is not None else _MAX_RETRIES,
        wait_sec=wait,
        stream=stream,
        reason=reason,
        partial_sse_lines=partial_sse_lines or None,
    )
    await asyncio.sleep(wait)
    return backoff * _BACKOFF_MULTIPLIER


# Re-exported for callers that type against the cooldown object.
__all__ = [
    "RetryAfter",
    "RetryDecision",
    "RetryPolicy",
    "_BACKOFF_MULTIPLIER",
    "_CONNECT_INITIAL_BACKOFF",
    "_CONNECT_MAX_RETRIES",
    "_INITIAL_BACKOFF",
    "_IO_ATTEMPT_CEILING",
    "_MAX_RETRIES",
    "_MAX_RETRY_AFTER",
    "_RATE_LIMIT_MAX_RETRIES",
    "_cooldown_fields",
    "_error_cooldown",
    "_interactive_rate_limit_fail_fast",
    "_no_retry_reason",
    "_parse_retry_after",
    "_rate_limit_should_retry",
    "_retry_wait",
    "rate_limit_retry_plan",
    "sleep_before_retry",
]
