"""Retry budget, backoff, cooldown and rate-limit decisions for OpenAI-compatible calls."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from agentcore.core.errors import (
    MAX_RETRY_AFTER,
    RETRY_AFTER_FROM_BACKOFF,
    RETRY_AFTER_FROM_HEADER,
    LLMError,
    LLMQuotaExceededError,
    LLMRateLimitError,
)
from agentcore.llm.provider.cooldown_gate import silent_cooldown_seconds
from agentcore.llm.provider.protocol import (
    BACKOFF_MULTIPLIER,
    CONNECT_INITIAL_BACKOFF,
    CONNECT_MAX_RETRIES,
    INITIAL_BACKOFF,
    MAX_RETRIES,
    RATE_LIMIT_MAX_RETRIES,
    TURN_CONNECT_MAX_RETRIES,
    TURN_SCALE_SCENARIOS,
)
from agentcore.llm.retry_after import RetryAfter, parse_retry_after

# Local aliases keep call sites readable; values live on the public protocol layer.
_MAX_RETRIES = MAX_RETRIES
_INITIAL_BACKOFF = INITIAL_BACKOFF
_BACKOFF_MULTIPLIER = BACKOFF_MULTIPLIER
_CONNECT_MAX_RETRIES = CONNECT_MAX_RETRIES
_CONNECT_INITIAL_BACKOFF = CONNECT_INITIAL_BACKOFF
_RATE_LIMIT_MAX_RETRIES = RATE_LIMIT_MAX_RETRIES
# Not a protocol knob: the same ceiling decides the 429 copy (core.errors).
_MAX_RETRY_AFTER = MAX_RETRY_AFTER
# Loop ceiling must cover the longest retry policy (429 chains need more slots
# than generic 5xx); per-error ``_can_retry_attempt`` still enforces the tighter
# cap for non-rate-limit failures.
_IO_ATTEMPT_CEILING = max(
    _MAX_RETRIES, _RATE_LIMIT_MAX_RETRIES, _CONNECT_MAX_RETRIES, TURN_CONNECT_MAX_RETRIES
)

# Kept as a module-level alias: anthropic/responses and tests import the parser
# from here; the public implementation lives in ``agentcore.llm.retry_after``.
_parse_retry_after = parse_retry_after


def _retry_wait(
    retry_after: float | None, backoff: float, *, ceiling: float | None = None
) -> float:
    """Map a cooldown (or None) to the seconds we will actually sleep.

    Callers must refuse retry via :func:`_rate_limit_should_retry` under the same
    ``ceiling``; this helper only clamps sleep for accepted retries (legacy absurd
    branch still falls back to ``backoff`` if invoked). ``ceiling`` defaults to the
    interactive one. It hands back no second「for the logs」value on purpose:
    whether a number is upstream's rides on :attr:`RetryAfter.declared` /
    :attr:`LLMRateLimitError.retry_after_source`, never on having survived a clamp.
    """
    limit = _MAX_RETRY_AFTER if ceiling is None else ceiling
    if retry_after is None:
        return backoff
    if retry_after > limit:
        return backoff
    return retry_after if retry_after > 0 else backoff


def _interactive_rate_limit_fail_fast(
    *,
    scenario: str | None,
    cooldown_source: str | None,
    retry_after: float | None,
    attempt: int | None,
) -> bool:
    """Turn-scale 429s sit only an attested short ``Retry-After``.

    A header-less 429 (local backoff / unknown) returns immediately — guessing
    a wait and occupying the turn is how one 429 became two ``run_failed``
    frames plus a CEO slam. Attested ``Retry-After`` is waited as stated when
    it fits :func:`silent_cooldown_seconds` (default 10s); longer ones bubble
    up. ``cooldown_source is None`` keeps the old ceiling-only gate for
    callers that have not stamped provenance.
    """
    if cooldown_source is None or scenario not in TURN_SCALE_SCENARIOS:
        return False
    _ = attempt
    if cooldown_source != RETRY_AFTER_FROM_HEADER:
        return True
    if retry_after is None:
        return True
    return retry_after > silent_cooldown_seconds()


def _rate_limit_should_retry(
    retry_after: float | None,
    *,
    ceiling: float | None = None,
    scenario: str | None = None,
    cooldown_source: str | None = None,
    attempt: int | None = None,
) -> bool:
    """Whether a 429 is worth sitting out on the budget this call has left.

    Upstream sometimes returns ``Retry-After: 3600``. Blind exponential backoff
    still burns ~1min of empty retries and looks like a hung worker. ``ceiling``
    comes from :func:`~agentcore.llm.provider.call_budget.retry_after_ceiling` —
    the caller's remaining wall clock, or the interactive ``MAX_RETRY_AFTER`` when
    there is no deadline — and anything past it fails immediately so the UI can
    surface rate-limit instead of spinning.

    Turn-scale scenarios (chat / agent) sit only an attested short
    ``Retry-After``; a header-less / unknown cooldown fails immediately.
    Omitting ``cooldown_source`` keeps the ceiling-only behaviour so
    ``_rate_limit_should_retry(5.0)`` stays True. Title / compaction keep the
    2→4→8→16 chain.
    """
    if _interactive_rate_limit_fail_fast(
        scenario=scenario,
        cooldown_source=cooldown_source,
        retry_after=retry_after,
        attempt=attempt,
    ):
        return False
    limit = _MAX_RETRY_AFTER if ceiling is None else ceiling
    return not (retry_after is not None and retry_after > limit)


def _cooldown_fields(seconds: float | None, source: str | None) -> dict[str, object]:
    """The 429 provenance triple every rate-limit log line carries.

    ``retry_after_sec`` keeps the plain meaning its name promises — the cooldown
    *upstream stated* — and is ``None`` when upstream stated none, so a reader (or a
    saved query) filtering on it can no longer pick up numbers we generated.
    ``cooldown_sec`` is what the decision was actually made on, whoever's number it is.
    """
    return {
        "retry_after_sec": seconds if source == RETRY_AFTER_FROM_HEADER else None,
        "cooldown_sec": seconds,
        "cooldown_source": source,
    }


def _error_cooldown(error: Exception) -> tuple[float | None, str | None]:
    """``(cooldown seconds, provenance)`` of a caught error — ``(None, None)`` when it
    carries no cooldown at all (plain 5xx / transport retries)."""
    if isinstance(error, (LLMRateLimitError, LLMQuotaExceededError)):
        cooldown = error.cooldown
        if cooldown is not None:
            return cooldown.seconds, cooldown.source
        return error.retry_after, error.retry_after_source
    return None, None


def _no_retry_reason(
    source: str | None,
    *,
    retry_after: float | None = None,
    ceiling: float | None = None,
    scenario: str | None = None,
    attempt: int | None = None,
) -> str:
    """Why we stopped: upstream's cooldown outran the budget, our own next backoff
    did, or an interactive turn refused to sit (header-less / unknown, or an
    attested wait past the silent threshold). Day-scale headers still log as
    ``retry_after_too_large``; ``interactive_fail_fast`` is the chat/agent
    give-up that does not occupy the turn."""
    limit = _MAX_RETRY_AFTER if ceiling is None else ceiling
    ceiling_blocks = retry_after is not None and retry_after > limit
    if not ceiling_blocks and _interactive_rate_limit_fail_fast(
        scenario=scenario,
        cooldown_source=source,
        retry_after=retry_after,
        attempt=attempt,
    ):
        return "interactive_fail_fast"
    return (
        "backoff_exceeds_budget"
        if source == RETRY_AFTER_FROM_BACKOFF
        else "retry_after_too_large"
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
]
