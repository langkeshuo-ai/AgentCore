"""SSE error events, non-streaming 200 error bodies, and 429 Retry-After handling."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import httpx
import pytest

from agentcore.core.errors import (
    RETRY_AFTER_FROM_BACKOFF,
    RETRY_AFTER_FROM_HEADER,
    LLMError,
    LLMRateLimitError,
)
from agentcore.llm.errors import (
    EmptyResponseDiagnosis,
    diagnose_empty_response,
    empty_response_event_message,
    inference_envelope_error,
    magpie_inference_error,
)
from agentcore.llm.magpie import MagpieError
from agentcore.llm.provider.anthropic import AnthropicMessagesProvider
from agentcore.llm.provider.anthropic_messages import AnthropicSseAssembler
from agentcore.llm.provider.openai_compatible import (
    _INITIAL_BACKOFF,
    OpenAICompatibleProvider,
)
from agentcore.llm.provider.openai_responses import ResponsesSseAssembler
from agentcore.llm.provider.protocol import LLMMessage, LLMRequest
from agentcore.llm.provider.responses import OpenAIResponsesProvider

# Verbatim upstream error payload from runtime.log.1 (scenario inference.proxy).
_REAL_ERROR_MESSAGE = (
    "691: an empty reply (the model answered nothing; try again) — "
    "the model reasoned for 68 of the 188 output tokens it counted, and its reply carried no text "
    "or tool call; if trying again ends the same way, switch to another model or compact the conversation"
)
REAL_SSE_ERROR = (
    "data: "
    + json.dumps(
        {"error": {"message": _REAL_ERROR_MESSAGE, "type": "api_error"}},
        ensure_ascii=False,
    )
    + "\n\ndata: [DONE]"
)

_ANTHROPIC_OK_SSE = (
    "event: message_start\n"
    'data: {"type":"message_start","message":{"model":"claude-haiku-4-5",'
    '"usage":{"input_tokens":1}}}\n\n'
    "event: content_block_delta\n"
    'data: {"type":"content_block_delta","index":0,'
    '"delta":{"type":"text_delta","text":"ok"}}\n\n'
    "event: message_delta\n"
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},'
    '"usage":{"output_tokens":1}}\n\n'
)
_RESPONSES_OK_SSE = (
    "event: response.output_text.delta\n"
    'data: {"type":"response.output_text.delta","delta":"ok"}\n\n'
    "event: response.completed\n"
    'data: {"type":"response.completed","response":{"status":"completed",'
    '"output":[{"type":"message","role":"assistant",'
    '"content":[{"type":"output_text","text":"ok"}]}],'
    '"usage":{"input_tokens":1,"output_tokens":1}}}\n\n'
)


def _request(model: str = "test-model") -> LLMRequest:
    return LLMRequest(
        messages=[LLMMessage(role="user", content="hi")],
        model=model,
        scenario="title",
    )


def _anthropic_ok_body() -> dict:
    return {
        "id": "msg_1",
        "type": "message",
        "role": "assistant",
        "model": "claude-haiku-4-5",
        "content": [{"type": "text", "text": "ok"}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": 1, "output_tokens": 1},
    }


def _responses_ok_body() -> dict:
    return {
        "id": "resp_1",
        "object": "response",
        "status": "completed",
        "model": "gpt-4o",
        "output": [
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "ok"}],
            }
        ],
        "usage": {"input_tokens": 1, "output_tokens": 1},
    }


async def _mock_provider(provider_cls, handler, *, name: str = "test"):
    base_url = "http://example.invalid/v1"
    provider = provider_cls(name=name, api_key="k", base_url=base_url)
    await provider._client.aclose()
    provider._client = httpx.AsyncClient(
        base_url=base_url, transport=httpx.MockTransport(handler)
    )
    return provider


# ---- empty-response diagnosis -------------------------------------------------


def test_diagnose_real_sse_error_payload_is_not_silent_empty():
    diagnosis = diagnose_empty_response(raw_body=REAL_SSE_ERROR)
    assert diagnosis is EmptyResponseDiagnosis.UPSTREAM_ERROR
    assert diagnosis is not EmptyResponseDiagnosis.SILENT_EMPTY
    assert "上游" in empty_response_event_message(diagnosis)


def test_diagnose_sse_error_model_unknown():
    body = 'data: {"error":{"message":"model not found: foo"}}\n\ndata: [DONE]'
    assert (
        diagnose_empty_response(raw_body=body)
        is EmptyResponseDiagnosis.MODEL_UNKNOWN
    )


# ---- OpenAI-compatible chat/completions --------------------------------------


async def test_openai_compatible_stream_raises_real_sse_error_message():
    provider = await _mock_provider(
        OpenAICompatibleProvider,
        lambda request: httpx.Response(200, text=REAL_SSE_ERROR),
    )
    try:
        chunks = []
        with pytest.raises(LLMError) as ei:
            async for chunk in provider.stream(_request()):
                chunks.append(chunk)
        assert "691: an empty reply" in str(ei.value)
        assert not any(c.empty_diagnosis == "silent_empty" for c in chunks)
    finally:
        await provider.close()


async def test_openai_compatible_non_streaming_200_error_raises():
    body = {"error": {"message": _REAL_ERROR_MESSAGE, "type": "api_error"}}
    provider = await _mock_provider(
        OpenAICompatibleProvider,
        lambda request: httpx.Response(200, json=body),
    )
    try:
        with pytest.raises(LLMError) as ei:
            await provider.complete(_request())
        assert "691: an empty reply" in str(ei.value)
    finally:
        await provider.close()


# ---- OpenAI Responses ---------------------------------------------------------


def test_responses_sse_assembler_records_error_event():
    assembler = ResponsesSseAssembler()
    for line in (
        "event: error",
        'data: {"type":"error","error":{"message":"upstream boom","type":"api_error"}}',
        "",
    ):
        assert assembler.feed_line(line) == []
    assert assembler.failed_message == "upstream boom"
    assert assembler.failed_error == {"message": "upstream boom", "type": "api_error"}


async def test_openai_responses_stream_error_event_raises():
    sse = (
        "event: error\n"
        'data: {"type":"error","error":{"message":"upstream boom","type":"api_error"}}\n\n'
    )
    provider = await _mock_provider(
        OpenAIResponsesProvider,
        lambda request: httpx.Response(200, text=sse),
    )
    try:
        with pytest.raises(LLMError) as ei:
            async for _ in provider.stream(_request()):
                pass
        assert "upstream boom" in str(ei.value)
    finally:
        await provider.close()


async def test_openai_responses_non_streaming_200_error_raises():
    body = {"error": {"message": _REAL_ERROR_MESSAGE, "type": "api_error"}}
    provider = await _mock_provider(
        OpenAIResponsesProvider,
        lambda request: httpx.Response(200, json=body),
    )
    try:
        with pytest.raises(LLMError) as ei:
            await provider.complete(_request())
        assert "691: an empty reply" in str(ei.value)
    finally:
        await provider.close()


# ---- Anthropic Messages -------------------------------------------------------


def test_anthropic_sse_error_event_raises_llm_error():
    assembler = AnthropicSseAssembler()
    with pytest.raises(LLMError) as ei:
        for line in (
            "event: error",
            'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
            "",
        ):
            assembler.feed_line(line)
    assert "Overloaded" in str(ei.value)


def test_anthropic_sse_data_error_without_event_line_raises():
    assembler = AnthropicSseAssembler()
    with pytest.raises(LLMError) as ei:
        assembler.feed_line(
            'data: {"type":"error","error":{"type":"api_error","message":"boom"}}'
        )
    assert "boom" in str(ei.value)


async def test_anthropic_provider_stream_raises_on_error_event():
    sse = (
        "event: error\n"
        'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'
    )
    provider = await _mock_provider(
        AnthropicMessagesProvider,
        lambda request: httpx.Response(200, text=sse),
    )
    try:
        with pytest.raises(LLMError) as ei:
            async for _ in provider.stream(_request()):
                pass
        assert "Overloaded" in str(ei.value)
    finally:
        await provider.close()


async def test_anthropic_provider_non_streaming_200_error_raises():
    body = {
        "type": "error",
        "error": {"type": "overloaded_error", "message": "Overloaded"},
    }
    provider = await _mock_provider(
        AnthropicMessagesProvider,
        lambda request: httpx.Response(200, json=body),
    )
    try:
        with pytest.raises(LLMError) as ei:
            await provider.complete(_request())
        assert "Overloaded" in str(ei.value)
    finally:
        await provider.close()


# ---- Magpie upstream error extraction ----------------------------------------


def test_magpie_inference_error_preserves_upstream_details():
    body = json.dumps(
        {
            "error": {
                "message": "denied (HTTP 403, client_not_allowed)",
                "code": "client_not_allowed",
                "type": "permission_error",
            }
        }
    )
    err = magpie_inference_error(status=403, body=body)
    assert isinstance(err, MagpieError)
    assert err.state == "auth_required"
    assert "denied" in err.message
    assert err.details["upstream_status"] == 403
    assert err.details["vendor_code"] == "client_not_allowed"
    assert "client_not_allowed" in err.details["upstream_body_preview"]


def test_magpie_inference_error_from_sse_error_keeps_message():
    err = magpie_inference_error(
        error={"message": _REAL_ERROR_MESSAGE, "type": "api_error"}
    )
    assert isinstance(err, MagpieError)
    assert err.state == "incompatible"
    assert "691: an empty reply" in err.message
    assert err.details["vendor_code"] == "api_error"


def test_inference_envelope_error_preserves_magpie_context():
    body = json.dumps(
        {
            "error": {
                "code": "MAGPIE_AUTH_REQUIRED",
                "message": "denied",
                "context": {
                    "upstream_status": 403,
                    "upstream_body_preview": '{"error":{"message":"denied"}}',
                    "vendor_code": "client_not_allowed",
                },
            }
        }
    )
    err = inference_envelope_error(status=502, body=body)
    assert isinstance(err, MagpieError)
    assert err.state == "auth_required"
    assert err.details["upstream_status"] == 403
    assert err.details["vendor_code"] == "client_not_allowed"


async def test_magpie_chat_stream_sse_error_surfaces_upstream_message():
    provider = await _mock_provider(
        OpenAICompatibleProvider,
        lambda request: httpx.Response(200, text=REAL_SSE_ERROR),
        name="magpie",
    )
    try:
        with pytest.raises(MagpieError) as ei:
            async for _ in provider.stream(_request()):
                pass
        assert "691: an empty reply" in ei.value.message
        assert ei.value.state == "incompatible"
    finally:
        await provider.close()


@pytest.mark.parametrize(
    "provider_cls", [OpenAICompatibleProvider, OpenAIResponsesProvider]
)
async def test_magpie_http_error_body_surfaces_upstream_message(provider_cls):
    body = {
        "error": {
            "message": "denied (HTTP 403, client_not_allowed)",
            "code": "client_not_allowed",
            "type": "permission_error",
        }
    }
    provider = await _mock_provider(
        provider_cls,
        lambda request: httpx.Response(403, json=body),
        name="magpie",
    )
    try:
        with pytest.raises(MagpieError) as ei:
            await provider.complete(_request())
        assert ei.value.state == "auth_required"
        assert "denied" in ei.value.message
        assert ei.value.details["upstream_status"] == 403
        assert ei.value.details["vendor_code"] == "client_not_allowed"
    finally:
        await provider.close()


async def test_magpie_responses_stream_error_event_surfaces_upstream_message():
    sse = (
        "event: error\n"
        'data: {"type":"error","error":{"message":"upstream boom","type":"api_error"}}\n\n'
    )
    provider = await _mock_provider(
        OpenAIResponsesProvider,
        lambda request: httpx.Response(200, text=sse),
        name="magpie",
    )
    try:
        with pytest.raises(MagpieError) as ei:
            async for _ in provider.stream(_request()):
                pass
        assert "upstream boom" in ei.value.message
        assert ei.value.state == "incompatible"
    finally:
        await provider.close()


# ---- 429 Retry-After parsing --------------------------------------------------


@pytest.mark.parametrize(
    "provider_cls", [AnthropicMessagesProvider, OpenAIResponsesProvider]
)
async def test_retry_after_seconds_header(provider_cls):
    provider = provider_cls(
        name="user", api_key="k", base_url="http://example.invalid/v1"
    )
    try:
        with pytest.raises(LLMRateLimitError) as ei:
            provider._raise_for_status(
                429,
                httpx.Headers({"retry-after": "2.5"}),
                body=b'{"error":"rate_limited"}',
                attempt=0,
                scenario="title",
                payload=None,
                retry_ceiling=None,
            )
        assert ei.value.retry_after == 2.5
        assert ei.value.retry_after_source == RETRY_AFTER_FROM_HEADER
    finally:
        await provider.close()


@pytest.mark.parametrize(
    "provider_cls", [AnthropicMessagesProvider, OpenAIResponsesProvider]
)
async def test_retry_after_http_date_header(provider_cls):
    provider = provider_cls(
        name="user", api_key="k", base_url="http://example.invalid/v1"
    )
    try:
        future = format_datetime(datetime.now(UTC) + timedelta(seconds=10))
        with pytest.raises(LLMRateLimitError) as ei:
            provider._raise_for_status(
                429,
                httpx.Headers({"retry-after": future}),
                body=b'{"error":"rate_limited"}',
                attempt=0,
                scenario="title",
                payload=None,
                retry_ceiling=None,
            )
        assert 8.0 <= ei.value.retry_after <= 11.0
        assert ei.value.retry_after_source == RETRY_AFTER_FROM_HEADER
    finally:
        await provider.close()


@pytest.mark.parametrize(
    "provider_cls", [AnthropicMessagesProvider, OpenAIResponsesProvider]
)
async def test_retry_after_missing_header_falls_back_to_backoff(provider_cls):
    provider = provider_cls(
        name="user", api_key="k", base_url="http://example.invalid/v1"
    )
    try:
        with pytest.raises(LLMRateLimitError) as ei:
            provider._raise_for_status(
                429,
                httpx.Headers({}),
                body=b'{"error":"rate_limited"}',
                attempt=0,
                scenario="title",
                payload=None,
                retry_ceiling=None,
                backoff=4.0,
            )
        assert ei.value.retry_after == 4.0
        assert ei.value.retry_after_source == RETRY_AFTER_FROM_BACKOFF
        assert ei.value.retryable is True
    finally:
        await provider.close()


# ---- 429 / 5xx retry loops ----------------------------------------------------


@pytest.mark.parametrize(
    ("provider_cls", "ok_body"),
    [
        (AnthropicMessagesProvider, _anthropic_ok_body()),
        (OpenAIResponsesProvider, _responses_ok_body()),
    ],
)
async def test_provider_retries_429_then_succeeds(
    monkeypatch, provider_cls, ok_body
):
    calls = {"n": 0}
    sleeps: list[float] = []

    async def fake_sleep(sec: float) -> None:
        sleeps.append(sec)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(
                429,
                headers={"retry-after": "2"},
                content=b'{"error":"rate_limited"}',
            )
        return httpx.Response(200, json=ok_body)

    provider = await _mock_provider(provider_cls, handler)
    try:
        result = await provider.complete(_request())
        assert result.content == "ok"
        assert calls["n"] == 2
        assert sleeps == [2.0]
    finally:
        await provider.close()


@pytest.mark.parametrize(
    ("provider_cls", "sse"),
    [
        (AnthropicMessagesProvider, _ANTHROPIC_OK_SSE),
        (OpenAIResponsesProvider, _RESPONSES_OK_SSE),
    ],
)
async def test_provider_stream_retries_429_then_succeeds(
    monkeypatch, provider_cls, sse
):
    calls = {"n": 0}
    sleeps: list[float] = []

    async def fake_sleep(sec: float) -> None:
        sleeps.append(sec)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(
                429,
                headers={"retry-after": "2"},
                content=b'{"error":"rate_limited"}',
            )
        return httpx.Response(200, text=sse)

    provider = await _mock_provider(provider_cls, handler)
    try:
        chunks = [chunk async for chunk in provider.stream(_request())]
        assert any(chunk.delta_content == "ok" for chunk in chunks)
        assert calls["n"] == 2
        assert sleeps == [2.0]
    finally:
        await provider.close()


@pytest.mark.parametrize(
    ("provider_cls", "ok_body"),
    [
        (AnthropicMessagesProvider, _anthropic_ok_body()),
        (OpenAIResponsesProvider, _responses_ok_body()),
    ],
)
async def test_provider_retries_5xx_then_succeeds(
    monkeypatch, provider_cls, ok_body
):
    calls = {"n": 0}
    sleeps: list[float] = []

    async def fake_sleep(sec: float) -> None:
        sleeps.append(sec)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(503, content=b'{"error":"unavailable"}')
        return httpx.Response(200, json=ok_body)

    provider = await _mock_provider(provider_cls, handler)
    try:
        result = await provider.complete(_request())
        assert result.content == "ok"
        assert calls["n"] == 2
        assert sleeps == [_INITIAL_BACKOFF]
    finally:
        await provider.close()


@pytest.mark.parametrize(
    "provider_cls", [AnthropicMessagesProvider, OpenAIResponsesProvider]
)
async def test_provider_429_absurd_retry_after_fails_immediately(
    monkeypatch, provider_cls
):
    calls = {"n": 0}
    sleeps: list[float] = []

    async def fake_sleep(sec: float) -> None:
        sleeps.append(sec)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            429,
            headers={"retry-after": "3600"},
            content=b'{"error":"rate_limited"}',
        )

    provider = await _mock_provider(provider_cls, handler)
    try:
        with pytest.raises(LLMRateLimitError) as ei:
            await provider.complete(_request())
        assert ei.value.retry_after == 3600.0
        assert ei.value.retry_after_source == RETRY_AFTER_FROM_HEADER
        assert calls["n"] == 1
        assert sleeps == []
    finally:
        await provider.close()


# ---- structured upstream failure ---------------------------------------------


async def test_finalize_upstream_error_preserves_fields_and_updates_attempts():
    from agentcore.core.errors import LLMUpstreamError, UpstreamFailure
    from agentcore.llm.errors import upstream_error

    provider = await _mock_provider(
        OpenAICompatibleProvider,
        lambda request: httpx.Response(200, json={}),
    )
    try:
        original = upstream_error(
            "上游模型服务暂时不可用（503），请稍后再试",
            status=503,
            body=b'{"error":"unavailable"}',
            retry_attempts=0,
            provider="user",
            model="deepseek-v4",
        )
        assert isinstance(original, LLMUpstreamError)
        with pytest.raises(LLMUpstreamError) as ei:
            provider._finalize_upstream_error(original, 2)

        finalized = ei.value
        assert isinstance(finalized.upstream, UpstreamFailure)
        assert finalized.upstream.status == 503
        assert finalized.upstream.provider == "user"
        assert finalized.upstream.model == "deepseek-v4"
        assert finalized.upstream.attempts == 3
        assert finalized.upstream.body_preview == original.upstream.body_preview
        assert finalized.details["retry_attempts"] == 3
        assert finalized.__cause__ is original
    finally:
        await provider.close()
