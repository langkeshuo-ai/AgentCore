"""429 日志里那个秒数是谁给的：上游声明的冷却，还是我们自己退避出来的等待。

生产 1983 条 ``llm.rate_limit_no_retry`` 里有 138 条记着 ``attempt=5, retry_after=32.0``。
32.0 是整个样本里唯一 ≤60 秒的值、零离散度——因为它根本不是上游给的数，而是我们自己
2→4→8→16→32 退避链的末项：那批 429 压根没带 ``Retry-After`` 头，``_parse_retry_after``
按兜底返回了当次 backoff（兜底本身有理由：不让 429 逃出重试/错误映射变成裸 502），日志却
以 ``retry_after_sec`` 的名义把它记了下来。

字段名让人把它读成「上游说的」，于是有了「上游只要 32 秒，比阈值多 2 秒，稍微放宽就能救
回来」这个判断；真相是「上游什么也没说，我们自己退避重试了 4 次才放弃」——两者要采取的
行动完全不同。这里钉死的是观测面的诚实性：同一批用例同时断言退避链与放弃时机分毫未动。
"""

from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest

from agentcore.core.errors import (
    MAX_RETRY_AFTER,
    RETRY_AFTER_FROM_BACKOFF,
    RETRY_AFTER_FROM_HEADER,
    RETRY_AFTER_UNKNOWN,
    LLMError,
    LLMQuotaExceededError,
    LLMRateLimitError,
    upstream_rate_limit_error,
)
from agentcore.llm.profiles import DEEPSEEK_V4_FLASH
from agentcore.llm.provider import openai_compatible
from agentcore.llm.provider.cooldown_gate import reset_cooldown_gate
from agentcore.llm.provider.openai_compatible import (
    OpenAICompatibleProvider,
    _error_cooldown,
    _parse_retry_after,
)
from agentcore.llm.provider.protocol import LLMMessage, LLMRequest
from agentcore.llm.retry_after import RetryAfter, parse_retry_after
from tests.conftest import LogSpy

# 生产那 138 条里的数字：2→4→8→16→32 的末项，交互上限（30s）之外的第一格。
_LAST_BACKOFF = 32.0
_OUR_BACKOFF_CHAIN = [2.0, 4.0, 8.0, 16.0]
# 另外那 92%：平台号日配额打光，上游真的声明了小时级冷却。
_DAY_RESET = 46440.0
_NOW = datetime(2026, 8, 13, 8, 48, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _reset_cooldown_gate():
    reset_cooldown_gate()
    yield
    reset_cooldown_gate()


def _req(scenario: str = "title") -> LLMRequest:
    return LLMRequest(
        messages=[LLMMessage(role="user", content="hi")],
        model=DEEPSEEK_V4_FLASH,
        scenario=scenario,
    )


async def _mock_provider(handler) -> OpenAICompatibleProvider:
    base_url = "http://example.invalid/v1"
    provider = OpenAICompatibleProvider(name="test", api_key="k", base_url=base_url)
    await provider._client.aclose()
    provider._client = httpx.AsyncClient(
        base_url=base_url, transport=httpx.MockTransport(handler)
    )
    return provider


def _throttled(headers: dict[str, str] | None, calls: dict[str, int], *, then_ok: bool = False):
    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if then_ok and calls["n"] > 1:
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1},
                },
            )
        return httpx.Response(429, headers=headers or {}, content=b'{"error":"rate_limited"}')

    return handler


@pytest.fixture
def sleeps(monkeypatch) -> list[float]:
    recorded: list[float] = []

    async def fake_sleep(sec: float) -> None:
        recorded.append(sec)

    monkeypatch.setattr("agentcore.llm.provider.openai_compatible.asyncio.sleep", fake_sleep)
    return recorded


@pytest.fixture
def spy(monkeypatch) -> LogSpy:
    recorder = LogSpy()
    monkeypatch.setattr(openai_compatible, "logger", recorder)
    return recorder


# ---- 解析层：兜底照旧，但兜底出来的数带着「这是我们的」标签 ------------------------


@pytest.mark.parametrize("raw", [None, "", "   ", "not-a-date"])
def test_an_unusable_header_falls_back_to_our_backoff_and_says_so(raw):
    parsed = _parse_retry_after(raw, 8.0)
    # 兜底不动（audit 01 F9：429 不能逃出重试/错误映射变成裸 502）。
    assert parsed.seconds == 8.0
    # 但没有任何东西可以把它当成上游的表态。
    assert parsed.declared is None
    assert parsed.source == RETRY_AFTER_FROM_BACKOFF


def test_a_real_header_is_the_only_thing_we_may_call_upstreams():
    parsed = _parse_retry_after("120", 2.0)
    assert (parsed.seconds, parsed.declared) == (120.0, 120.0)
    assert parsed.source == RETRY_AFTER_FROM_HEADER
    assert parsed.is_attested is True
    assert _parse_retry_after(" 5 ", 2.0).source == RETRY_AFTER_FROM_HEADER


def test_an_expired_http_date_is_our_number_too():
    from datetime import UTC, datetime, timedelta
    from email.utils import format_datetime

    past = format_datetime(datetime.now(UTC) - timedelta(seconds=60))
    parsed = _parse_retry_after(past, 2.0)
    # 头存在，但它给出的冷却早已过期：我们实际用的仍是自己的 backoff。
    assert (parsed.seconds, parsed.declared) == (2.0, None)


# ---- 放弃那条日志：生产那 138 条的形状 -------------------------------------------


async def test_a_headerless_429_never_logs_our_backoff_as_upstreams_word(spy, sleeps):
    """逐字复现被误读的那一行，只是这次它说得出这 32 秒是谁的。"""
    calls = {"n": 0}
    provider = await _mock_provider(_throttled(None, calls))
    try:
        with pytest.raises(LLMRateLimitError):
            await provider.complete(_req())
    finally:
        await provider.close()

    row = spy.get("llm.rate_limit_no_retry")
    assert row["attempt"] == 5
    assert row["cooldown_sec"] == _LAST_BACKOFF
    # 核心断言：上游一个字没说，就不许有字段以「上游声明」的名义呈现这个数。
    assert row["retry_after_sec"] is None
    assert row["cooldown_source"] == RETRY_AFTER_FROM_BACKOFF
    assert row["reason"] == "backoff_exceeds_budget"
    assert row["ceiling_sec"] == MAX_RETRY_AFTER
    # 重试行为一寸未动：仍是 2→4→8→16 睡满四次后在第五次放弃。
    assert sleeps == _OUR_BACKOFF_CHAIN
    assert calls["n"] == 5


async def test_a_declared_cooldown_still_reads_as_upstreams(spy, sleeps):
    """另外那 92%：上游真的声明了小时级冷却，这行字段的含义一个字不变。"""
    calls = {"n": 0}
    provider = await _mock_provider(_throttled({"retry-after": str(_DAY_RESET)}, calls))
    try:
        with pytest.raises(LLMRateLimitError):
            await provider.complete(_req())
    finally:
        await provider.close()

    row = spy.get("llm.rate_limit_no_retry")
    assert row["retry_after_sec"] == _DAY_RESET
    assert row["cooldown_sec"] == _DAY_RESET
    assert row["cooldown_source"] == RETRY_AFTER_FROM_HEADER
    assert row["reason"] == "retry_after_too_large"
    # 小时级仍然第一次就放弃，不盲目退避。
    assert (row["attempt"], calls["n"], sleeps) == (1, 1, [])


# ---- 重试那条日志：同一个谎言的隔壁 ----------------------------------------------


async def test_the_retry_line_does_not_borrow_upstreams_authority_either(spy, sleeps):
    """``llm.call_retried`` 也曾把 backoff 记成 ``retry_after_sec``：我们睡了，但没人要求过。"""
    calls = {"n": 0}
    provider = await _mock_provider(_throttled(None, calls, then_ok=True))
    try:
        result = await provider.complete(_req())
    finally:
        await provider.close()

    assert result.content == "ok"
    row = spy.get("llm.call_retried")
    assert row["wait_sec"] == _OUR_BACKOFF_CHAIN[0]
    assert row["retry_after_sec"] is None
    assert row["cooldown_source"] == RETRY_AFTER_FROM_BACKOFF
    assert sleeps == [_OUR_BACKOFF_CHAIN[0]]


async def test_the_streaming_loop_tells_the_same_story(spy, sleeps):
    """One-shot stream has its own copy of the retry log — title still sits the chain."""
    calls = {"n": 0}
    sse = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, content=b'{"error":"rate_limited"}')
        return httpx.Response(200, text=sse)

    provider = await _mock_provider(handler)
    try:
        chunks = [c async for c in provider.stream(_req())]
    finally:
        await provider.close()

    assert any(c.delta_content == "ok" for c in chunks)
    row = spy.get("llm.call_retried")
    assert (row["stream"], row["wait_sec"]) == (True, _OUR_BACKOFF_CHAIN[0])
    assert row["retry_after_sec"] is None
    assert row["cooldown_source"] == RETRY_AFTER_FROM_BACKOFF


async def test_chat_headerless_429_fails_immediately(spy, sleeps):
    """Interactive header-less 429 returns immediately — local backoff is not sat out."""
    calls = {"n": 0}
    provider = await _mock_provider(_throttled(None, calls))
    try:
        with pytest.raises(LLMRateLimitError) as ei:
            await provider.complete(_req("chat"))
        assert ei.value.retryable is False
    finally:
        await provider.close()

    row = spy.get("llm.rate_limit_no_retry")
    assert (row["attempt"], calls["n"]) == (1, 1)
    assert sleeps == []
    assert row["retry_after_sec"] is None
    assert row["cooldown_source"] == RETRY_AFTER_FROM_BACKOFF
    assert row["reason"] == "interactive_fail_fast"
    assert row["scenario"] == "chat"


async def test_chat_short_retry_after_waits_in_place_until_budget(spy, sleeps):
    """Attested 2s header: interactive leaf sits it out until RATE_LIMIT_MAX_RETRIES."""
    from agentcore.llm.provider.openai_compatible import _RATE_LIMIT_MAX_RETRIES

    calls = {"n": 0}
    provider = await _mock_provider(_throttled({"retry-after": "2"}, calls))
    try:
        with pytest.raises(LLMRateLimitError) as ei:
            await provider.complete(_req("chat"))
        assert ei.value.retryable is False
    finally:
        await provider.close()

    assert sleeps == [2.0] * (_RATE_LIMIT_MAX_RETRIES - 1)
    assert calls["n"] == _RATE_LIMIT_MAX_RETRIES
    assert not any(name == "llm.rate_limit_no_retry" for name, _ in spy.events)
    retried = [kw for name, kw in spy.events if name == "llm.call_retried"]
    assert len(retried) == _RATE_LIMIT_MAX_RETRIES - 1


async def test_chat_stream_headerless_429_fails_immediately_too(spy, sleeps):
    """Streaming turn-scale path: header-less 429 returns immediately, same as complete()."""
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(429, content=b'{"error":"rate_limited"}')

    provider = await _mock_provider(handler)
    try:
        with pytest.raises(LLMRateLimitError) as ei:
            _ = [c async for c in provider.stream(_req("chat"))]
        assert ei.value.retryable is False
    finally:
        await provider.close()

    row = spy.get("llm.rate_limit_no_retry")
    assert (row["stream"], row["attempt"], calls["n"]) == (True, 1, 1)
    assert sleeps == []
    assert row["reason"] == "interactive_fail_fast"


# ---- 出处跟着异常走，且只走到日志为止 --------------------------------------------


def test_the_cooldown_carries_its_provenance_on_the_error():
    """循环那侧只剩异常，头早没了——判定用的数是谁的，只能由异常自己带过去。"""
    ours = upstream_rate_limit_error(
        _LAST_BACKOFF, credential_source="user", retry_after_source=RETRY_AFTER_FROM_BACKOFF
    )
    assert ours.retry_after == _LAST_BACKOFF
    assert ours.retry_after_source == RETRY_AFTER_FROM_BACKOFF
    # 跨 /inference/ hop 转述来的那个数：既不是我们看见的头，也无从作证。
    assert upstream_rate_limit_error(_LAST_BACKOFF).retry_after_source == RETRY_AFTER_UNKNOWN


def test_provenance_is_observability_only_and_stays_off_the_wire():
    """只服务日志：不进 details，就不会漂进 SSE ErrorContext / history 契约。"""
    error = upstream_rate_limit_error(
        _DAY_RESET, credential_source="user", retry_after_source=RETRY_AFTER_FROM_HEADER
    )
    assert "retry_after_source" not in error.details
    assert error.details["retry_after"] == _DAY_RESET
    # 也不动重试判定：同一个数在同一个上限下给同一个 retryable。
    assert error.retryable is False
    assert (
        upstream_rate_limit_error(
            5.0, credential_source="user", retry_after_source=RETRY_AFTER_FROM_BACKOFF
        ).retryable
        is True
    )


def test_unattested_short_cooldown_does_not_enter_copy_or_wire():
    """生产那条 local_backoff：引擎握着秒数，用户面和 ErrorContext 都不报。"""
    from agentcore.llm.errors import error_context_from

    err = LLMRateLimitError(
        retry_after=4.0, retry_after_source=RETRY_AFTER_FROM_BACKOFF
    )
    assert err.retry_after == 4.0
    assert "请约" not in err.message
    assert "4 秒" not in err.message
    assert err.details.get("retry_after") is None
    ctx = error_context_from(err)
    assert ctx is None or ctx.get("retry_after") is None


# ---- 公共 RetryAfter 类型：出处、attested、恢复时刻 ---------------------------------


def test_retry_after_public_type_is_attested_only_for_header():
    from agentcore.core.errors import RetryAfter as CoreRetryAfter

    assert RetryAfter is CoreRetryAfter
    header = parse_retry_after("12", 2.0)
    assert header == RetryAfter(
        seconds=12.0, declared=12.0, source=RETRY_AFTER_FROM_HEADER
    )
    assert header.is_attested is True
    assert header.recovery_at(_NOW) == "2026-08-13T08:48:12Z"

    backoff = parse_retry_after(None, 8.0)
    assert backoff.seconds == 8.0
    assert backoff.declared is None
    assert backoff.source == RETRY_AFTER_FROM_BACKOFF
    assert backoff.is_attested is False
    assert backoff.recovery_at(_NOW) is None

    unknown = RetryAfter(seconds=32.0, declared=None, source=RETRY_AFTER_UNKNOWN)
    assert unknown.is_attested is False
    assert unknown.recovery_at(_NOW) is None


def test_retry_after_never_attests_a_non_header_source():
    relayed = RetryAfter(seconds=5.0, declared=5.0, source=RETRY_AFTER_UNKNOWN)
    assert relayed.declared is None
    assert relayed.is_attested is False
    assert relayed.recovery_at(_NOW) is None

    # 未给 source 时按 declared 推导：有声明才算 header，否则是本地退避。
    assert RetryAfter(5.0, 5.0).source == RETRY_AFTER_FROM_HEADER
    assert RetryAfter(5.0, None).source == RETRY_AFTER_FROM_BACKOFF


def test_rate_limit_and_quota_errors_carry_typed_retry_after():
    attested = upstream_rate_limit_error(
        12.0, credential_source="user", retry_after_source=RETRY_AFTER_FROM_HEADER
    )
    assert isinstance(attested, LLMRateLimitError)
    assert attested.cooldown == RetryAfter(12.0, 12.0, RETRY_AFTER_FROM_HEADER)
    assert attested.retry_after == 12.0
    assert attested.retry_after_attested == 12.0
    assert attested.retry_after_source == RETRY_AFTER_FROM_HEADER
    assert attested.details["retry_after"] == 12.0

    backoff = upstream_rate_limit_error(
        32.0, credential_source="user", retry_after_source=RETRY_AFTER_FROM_BACKOFF
    )
    assert backoff.cooldown == RetryAfter(32.0, None, RETRY_AFTER_FROM_BACKOFF)
    assert backoff.retry_after == 32.0
    assert backoff.retry_after_attested is None
    assert backoff.details.get("retry_after") is None

    quota = upstream_rate_limit_error(
        _DAY_RESET,
        credential_source="platform",
        retry_ceiling=40,
        retry_after_source=RETRY_AFTER_FROM_HEADER,
    )
    assert isinstance(quota, LLMQuotaExceededError)
    assert quota.cooldown == RetryAfter(_DAY_RESET, _DAY_RESET, RETRY_AFTER_FROM_HEADER)
    assert quota.retry_after == _DAY_RESET
    assert quota.retry_after_attested == _DAY_RESET
    assert quota.retry_after_source == RETRY_AFTER_FROM_HEADER
    assert quota.details["retry_after"] == _DAY_RESET


def test_bare_float_is_not_treated_as_an_upstream_declaration():
    rate = LLMRateLimitError(retry_after=5.0)
    assert rate.retry_after == 5.0
    assert rate.retry_after_source == RETRY_AFTER_UNKNOWN
    assert rate.retry_after_attested is None
    assert rate.cooldown == RetryAfter(5.0, None, RETRY_AFTER_UNKNOWN)
    assert rate.details.get("retry_after") is None

    quota = LLMQuotaExceededError(retry_after=5.0)
    assert quota.retry_after == 5.0
    assert quota.retry_after_source == RETRY_AFTER_UNKNOWN
    assert quota.retry_after_attested is None
    assert quota.cooldown == RetryAfter(5.0, None, RETRY_AFTER_UNKNOWN)
    assert quota.details.get("retry_after") is None


def test_upstream_rate_limit_error_accepts_retry_after_value():
    cooldown = RetryAfter(7.0, 7.0, RETRY_AFTER_FROM_HEADER)
    err = upstream_rate_limit_error(cooldown, credential_source="user")
    assert err.cooldown == cooldown
    assert err.retry_after == 7.0
    assert err.retry_after_source == RETRY_AFTER_FROM_HEADER
    assert err.retry_after_attested == 7.0


def test_error_cooldown_reads_typed_retry_after_for_both_faces():
    rate = upstream_rate_limit_error(
        12.0, credential_source="user", retry_after_source=RETRY_AFTER_FROM_HEADER
    )
    assert _error_cooldown(rate) == (12.0, RETRY_AFTER_FROM_HEADER)

    quota = upstream_rate_limit_error(
        _DAY_RESET,
        credential_source="platform",
        retry_ceiling=40,
        retry_after_source=RETRY_AFTER_FROM_HEADER,
    )
    assert isinstance(quota, LLMQuotaExceededError)
    assert _error_cooldown(quota) == (_DAY_RESET, RETRY_AFTER_FROM_HEADER)

    backoff = upstream_rate_limit_error(
        32.0, credential_source="user", retry_after_source=RETRY_AFTER_FROM_BACKOFF
    )
    assert _error_cooldown(backoff) == (32.0, RETRY_AFTER_FROM_BACKOFF)

    assert _error_cooldown(LLMError("plain")) == (None, None)


def test_diagnostic_includes_retry_after_provenance():
    attested = upstream_rate_limit_error(
        12.0, credential_source="user", retry_after_source=RETRY_AFTER_FROM_HEADER
    )
    assert attested.diagnostic()["retry_after"] == {
        "seconds": 12.0,
        "declared": 12.0,
        "source": RETRY_AFTER_FROM_HEADER,
        "is_attested": True,
    }

    ours = upstream_rate_limit_error(
        32.0, credential_source="user", retry_after_source=RETRY_AFTER_FROM_BACKOFF
    )
    assert ours.diagnostic()["retry_after"] == {
        "seconds": 32.0,
        "declared": None,
        "source": RETRY_AFTER_FROM_BACKOFF,
        "is_attested": False,
    }
