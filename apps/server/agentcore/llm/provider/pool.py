"""Platform-pool failover and shared cooldown gates for OpenAI-compatible calls."""

from __future__ import annotations

from typing import Any

from agentcore.core.errors import (
    RETRY_AFTER_UNKNOWN,
    LLMAuthError,
    LLMError,
    LLMInsufficientBalanceError,
    LLMQuotaExceededError,
    LLMRateLimitError,
    mark_llm_leaf_exhausted,
    upstream_rate_limit_error,
)
from agentcore.llm.errors import opencode_go_limit_name, opencode_structured_error_type
from agentcore.llm.http_pool import acquire_llm_http_client, origin_key
from agentcore.llm.provider.cooldown import _cooldown_fields
from agentcore.llm.provider.cooldown_gate import (
    cooldown_key,
    cooldown_remaining,
    peek_cooldown,
)
from agentcore.llm.provider.protocol import TURN_SCALE_SCENARIOS
from agentcore.llm.retry_after import RetryAfter


def uses_platform_pool(provider: Any) -> bool:
    return provider._name == "platform" and not provider._is_inference_hop


def is_pool_failover_signal(provider: Any, error: LLMError) -> bool:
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
        return uses_platform_pool(provider)
    preview = error.details.get("upstream_body_preview")
    if not isinstance(preview, str):
        return False
    kind = opencode_structured_error_type(preview)
    if kind == "regionerror":
        return True
    return kind in {"monthlylimiterror", "userlimiterror"} and uses_platform_pool(provider)


def platform_account_remaining(provider: Any) -> float:
    if not uses_platform_pool(provider):
        return 0.0
    from agentcore.llm.platform_pool_scheduler import platform_account_remaining as remaining

    return remaining(provider._api_key, provider._base_url)


def record_platform_pool_rate_limit(
    provider: Any, *, retry_after: RetryAfter, body: bytes | str | None
) -> None:
    if not uses_platform_pool(provider):
        return
    from agentcore.llm.platform_pool_scheduler import record_platform_rate_limit

    record_platform_rate_limit(
        api_key=provider._api_key,
        base_url=provider._base_url,
        retry_after_seconds=retry_after.declared,
        retry_after_source=retry_after.source,
        limit_name=opencode_go_limit_name(body),
    )


def record_platform_pool_block(provider: Any, *, reason: str = "upstream_401") -> None:
    if not uses_platform_pool(provider):
        return
    from agentcore.llm.platform_pool_scheduler import record_platform_auth_block

    record_platform_auth_block(
        api_key=provider._api_key, base_url=provider._base_url, reason=reason
    )


def record_platform_pool_exhausted(
    provider: Any, *, reason: str, retry_after: RetryAfter | None = None
) -> None:
    if not uses_platform_pool(provider):
        return
    from agentcore.llm.platform_pool_scheduler import record_platform_account_exhausted

    declared = (
        retry_after.declared
        if retry_after is not None and retry_after.declared is not None
        else None
    )
    record_platform_account_exhausted(
        api_key=provider._api_key,
        base_url=provider._base_url,
        reason=reason,
        retry_after_seconds=declared,
    )


async def try_platform_pool_failover(provider: Any, *, log: Any) -> bool:
    """Rebind to the next fill-first member. True = retry now, do not sleep."""
    if not uses_platform_pool(provider):
        return False
    from agentcore.llm.credentials import (
        bind_platform_credential_id,
        require_http_header_safe_api_key,
    )
    from agentcore.llm.platform_pool_scheduler import failover_member, member_for_credentials

    current = member_for_credentials(provider._api_key, provider._base_url)
    nxt = failover_member(api_key=provider._api_key, base_url=provider._base_url)
    if nxt is None:
        return False
    new_key = require_http_header_safe_api_key(nxt.api_key)
    new_url = nxt.base_url.rstrip("/")
    from_id = current.id if current is not None else ""
    old_origin = origin_key(provider._base_url)
    provider._api_key = new_key
    provider._base_url = new_url
    if origin_key(new_url) != old_origin:
        provider._client = acquire_llm_http_client(new_url)
    provider._cooldown_key = cooldown_key(provider._name, provider._api_key, provider._base_url)
    bind_platform_credential_id(nxt.id)
    log.info(
        "platform_pool.failover",
        from_credential_id=from_id,
        to_credential_id=nxt.id,
    )
    return True


async def await_shared_cooldown(
    provider: Any,
    *,
    scenario: str,
    ceiling: float,
    attempt: int,
    stream: bool,
    log: Any,
) -> None:
    """If a sibling on this lane armed a slot, raise immediately — do not sleep or probe.

    Turn-scale chat/agent also consult the platform-pool member remaining.
    Background one-shots (title / compaction / …) do not: a title day-reset
    must not skip compaction's own probe via the pool cooling stamp.
    """
    slot_key = provider._cooldown_slot(scenario)
    remaining = cooldown_remaining(slot_key)
    if remaining <= 0 and scenario in TURN_SCALE_SCENARIOS:
        remaining = provider._platform_account_remaining()
    if remaining <= 0:
        return
    if await try_platform_pool_failover(provider, log=log):
        return
    slot = peek_cooldown(slot_key)
    source = slot.source if slot is not None else RETRY_AFTER_UNKNOWN
    seconds = slot.seconds if slot is not None else remaining
    log.info(
        "llm.rate_limit_no_retry",
        provider=provider._name,
        scenario=scenario,
        attempt=attempt + 1,
        **_cooldown_fields(seconds, source),
        ceiling_sec=ceiling,
        stream=stream,
        reason="shared_cooldown",
    )
    err = upstream_rate_limit_error(
        seconds,
        credential_source=provider._credential_source,
        retry_ceiling=ceiling,
        retry_after_source=source,
    )
    mark_llm_leaf_exhausted(err)
    raise err
