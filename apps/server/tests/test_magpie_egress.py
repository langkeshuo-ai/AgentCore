"""Exercise actual factory/service/HTTP boundaries, not a parallel gateway mock."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from agentcore.llm import factory
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.errors import inference_envelope_error
from agentcore.llm.magpie import MagpieError, require_local_egress
from agentcore.llm.provider import openai_compatible
from agentcore.llm.provider.protocol import LLMMessage, LLMRequest
from agentcore.llm.provider_service import LlmProviderService


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


def gateway_creds():
    return LLMCredentials(source="magpie", vendor_id="magpie", api_key="magpie-agentcore",
                          base_url="http://127.0.0.1:3456/v1", default_model="team/claude/model")


@pytest.mark.parametrize("name,url,key", [
    ("user", "https://api.example.com/v1", "old-supplier-key"),
    ("platform", "http://127.0.0.1:3425/v1", "platform-key"),
    ("magpie", "http://192.168.1.2:3425/v1", "magpie-agentcore"),
    ("magpie", "http://127.0.0.1:3425/v1?secret=x", "magpie-agentcore"),
    ("user", "http://127.0.0.1:3456/v1", "old-supplier-key"),
])
def test_direct_constructor_cannot_bypass_local_egress(name, url, key):
    with pytest.raises(MagpieError):
        openai_compatible.OpenAICompatibleProvider(name=name, base_url=url, api_key=key)


def test_sidecar_narrow_ticket_hop_stays_legal_even_with_strict_policy(monkeypatch):
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "strict_local")
    require_local_egress(name="user", base_url="http://127.0.0.1:18474/v1/inference/v1", api_key="ticket")
    with pytest.raises(MagpieError):
        require_local_egress(name="user", base_url="https://api.example.com/v1/inference/v1", api_key="ticket")
    with pytest.raises(MagpieError):
        factory.build_provider(gateway_creds())


async def test_factory_sends_opaque_id_only_to_magpie_chat_wire(monkeypatch):
    calls = []
    def capture(request):
        calls.append((request.url, json.loads(request.content)))
        assert request.headers["authorization"] == "Bearer magpie-agentcore"
        return httpx.Response(200, json={"id": "test", "model": "team/claude/model",
            "choices": [{"message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1}})
    async with httpx.AsyncClient(base_url="http://127.0.0.1:3456/v1", transport=httpx.MockTransport(capture), trust_env=False) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        monkeypatch.setattr(factory, "_vendor_extras", Mock(side_effect=AssertionError("must not read vendor env")))
        provider = await factory.build_turn_router(gateway_creds(), user_id="user",
                         profiles=SimpleNamespace(agent_provider_id="old-platform"))
        result = await provider.complete(LLMRequest(model="team/claude/model", messages=[LLMMessage(role="user", content="fixture")], stream=False))
        assert result.content == "ok"
        assert len(calls) == 1
        assert str(calls[0][0]) == "http://127.0.0.1:3456/v1/chat/completions"
        assert calls[0][1]["model"] == "team/claude/model"
        await provider.close()


@pytest.mark.parametrize("status,state", [(401, "auth_required"), (503, "unavailable"), (302, "incompatible")])
async def test_gateway_failures_keep_424_without_retry_or_auth_expiry(monkeypatch, status, state):
    calls = []
    def refuse(request):
        calls.append(request.url)
        return httpx.Response(status, headers={"location": "https://invalid.example"})
    async with httpx.AsyncClient(base_url="http://127.0.0.1:3456/v1", transport=httpx.MockTransport(refuse), follow_redirects=False) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _url: client)
        provider = factory.build_provider(gateway_creds())
        with pytest.raises(MagpieError) as caught:
            await provider.complete(LLMRequest(model="team/claude/model", messages=[LLMMessage(role="user", content="fixture")], stream=False))
        assert caught.value.state == state
        assert caught.value.status_code == 424
        assert not caught.value.retryable
        assert len(calls) == 1
        await provider.close()


def test_proxy_error_envelope_survives_sidecar_hop():
    error = inference_envelope_error(status=424, body=json.dumps({"error": {
        "code": "MAGPIE_UNAVAILABLE", "message": "Magpie 暂时不可用"}}))
    assert isinstance(error, MagpieError)
    assert error.status_code == 424
    assert error.code == "MAGPIE_UNAVAILABLE"


async def test_empty_provider_list_is_owner_scoped_and_hides_platform(monkeypatch):
    service = LlmProviderService(Mock())
    service._users = SimpleNamespace(get_by_id=AsyncMock(return_value=SimpleNamespace(default_assembly_id="saved")))
    service._repo = SimpleNamespace(list_for_user=AsyncMock(return_value=[]))
    monkeypatch.setattr(service, "_encryptor", Mock(return_value=None))
    result = await service.list_providers("user")
    assert result.providers == []
    assert result.default_assembly_id == "saved"
    assert not result.platform_available
    service._repo.list_for_user.assert_awaited_once_with("user")


async def test_nonowned_supplier_mutations_fail_before_decryption(monkeypatch):
    from agentcore.core.errors import NotFoundError

    service = LlmProviderService(Mock())
    service._repo = SimpleNamespace(get=AsyncMock(return_value=None), delete=AsyncMock(return_value=False))
    monkeypatch.setattr(service, "_encryptor", Mock(side_effect=AssertionError("must not decrypt")))
    with pytest.raises(NotFoundError):
        await service.update_provider("user", "id", label="changed", fields_set={"label"})
    with pytest.raises(NotFoundError):
        await service.delete_provider("user", "id")
    with pytest.raises(NotFoundError):
        await service.test_provider("user", "id")
    assert service._repo.get.await_args_list[0].args == ("id",)
    assert all(call.kwargs == {"user_id": "user"} for call in service._repo.get.await_args_list)
    service._repo.delete.assert_awaited_once_with("id", user_id="user")


def test_local_platform_and_extra_routes_refused():
    with pytest.raises(MagpieError):
        factory.build_platform_provider()
    with pytest.raises(MagpieError):
        factory.build_router_around(Mock(), extra_providers={"old": Mock()})
