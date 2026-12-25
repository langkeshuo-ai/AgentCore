"""Process-wide LLM admission gate: optional ceiling across all leaf calls."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

import pytest
from structlog.testing import capture_logs

from agentcore.llm.call_fence import observe_provider
from agentcore.llm.profiles import DEEPSEEK_V4_FLASH
from agentcore.llm.provider.admission_gate import reset_llm_admission_gate
from agentcore.llm.provider.protocol import (
    LLMChunk,
    LLMMessage,
    LLMRequest,
    LLMResponse,
    TokenUsage,
)


def _req() -> LLMRequest:
    return LLMRequest(
        messages=[LLMMessage(role="user", content="hi")],
        model=DEEPSEEK_V4_FLASH,
        scenario="title",
    )


def _response() -> LLMResponse:
    return LLMResponse(
        content="ok",
        model=DEEPSEEK_V4_FLASH,
        usage=TokenUsage(input_tokens=1, output_tokens=1),
        finish_reason="stop",
        latency_ms=1,
    )


class _ConcurrencyLeaf:
    def __init__(self, *, delay: float = 0.02) -> None:
        self.name = "user"
        self._name = "user"
        self.delay = delay
        self.active = 0
        self.max_active = 0

    def _enter(self) -> None:
        self.active += 1
        self.max_active = max(self.max_active, self.active)

    def _leave(self) -> None:
        self.active -= 1

    async def complete(self, request: LLMRequest) -> LLMResponse:
        self._enter()
        try:
            await asyncio.sleep(self.delay)
            return _response()
        finally:
            self._leave()

    async def stream(self, request: LLMRequest) -> AsyncIterator[LLMChunk]:
        self._enter()
        try:
            yield LLMChunk(delta_content="a")
            await asyncio.sleep(self.delay)
            yield LLMChunk(
                delta_content="b",
                finish_reason="stop",
                usage=TokenUsage(input_tokens=1, output_tokens=1),
            )
        finally:
            self._leave()


class _BlockingLeaf(_ConcurrencyLeaf):
    def __init__(self) -> None:
        super().__init__(delay=0.0)
        self.gate = asyncio.Event()

    async def complete(self, request: LLMRequest) -> LLMResponse:
        self._enter()
        try:
            await self.gate.wait()
            return _response()
        finally:
            self._leave()

    async def stream(self, request: LLMRequest) -> AsyncIterator[LLMChunk]:
        self._enter()
        try:
            yield LLMChunk(delta_content="first")
            await self.gate.wait()
            yield LLMChunk(delta_content="second")
        finally:
            self._leave()


@pytest.fixture(autouse=True)
def _reset_gate():
    reset_llm_admission_gate()
    yield
    reset_llm_admission_gate()


@pytest.mark.asyncio
async def test_complete_caps_process_wide_concurrency(monkeypatch):
    from agentcore.config import settings

    monkeypatch.setattr(settings, "engine_max_global_llm_concurrency", 2)
    leaf = _ConcurrencyLeaf(delay=0.02)
    provider = observe_provider(leaf)
    with capture_logs():
        results = await asyncio.gather(*(provider.complete(_req()) for _ in range(6)))
    assert [r.content for r in results] == ["ok"] * 6
    assert leaf.max_active == 2


@pytest.mark.asyncio
async def test_stream_caps_process_wide_concurrency(monkeypatch):
    from agentcore.config import settings

    monkeypatch.setattr(settings, "engine_max_global_llm_concurrency", 2)
    leaf = _ConcurrencyLeaf(delay=0.02)
    provider = observe_provider(leaf)

    async def consume() -> list[LLMChunk]:
        return [chunk async for chunk in provider.stream(_req())]

    with capture_logs():
        results = await asyncio.gather(*(consume() for _ in range(6)))
    assert all(len(chunks) == 2 for chunks in results)
    assert leaf.max_active == 2


@pytest.mark.asyncio
async def test_zero_limit_keeps_unbounded_behavior(monkeypatch):
    from agentcore.config import settings

    monkeypatch.setattr(settings, "engine_max_global_llm_concurrency", 0)
    leaf = _ConcurrencyLeaf(delay=0.02)
    provider = observe_provider(leaf)
    with capture_logs():
        await asyncio.gather(*(provider.complete(_req()) for _ in range(6)))
    assert leaf.max_active == 6


@pytest.mark.asyncio
async def test_stream_aclose_releases_slot(monkeypatch):
    from agentcore.config import settings

    monkeypatch.setattr(settings, "engine_max_global_llm_concurrency", 1)
    leaf = _BlockingLeaf()
    provider = observe_provider(leaf)

    stream = provider.stream(_req())
    first = await anext(stream)
    assert first.delta_content == "first"
    assert leaf.active == 1

    waiting = asyncio.create_task(provider.complete(_req()))
    await asyncio.sleep(0)
    assert not waiting.done()

    with capture_logs():
        await stream.aclose()
        leaf.gate.set()
        result = await asyncio.wait_for(waiting, timeout=1.0)
    assert result.content == "ok"
    assert leaf.max_active == 1
    assert leaf.active == 0


@pytest.mark.asyncio
async def test_cancelled_waiter_does_not_leak_slot(monkeypatch):
    from agentcore.config import settings

    monkeypatch.setattr(settings, "engine_max_global_llm_concurrency", 1)
    leaf = _BlockingLeaf()
    provider = observe_provider(leaf)

    holder = asyncio.create_task(provider.complete(_req()))
    await asyncio.sleep(0)
    assert leaf.active == 1

    waiter = asyncio.create_task(provider.complete(_req()))
    await asyncio.sleep(0)
    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter

    leaf.gate.set()
    with capture_logs():
        assert (await asyncio.wait_for(holder, timeout=1.0)).content == "ok"
        assert (await asyncio.wait_for(provider.complete(_req()), timeout=1.0)).content == "ok"
    assert leaf.max_active == 1
    assert leaf.active == 0
