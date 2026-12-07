"""Native provider streaming, cancellation and no-replay through the Magpie leaf."""

import asyncio
import json
from unittest.mock import AsyncMock

import httpx
import pytest

from agentcore.llm import factory
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.magpie import MagpieError
from agentcore.llm.provider import openai_compatible
from agentcore.llm.provider.protocol import LLMMessage, LLMRequest


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


def request():
    return LLMRequest(
        model="team/model/opaque",
        messages=[LLMMessage(role="user", content="fixture")],
        scenario="chat",
    )


def provider(inference_hop=False):
    return factory.build_provider(
        LLMCredentials(
            source="user" if inference_hop else "magpie",
            api_key="magpie-agentcore",
            base_url="http://127.0.0.1:3456/v1/inference/v1"
            if inference_hop
            else "http://127.0.0.1:3456/v1",
            default_model="team/model/opaque",
        )
    )


def frame(delta, finish=None):
    return (
        "data: " + json.dumps({"choices": [{"delta": delta, "finish_reason": finish}]}) + "\n\n"
    ).encode()


class Frames(httpx.AsyncByteStream):
    def __init__(self, frames, *, fail=False, block=None):
        self.frames = frames
        self.fail = fail
        self.block = block
        self.entered = asyncio.Event()
        self.closed = False

    async def __aiter__(self):
        for item in self.frames:
            yield item
        self.entered.set()
        if self.block is not None:
            await self.block.wait()
        if self.fail:
            raise httpx.ReadError("fixture disconnect")

    async def aclose(self):
        self.closed = True


async def test_tool_argument_fragments_keep_id_name_and_full_model(monkeypatch):
    sent = []
    stream = Frames(
        [
            frame(
                {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "call_fixture",
                            "type": "function",
                            "function": {"name": "lookup", "arguments": '{"q":'},
                        }
                    ]
                }
            ),
            frame({"tool_calls": [{"index": 0, "function": {"arguments": '"value"}'}}]}),
            frame({}, "tool_calls"),
            b"data: [DONE]\n\n",
        ]
    )

    def handler(req):
        sent.append(json.loads(req.content))
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=stream)

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1", transport=httpx.MockTransport(handler)
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        llm = provider()
        chunks = [item async for item in llm.stream(request())]
        deltas = [delta for chunk in chunks for delta in (chunk.delta_tool_calls or [])]
        assert any(delta.id == "call_fixture" for delta in deltas)
        assert any(delta.function_name == "lookup" for delta in deltas)
        assert "".join(delta.arguments_delta or "" for delta in deltas) == '{"q":"value"}'
        assert len(sent) == 1 and sent[0]["model"] == "team/model/opaque"
        assert stream.closed
        await llm.close()


@pytest.mark.parametrize("inference_hop", [False, True])
@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize("error", [httpx.ReadError, httpx.ReadTimeout])
async def test_unknown_transport_outcome_is_not_replayed(
    monkeypatch, streaming, error, inference_hop
):
    calls = []

    def handler(req):
        calls.append(req.url)
        raise error("fixture transport failure")

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1", transport=httpx.MockTransport(handler)
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        sleep = AsyncMock(side_effect=AssertionError("must not replay a gateway request"))
        monkeypatch.setattr(openai_compatible.asyncio, "sleep", sleep)
        llm = provider(inference_hop)
        from agentcore.core.errors import LLMError

        with pytest.raises(LLMError) as caught:
            if streaming:
                _ = [item async for item in llm.stream(request())]
            else:
                await llm.complete(request())
        if not inference_hop:
            assert isinstance(caught.value, MagpieError)
            assert caught.value.state == "unavailable"
        assert len(calls) == 1
        sleep.assert_not_awaited()
        await llm.close()


@pytest.mark.parametrize("inference_hop", [False, True])
@pytest.mark.parametrize("streaming", [False, True])
async def test_temperature_rejection_is_not_replayed(monkeypatch, inference_hop, streaming):
    calls = []
    base_url = (
        "http://127.0.0.1:3456/v1/inference/v1" if inference_hop else "http://127.0.0.1:3456/v1"
    )

    def handler(req):
        calls.append(json.loads(req.content))
        return httpx.Response(
            400, json={"error": {"message": "temperature is deprecated for this model"}}
        )

    async with httpx.AsyncClient(
        base_url=base_url, transport=httpx.MockTransport(handler)
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        llm = provider(inference_hop)
        explicit_temperature = LLMRequest(
            model="team/model/opaque",
            messages=[LLMMessage(role="user", content="fixture")],
            temperature=0.4,
            scenario="chat",
        )
        from agentcore.core.errors import LLMError

        try:
            with pytest.raises(LLMError):
                if streaming:
                    _ = [item async for item in llm.stream(explicit_temperature)]
                else:
                    await llm.complete(explicit_temperature)
            assert len(calls) == 1
            assert calls[0]["temperature"] == 0.4
        finally:
            await llm.close()


async def test_committed_partial_disconnect_is_aborted_not_replayed(monkeypatch):
    calls = []
    stream = Frames([frame({"content": "partial"})], fail=True)

    def handler(req):
        calls.append(req.url)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=stream)

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1", transport=httpx.MockTransport(handler)
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        llm = provider()
        chunks = [item async for item in llm.stream(request())]
        assert "".join(item.delta_content or "" for item in chunks) == "partial"
        assert chunks[-1].aborted
        assert len(calls) == 1 and stream.closed
        await llm.close()


async def test_cancel_closes_inflight_stream_without_replay(monkeypatch):
    calls = []
    stream = Frames([frame({"content": "started"})], block=asyncio.Event())

    def handler(req):
        calls.append(req.url)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=stream)

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1", transport=httpx.MockTransport(handler)
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        llm = provider()

        async def consume():
            return [item async for item in llm.stream(request())]

        task = asyncio.create_task(consume())
        try:
            await asyncio.wait_for(stream.entered.wait(), timeout=2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert stream.closed and len(calls) == 1
        finally:
            if not task.done():
                task.cancel()
            await llm.close()
