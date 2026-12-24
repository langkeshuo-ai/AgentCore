"""Local protocol boundaries must not infer suppliers from opaque gateway IDs."""

import json
from unittest.mock import Mock

import httpx
import pytest

from agentcore.llm import factory, magpie
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.magpie import MagpieError
from agentcore.llm.provider import anthropic, openai_compatible, responses
from agentcore.llm.provider.protocol import LLMMessage, LLMRequest


@pytest.fixture(autouse=True)
def local_mode(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


@pytest.mark.parametrize(
    ("module", "provider_type", "name", "base_url"),
    [
        (
            anthropic,
            anthropic.AnthropicMessagesProvider,
            "user",
            "https://supplier.invalid/v1",
        ),
        (
            anthropic,
            anthropic.AnthropicMessagesProvider,
            "magpie",
            "http://127.0.0.1:3456/v1",
        ),
        (
            responses,
            responses.OpenAIResponsesProvider,
            "user",
            "https://supplier.invalid/v1",
        ),
        (
            responses,
            responses.OpenAIResponsesProvider,
            "magpie",
            "http://192.168.1.2:3456/v1",
        ),
    ],
)
def test_native_protocol_constructors_fail_before_http_client(
    monkeypatch, module, provider_type, name, base_url
):
    acquire = Mock(side_effect=AssertionError("must not acquire a native HTTP client"))
    monkeypatch.setattr(module, "acquire_llm_http_client", acquire)
    with pytest.raises(MagpieError) as caught:
        provider_type(name=name, base_url=base_url, api_key="magpie-agentcore")
    assert caught.value.state == "policy_blocked"
    acquire.assert_not_called()


@pytest.mark.parametrize("inference_hop", [False, True])
@pytest.mark.parametrize("model", ["route/deepseek-v4", "team/o3", "group/kimi-test"])
async def test_opaque_gateway_ids_do_not_select_vendor_payloads(monkeypatch, model, inference_hop):
    payloads = []

    def capture(request):
        payloads.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "id": "fixture",
                "model": model,
                "choices": [
                    {"message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}
                ],
            },
        )

    base_url = (
        "http://127.0.0.1:3456/v1/inference/v1" if inference_hop else "http://127.0.0.1:3456/v1"
    )
    async with httpx.AsyncClient(
        base_url=base_url, transport=httpx.MockTransport(capture)
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _: client)
        provider = factory.build_provider(
            LLMCredentials(
                source="user" if inference_hop else "magpie",
                vendor_id="custom" if inference_hop else "magpie",
                api_key="magpie-agentcore",
                base_url=base_url,
                default_model=model,
            )
        )
        await provider.complete(
            LLMRequest(
                model=model,
                messages=[LLMMessage(role="user", content="fixture")],
                max_tokens=512,
                temperature=0.4,
                thinking=True,
                stream=False,
            )
        )
        assert len(payloads) == 1
        payload = payloads[0]
        assert payload["model"] == model
        assert payload["max_tokens"] == 512
        assert payload["temperature"] == 0.4
        assert "max_completion_tokens" not in payload
        assert "thinking" not in payload
        assert "reasoning_effort" not in payload
        await provider.close()


@pytest.mark.parametrize("model", ["route/deepseek-v4", "team/o3", "group/kimi-test"])
async def test_responses_only_opaque_gateway_ids_use_clean_wire_payload(monkeypatch, model):
    connection = magpie.MagpieConnection()
    connection._rows = [{"id": model, "native_endpoints": ["/v1/responses"]}]
    monkeypatch.setattr(magpie, "magpie_connection", connection)
    payloads = []
    paths = []

    def capture(request):
        paths.append(request.url.path)
        payloads.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "id": "resp_fixture",
                "model": model,
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": "ok"}],
                    }
                ],
                "usage": {"input_tokens": 1, "output_tokens": 1},
            },
        )

    async with httpx.AsyncClient(
        base_url="http://127.0.0.1:3456/v1",
        transport=httpx.MockTransport(capture),
        trust_env=False,
    ) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _: client)
        monkeypatch.setattr(responses, "acquire_llm_http_client", lambda _: client)
        provider = factory.build_provider(
            LLMCredentials(
                source="magpie",
                vendor_id="magpie",
                api_key="magpie-agentcore",
                base_url="http://127.0.0.1:3456/v1",
                default_model=model,
            )
        )
        await provider.complete(
            LLMRequest(
                model=model,
                messages=[LLMMessage(role="user", content="fixture")],
                max_tokens=512,
                temperature=0.4,
                thinking=True,
                stream=False,
            )
        )
        assert paths == ["/v1/responses"]
        assert len(payloads) == 1
        payload = payloads[0]
        assert payload["model"] == model
        assert payload["temperature"] == 0.4
        assert "reasoning" not in payload
        assert payload["max_output_tokens"] == 512
        assert "max_tokens" not in payload
        assert "thinking" not in payload
        assert "reasoning_effort" not in payload
        await provider.close()
