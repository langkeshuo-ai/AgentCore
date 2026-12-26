"""Magpie native protocol dispatch: catalog endpoints select /responses or /chat/completions.

[INPUT]: Production MagpieConnection, factory, protocol leaves and MockTransport HTTP.
[OUTPUT]: Regression coverage for native_endpoints parsing, dispatch and status mapping.
[POS]: LLM boundary tests; no real gateway, credentials or inference requests.
"""

from __future__ import annotations

import json

import httpx
import pytest

from agentcore.llm import factory, magpie
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.magpie import MagpieError
from agentcore.llm.provider import native_leaf, openai_compatible
from agentcore.llm.provider.protocol import LLMMessage, LLMRequest
from agentcore.llm.provider.responses import OpenAIResponsesProvider

MODEL = "team/model"


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


def _credentials(model: str = MODEL) -> LLMCredentials:
    return LLMCredentials(
        source="magpie",
        vendor_id="magpie",
        api_key="magpie-agentcore",
        base_url="http://127.0.0.1:3456/v1",
        default_model=model,
    )


def _request(model: str = MODEL) -> LLMRequest:
    return LLMRequest(
        model=model,
        messages=[LLMMessage(role="user", content="fixture")],
        stream=False,
    )


def _install_catalog(monkeypatch, rows: list[dict]) -> None:
    connection = magpie.MagpieConnection()
    connection._rows = rows
    monkeypatch.setattr(magpie, "magpie_connection", connection)


def _responses_body(model: str) -> dict:
    return {
        "id": "resp_fixture",
        "model": model,
        "status": "completed",
        "output": [
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "responses-ok"}],
            }
        ],
        "usage": {"input_tokens": 1, "output_tokens": 1},
    }


def _chat_body(model: str) -> dict:
    return {
        "id": "chat_fixture",
        "model": model,
        "choices": [
            {
                "message": {"role": "assistant", "content": "chat-ok"},
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1},
    }


@pytest.mark.parametrize(
    ("row", "expected"),
    [
        ({"id": MODEL, "native_endpoints": ["/v1/responses"]}, ("/v1/responses",)),
        (
            {"id": MODEL, "native_endpoints": ["/v1/chat/completions"]},
            ("/v1/chat/completions",),
        ),
        (
            {"id": MODEL, "native_endpoints": ["/v1/chat/completions", "/v1/responses"]},
            ("/v1/chat/completions", "/v1/responses"),
        ),
        ({"id": MODEL}, ()),
        ({"id": MODEL, "native_endpoints": None}, ()),
        ({"id": MODEL, "native_endpoints": "/v1/responses"}, ()),
        ({"id": MODEL, "native_endpoints": ["/v1/responses", 7]}, ()),
        ({"id": MODEL, "native_endpoints": ["/v1/embeddings"]}, ()),
    ],
)
def test_cached_native_endpoints_parses_catalog_without_io(row, expected):
    connection = magpie.MagpieConnection()
    connection._rows = [row]
    assert magpie.native_endpoints(row) == expected
    assert connection.cached_native_endpoints(MODEL) == expected
    assert connection.cached_native_endpoints("missing/model") == ()
    assert connection._client is None


async def test_factory_dispatches_responses_only_model_to_responses(monkeypatch):
    model = "team/responses-only"
    _install_catalog(monkeypatch, [{"id": model, "native_endpoints": ["/v1/responses"]}])
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        return httpx.Response(200, json=_responses_body(model))

    def fail_chat(_url: str):
        raise AssertionError("chat leaf must not be created for responses-only model")

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(handler),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", fail_chat)
        provider = factory.build_provider(_credentials(model))
        result = await provider.complete(_request(model))
        assert result.content == "responses-ok"
        assert paths == ["/v1/responses"]
        await provider.close()


@pytest.mark.parametrize(
    "row",
    [
        {"id": MODEL, "native_endpoints": ["/v1/chat/completions"]},
        {"id": MODEL},
        {"id": MODEL, "native_endpoints": ["/v1/chat/completions", "/v1/responses"]},
    ],
    ids=["chat-only", "missing", "both"],
)
async def test_factory_routes_non_responses_only_models_to_chat_completions(monkeypatch, row):
    model = "team/model"
    _install_catalog(monkeypatch, [row])
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        return httpx.Response(200, json=_chat_body(model))

    def fail_responses(_url: str):
        raise AssertionError("responses leaf must not be created for chat route")

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(handler),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", fail_responses)
        provider = factory.build_provider(_credentials(model))
        result = await provider.complete(_request(model))
        assert result.content == "chat-ok"
        assert paths == ["/v1/chat/completions"]
        await provider.close()


@pytest.mark.parametrize(
    ("endpoints", "expected_path"),
    [
        (["/v1/responses"], "/v1/responses"),
        (["/v1/chat/completions"], "/v1/chat/completions"),
    ],
    ids=["responses", "chat"],
)
@pytest.mark.parametrize(
    ("status", "state"),
    [
        (302, "incompatible"),
        (408, "unavailable"),
        (429, "unavailable"),
        (503, "unavailable"),
        (404, "incompatible"),
        (400, "incompatible"),
        (401, "auth_required"),
        (403, "auth_required"),
    ],
)
async def test_magpie_inference_status_maps_to_magpie_error(
    monkeypatch, endpoints, expected_path, status, state
):
    model = "team/model"
    _install_catalog(monkeypatch, [{"id": model, "native_endpoints": endpoints}])
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(status, json={"error": {"message": "fixture"}})

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(handler),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: client)
        provider = factory.build_provider(_credentials(model))
        with pytest.raises(MagpieError) as caught:
            await provider.complete(_request(model))
        assert caught.value.state == state
        assert caught.value.details["upstream_status"] == status
        assert not caught.value.retryable
        assert calls == [expected_path]
        await provider.close()


async def test_local_responses_provider_allows_magpie_and_rejects_unscoped_user(monkeypatch):
    async def no_network(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request expected")

    async with httpx.AsyncClient(transport=httpx.MockTransport(no_network)) as client:
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: client)
        provider = OpenAIResponsesProvider(
            name="magpie",
            api_key="magpie-agentcore",
            base_url="http://127.0.0.1:3456/v1",
        )
        assert provider.name == "magpie"
        assert provider.base_url == "http://127.0.0.1:3456/v1"
        with pytest.raises(MagpieError) as caught:
            OpenAIResponsesProvider(
                name="user",
                api_key="fixture-key",
                base_url="http://127.0.0.1:3456/v1",
            )
        assert caught.value.state == "policy_blocked"
        await provider.close()


async def test_dispatch_provider_properties_clone_and_chat_leaf_list_models(monkeypatch):
    from agentcore.llm.provider.magpie_dispatch import MagpieProtocolDispatchProvider

    model = "team/model"
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, request.url.path))
        if request.method == "GET":
            return httpx.Response(200, json={"data": [{"id": model}]})
        if request.url.path == "/v1/responses":
            return httpx.Response(200, json=_responses_body(model))
        return httpx.Response(200, json=_chat_body(model))

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(handler),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: client)
        provider = MagpieProtocolDispatchProvider(
            api_key="magpie-agentcore",
            base_url="http://127.0.0.1:3456/v1",
            display_name="Magpie",
            native_endpoints_lookup=lambda _model: ("/v1/responses",),
        )
        assert provider.name == "magpie"
        assert provider.base_url == "http://127.0.0.1:3456/v1"
        assert provider.display_name == "Magpie"
        clone = provider.clone()
        assert clone.name == "magpie"
        assert clone.display_name == "Magpie"
        assert await provider.list_models() == [model]
        assert calls == [("GET", "/v1/models")]
        result = await clone.complete(_request(model))
        assert result.content == "responses-ok"
        assert calls[-1] == ("POST", "/v1/responses")
        await provider.close()
        await clone.close()


@pytest.mark.parametrize(
    "error_type",
    [httpx.ConnectError, httpx.ReadTimeout],
    ids=["connect-error", "read-timeout"],
)
async def test_responses_only_magpie_transport_error_is_not_retried(monkeypatch, error_type):
    model = "team/responses-only"
    _install_catalog(monkeypatch, [{"id": model, "native_endpoints": ["/v1/responses"]}])
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        raise error_type("fixture", request=request)

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(handler),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: client)
        provider = factory.build_provider(_credentials(model))
        with pytest.raises(MagpieError) as caught:
            await provider.complete(_request(model))
        assert caught.value.state == "unavailable"
        assert not caught.value.retryable
        assert calls == ["/v1/responses"]
        await provider.close()


async def test_responses_only_magpie_stream_transport_error_is_not_retried(monkeypatch):
    model = "team/responses-only"
    _install_catalog(monkeypatch, [{"id": model, "native_endpoints": ["/v1/responses"]}])
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        raise httpx.ConnectError("fixture", request=request)

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(handler),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: client)
        provider = factory.build_provider(_credentials(model))
        stream = provider.stream(
            LLMRequest(
                model=model,
                messages=[LLMMessage(role="user", content="fixture")],
                stream=True,
                scenario="title",
            )
        )
        with pytest.raises(MagpieError) as caught:
            await stream.__anext__()
        assert caught.value.state == "unavailable"
        assert not caught.value.retryable
        assert calls == ["/v1/responses"]
        await provider.close()


@pytest.mark.parametrize(
    ("endpoints", "expected_path"),
    [
        (("/v1/responses",), "/v1/responses"),
        (("/v1/chat/completions",), "/v1/chat/completions"),
    ],
    ids=["responses", "chat"],
)
async def test_dispatch_probe_probe_tools_and_stream_follow_catalog_endpoints(
    monkeypatch, endpoints, expected_path
):
    from agentcore.llm.provider.magpie_dispatch import MagpieProtocolDispatchProvider

    model = "team/model"
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, request.url.path))
        payload = json.loads(request.content or b"{}")
        if request.url.path == "/v1/responses":
            if payload.get("stream"):
                body = (
                    "event: response.completed\n"
                    "data: "
                    + json.dumps(
                        {
                            "type": "response.completed",
                            "response": _responses_body(model),
                        }
                    )
                    + "\n\n"
                )
                return httpx.Response(200, content=body.encode())
            return httpx.Response(200, json=_responses_body(model))
        if payload.get("tools"):
            return httpx.Response(
                200,
                json={
                    "id": "chat_tools",
                    "model": model,
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call_fixture",
                                        "type": "function",
                                        "function": {"name": "dummy_probe", "arguments": "{}"},
                                    }
                                ],
                            },
                            "finish_reason": "tool_calls",
                        }
                    ],
                },
            )
        if payload.get("stream"):
            body = (
                "data: "
                + json.dumps(
                    {
                        "choices": [
                            {"delta": {"content": "chat-ok"}, "finish_reason": "stop"}
                        ]
                    }
                )
                + "\n\ndata: [DONE]\n\n"
            )
            return httpx.Response(200, content=body.encode())
        return httpx.Response(200, json=_chat_body(model))

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(handler),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: client)
        provider = MagpieProtocolDispatchProvider(
            api_key="magpie-agentcore",
            base_url="http://127.0.0.1:3456/v1",
            display_name="Magpie",
            native_endpoints_lookup=lambda _model: endpoints,
        )
        await provider.probe(model=model)
        assert await provider.probe_tools(model=model) is True
        chunks = [
            chunk
            async for chunk in provider.stream(
                LLMRequest(
                    model=model,
                    messages=[LLMMessage(role="user", content="fixture")],
                    stream=True,
                )
            )
        ]
        assert chunks
        assert calls == [
            ("POST", expected_path),
            ("POST", expected_path),
            ("POST", expected_path),
        ]
        await provider.close()


async def test_dispatch_close_closes_both_leaf_clients(monkeypatch):
    from agentcore.llm.provider.magpie_dispatch import MagpieProtocolDispatchProvider

    responses_model = "team/responses-only"
    chat_model = "team/chat-only"
    endpoints = {
        responses_model: ("/v1/responses",),
        chat_model: ("/v1/chat/completions",),
    }

    def responses_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_responses_body(responses_model))

    def chat_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_chat_body(chat_model))

    responses_client = httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(responses_handler),
        trust_env=False,
    )
    chat_client = httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(chat_handler),
        trust_env=False,
    )
    try:
        monkeypatch.setattr(native_leaf, "acquire_llm_http_client", lambda _url: responses_client)
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: chat_client)
        provider = MagpieProtocolDispatchProvider(
            api_key="magpie-agentcore",
            base_url="http://127.0.0.1:3456/v1",
            display_name="Magpie",
            native_endpoints_lookup=lambda model: endpoints.get(model, ()),
        )
        assert (await provider.complete(_request(responses_model))).content == "responses-ok"
        assert (await provider.complete(_request(chat_model))).content == "chat-ok"
        assert not responses_client.is_closed
        assert not chat_client.is_closed
        await provider.close()
        assert responses_client.is_closed
        assert chat_client.is_closed
    finally:
        if not responses_client.is_closed:
            await responses_client.aclose()
        if not chat_client.is_closed:
            await chat_client.aclose()
