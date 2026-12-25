"""Public 429 cooldown parsing and value object.

``RetryAfter`` lives in :mod:`agentcore.core.errors` (the error layer owns the
provenance constants); this module exposes it under the LLM namespace together
with the HTTP ``Retry-After`` header parser.
"""

from __future__ import annotations

from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

from agentcore.core.errors import (
    RETRY_AFTER_FROM_BACKOFF,
    RETRY_AFTER_FROM_HEADER,
    RetryAfter,
)

__all__ = ["RetryAfter", "parse_retry_after"]


def parse_retry_after(raw: str | None, backoff: float) -> RetryAfter:
    """Parse an HTTP ``Retry-After`` header (RFC 7231): either delta-seconds or an
    HTTP-date. Any absent/malformed value falls back to ``backoff`` so a 429 never
    escapes the retry/error mapping as a generic 502 (audit 01 F9).

    That fallback is *our* exponential backoff, so it comes back tagged: ``seconds``
    paces the retry, ``declared`` stays ``None``. Logs that flatten the two lose the
    difference between「上游要我们等 32 秒」and「上游没说，我们自己退到了 32 秒」—
    which is how 138 header-less production give-ups got read as a near-miss on the
    ceiling. ``declared`` may be hour-scale: callers pass ``seconds`` through
    :func:`_retry_wait` before sleeping, so ``wait_sec`` in logs is the clamped sleep.
    """
    if raw is None:
        return RetryAfter(backoff, None, RETRY_AFTER_FROM_BACKOFF)
    raw = raw.strip()
    if not raw:
        return RetryAfter(backoff, None, RETRY_AFTER_FROM_BACKOFF)
    try:
        declared = float(raw)
    except ValueError:
        pass
    else:
        return RetryAfter(declared, declared, RETRY_AFTER_FROM_HEADER)
    try:
        when = parsedate_to_datetime(raw)
    except (TypeError, ValueError):
        return RetryAfter(backoff, None, RETRY_AFTER_FROM_BACKOFF)
    if when is None:
        return RetryAfter(backoff, None, RETRY_AFTER_FROM_BACKOFF)
    now = datetime.now(when.tzinfo or UTC)
    delta = (when - now).total_seconds()
    if delta > 0:
        return RetryAfter(delta, delta, RETRY_AFTER_FROM_HEADER)
    return RetryAfter(backoff, None, RETRY_AFTER_FROM_BACKOFF)
