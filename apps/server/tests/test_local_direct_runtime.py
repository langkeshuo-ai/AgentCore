"""Local BYOK uses the selected owner's credentials, not a gateway or platform fallback."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from agentcore.core.errors import BYOKKeyMissingError
from agentcore.llm import factory, resolve
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.magpie import MagpieError
from agentcore.llm.provider.protocol import LLMMessage, LLMRequest
from agentcore.llm.provider_service import LlmProviderService
from agentcore.security.keys import KeyEncryptor

PID = "11111111-1111-4111-8111-111111111111"
MODEL = "team/custom-model"


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


@pytest.fixture
def creds():
    return LLMCredentials(api_key="fixture-key-not-real", base_url="https://fixture.invalid/v1",
                          default_model=MODEL, source="user", provider_id=PID, vendor_id="custom")


@pytest.fixture
def row(monkeypatch):
    enc = KeyEncryptor("42" * 32)
    monkeypatch.setattr(resolve, "_encryptor", lambda: enc)
    row = SimpleNamespace(id=PID, label="Fixture", base_url="https://fixture.invalid/v1",
                          vendor_id="custom", api_key_enc=enc.encrypt(b"fixture-key-not-real"))
    return row


async def test_resolve_explicit_owner_provider_without_magpie(monkeypatch, row):
    load = AsyncMock(return_value=row)
    monkeypatch.setattr(resolve, "_load_provider", load)
    result = await resolve.resolve_provider_credentials(None, "owner", PID)
    load.assert_awaited_once_with(None, "owner", PID)
    assert result.provider_id == PID
    assert result.api_key == "fixture-key-not-real"
    assert result.source == "user"


async def test_missing_selected_provider_never_uses_another(monkeypatch):
    load = AsyncMock(return_value=None)
    monkeypatch.setattr(resolve, "_load_provider", load)
    monkeypatch.setattr(resolve, "_default_chat_provider_row", AsyncMock(side_effect=AssertionError("fallback")))
    assert await resolve.resolve_user_llm_credentials(None, "owner", provider_id=PID) is None
    load.assert_awaited_once_with(None, "owner", PID)


async def test_local_default_credentials_follow_selection_origin(monkeypatch, creds):
    monkeypatch.setattr(resolve, "resolve_account_default_model", AsyncMock(return_value=resolve.ModelSelection(MODEL, "byok", PID)))
    owned = AsyncMock(return_value=creds)
    monkeypatch.setattr(resolve, "resolve_provider_credentials", owned)
    result = await resolve.resolve_user_llm_credentials(None, "owner")
    assert result == creds
    owned.assert_awaited_once_with(None, "owner", PID)


async def test_admission_uses_exact_owned_provider_and_model(monkeypatch, creds):
    from agentcore.billing import gate
    from agentcore.db.repositories import UserRepository
    user = SimpleNamespace(user_id="owner", status="active")
    monkeypatch.setattr(UserRepository, "get_by_id", AsyncMock(return_value=user))
    owned = AsyncMock(return_value=creds)
    monkeypatch.setattr(gate, "resolve_user_llm_credentials", owned)
    monkeypatch.setattr(gate, "enforce_quota", AsyncMock(side_effect=AssertionError("platform quota")))
    result = await gate.preflight_resolved_llm_credentials(session=None, user=user, cost_repo=None,
        byok_missing_message="missing", selection=resolve.ModelSelection(MODEL, "byok", PID))
    assert result.source == "user"
    assert result.provider_id == PID
    assert result.default_model == MODEL
    owned.assert_awaited_once_with(None, "owner", provider_id=PID)


async def test_admission_missing_selected_key_fails_without_retry(monkeypatch):
    from agentcore.billing import gate
    from agentcore.db.repositories import UserRepository
    user = SimpleNamespace(user_id="owner", status="active")
    monkeypatch.setattr(UserRepository, "get_by_id", AsyncMock(return_value=user))
    owned = AsyncMock(return_value=None)
    monkeypatch.setattr(gate, "resolve_user_llm_credentials", owned)
    with pytest.raises(BYOKKeyMissingError):
        await gate.preflight_llm_credentials(session=None, user=user, cost_repo=None,
            byok_missing_message="missing", model_origin="byok", provider_id=PID, model=MODEL)
    owned.assert_awaited_once_with(None, "owner", provider_id=PID)


@pytest.mark.parametrize("policy", ["strict_local", "invalid-policy"])
def test_strict_or_unknown_policy_blocks_direct_even_loopback(monkeypatch, creds, policy):
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", policy)
    for url in ("https://fixture.invalid/v1", "http://127.0.0.1:19999/v1"):
        with pytest.raises(MagpieError):
            factory.build_provider(replace(creds, base_url=url))


async def test_strict_local_policy_blocks_remote_byok_profile(monkeypatch, creds, row):
    from agentcore.core.errors import ModelSelectionError
    from agentcore.llm import model_profiles

    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "strict_local")
    monkeypatch.setattr(resolve, "_load_provider", AsyncMock(return_value=row))
    monkeypatch.setattr(resolve, "_decrypt_provider", lambda _row, _uid: creds)
    slot = model_profiles.ProfileSlot(origin="byok", model=MODEL, provider_id=PID)
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "owner", slot)
    assert caught.value.field == "origin"
    assert caught.value.reason == "policy_blocked"
    assert caught.value.provider_id == PID
    assert caught.value.model == MODEL


def test_factory_direct_retains_identity_and_dispatch_not_gateway(creds):
    provider = factory.build_provider(creds)
    leaf = provider._inner if hasattr(provider, "_inner") else provider
    # CallFence forwards attributes; protocol dispatcher keeps the selected source.
    assert provider.base_url == creds.base_url
    assert provider.name == "user"
    assert not leaf._openai._gateway_owned
    clone = provider.clone()
    assert clone.base_url == creds.base_url


async def test_direct_complete_calls_only_selected_endpoint(monkeypatch, creds):
    from agentcore.llm.provider import openai_compatible
    calls = []
    def capture(request):
        calls.append(request)
        assert request.url.host == "fixture.invalid"
        assert request.headers["authorization"] == "Bearer fixture-key-not-real"
        return httpx.Response(200, json={"id": "fixture", "model": MODEL,
            "choices": [{"message": {"role": "assistant", "content": "fixture-ok"}, "finish_reason": "stop"}]})
    async with httpx.AsyncClient(base_url=creds.base_url, transport=httpx.MockTransport(capture)) as client:
        monkeypatch.setattr(openai_compatible, "acquire_llm_http_client", lambda _: client)
        provider = factory.build_provider(creds)
        result = await provider.complete(LLMRequest(model=MODEL, messages=[LLMMessage(role="user", content="fixture")], stream=False))
        assert result.content == "fixture-ok"
        assert len(calls) == 1
        assert calls[0].url.path == "/v1/chat/completions"
        await provider.close()


@pytest.mark.parametrize("vendor,model,kind", [("openai", "gpt-fixture", "OpenAIResponsesProvider"), ("opencode_go", "claude-fixture", "AnthropicMessagesProvider")])
async def test_direct_vendor_dispatch_and_clone_keep_provider_id(creds, vendor, model, kind):
    provider = factory.build_provider(replace(creds, vendor_id=vendor))
    leaf = provider._inner if hasattr(provider, "_inner") else provider
    chosen = leaf._leaf(model)
    assert type(chosen).__name__ == kind
    assert chosen.clone().base_url == creds.base_url
    await provider.close()


async def test_deleted_provider_does_not_retarget_profiles(monkeypatch):
    service = LlmProviderService(Mock())
    service._repo = SimpleNamespace(delete=AsyncMock(return_value=True), first_for_user=AsyncMock(side_effect=AssertionError("retarget")))
    service._profiles = SimpleNamespace(retarget_main_provider=AsyncMock(side_effect=AssertionError("retarget")), clear_provider_refs=AsyncMock(side_effect=AssertionError("clear worker")))
    monkeypatch.setattr("agentcore.llm.provider_service.invalidate_allowance", Mock())
    await service.delete_provider("owner", PID)
    service._repo.delete.assert_awaited_once_with(PID, user_id="owner")


async def test_local_provider_list_masks_owned_encrypted_key(monkeypatch, row):
    from datetime import UTC, datetime
    row.status = "pending"
    row.supports_tools = None
    row.created_at = row.updated_at = datetime.now(UTC)
    service = LlmProviderService(Mock())
    service._repo = SimpleNamespace(list_for_user=AsyncMock(return_value=[row]))
    service._users = SimpleNamespace(get_by_id=AsyncMock(return_value=SimpleNamespace(default_assembly_id="saved")))
    monkeypatch.setattr(service, "_encryptor", lambda: KeyEncryptor("42" * 32))
    result = await service.list_providers("owner")
    assert len(result.providers) == 1
    assert result.providers[0].masked_key
    assert result.providers[0].masked_key != "fixture-key-not-real"
    assert not result.platform_available
    assert result.platform_model is None
    service._repo.list_for_user.assert_awaited_once_with("owner")


@pytest.mark.parametrize("purpose", ["title", "compaction", "file.rewrite", "chat"])
async def test_local_model_config_follows_byok_main_without_platform(monkeypatch, creds, purpose):
    from agentcore.llm import model_selection
    from agentcore.llm.model_profiles import LlmModelProfileService
    expanded = SimpleNamespace(main=resolve.ModelSelection(MODEL, "byok", PID))
    monkeypatch.setattr(LlmModelProfileService, "expand_for_conversation_id", AsyncMock(return_value=expanded))
    monkeypatch.setattr(resolve, "resolve_provider_credentials", AsyncMock(return_value=creds))
    monkeypatch.setattr(model_selection, "_platform_model_config", Mock(side_effect=AssertionError("platform")))
    result = await model_selection.select_model_config(None, "owner", purpose, conversation_id="conversation")
    assert (result.model, result.source, result.provider_id) == (MODEL, "byok", PID)


async def test_local_proxy_parses_explicit_byok_ref_without_treating_as_magpie():
    from agentcore.api.routes.inference.proxy import _explicit_selection_from_requested
    result = _explicit_selection_from_requested(f"@byok/{PID}/{MODEL}")
    assert (result.model, result.origin, result.provider_id) == (MODEL, "byok", PID)
    # Internal worker routing uses the provider UUID, never vendor-name guessing.
    result = _explicit_selection_from_requested(f"{PID}/{MODEL}")
    assert (result.model, result.origin, result.provider_id) == (MODEL, "byok", PID)


async def test_local_proxy_bare_mention_is_not_guessed_as_magpie():
    from agentcore.api.routes.inference.proxy import _explicit_selection_from_requested
    assert _explicit_selection_from_requested("deepseek-chat") is None
    assert _explicit_selection_from_requested(MODEL) is None


async def test_local_proxy_bare_byok_model_uses_account_default(monkeypatch):
    from agentcore.api.routes.inference import proxy
    user = SimpleNamespace(user_id="owner", status="active")
    monkeypatch.setattr(
        resolve,
        "resolve_account_default_model",
        AsyncMock(return_value=resolve.ModelSelection(MODEL, "byok", PID)),
    )
    monkeypatch.setattr(
        proxy,
        "preflight_llm_credentials",
        AsyncMock(
            return_value=LLMCredentials(
                api_key="fixture-key-not-real",
                base_url="https://fixture.invalid/v1",
                default_model=MODEL,
                source="user",
                provider_id=PID,
                vendor_id="custom",
            )
        ),
    )
    cfg = await proxy._resolve_inference_credentials(
        object(), None, user, requested_model=MODEL
    )
    assert (cfg.model, cfg.source, cfg.provider_id) == (MODEL, "byok", PID)


async def test_local_proxy_explicit_byok_loads_enabled_refs(monkeypatch):
    from agentcore.api.routes.inference import proxy
    from agentcore.db.repositories import UserRepository
    user = SimpleNamespace(user_id="owner", status="active")
    enabled = (f"@byok/{PID}/{MODEL}",)
    monkeypatch.setattr(
        UserRepository, "enabled_model_refs", AsyncMock(return_value=enabled)
    )
    validate = AsyncMock(return_value=True)
    monkeypatch.setattr("agentcore.llm.catalog.validate_model_choice", validate)
    monkeypatch.setattr(
        proxy,
        "preflight_llm_credentials",
        AsyncMock(
            return_value=LLMCredentials(
                api_key="fixture-key-not-real",
                base_url="https://fixture.invalid/v1",
                default_model=MODEL,
                source="user",
                provider_id=PID,
                vendor_id="custom",
            )
        ),
    )
    cfg = await proxy._resolve_inference_credentials(
        object(), None, user, requested_model=f"@byok/{PID}/{MODEL}"
    )
    assert (cfg.model, cfg.source, cfg.provider_id) == (MODEL, "byok", PID)
    validate.assert_awaited_once()
    assert validate.await_args.kwargs["enabled_refs"] == enabled


@pytest.mark.parametrize(
    "conversation_id,role,main,worker,want",
    [
        ("conversation", None, resolve.ModelSelection(MODEL, "byok", PID), None,
         (MODEL, "byok", PID)),
        ("conversation", "member", resolve.ModelSelection(MODEL, "byok", PID),
         resolve.ModelSelection(MODEL, "byok", "22222222-2222-4222-8222-222222222222"),
         (MODEL, "byok", "22222222-2222-4222-8222-222222222222")),
        ("conversation", None, resolve.ModelSelection("opaque/team/model", "magpie"), None,
         ("opaque/team/model", "magpie", None)),
        ("conversation", "member", resolve.ModelSelection("opaque/team/model", "magpie"),
         resolve.ModelSelection(MODEL, "byok", PID), (MODEL, "byok", PID)),
        (None, None, resolve.ModelSelection(MODEL, "byok", PID), None,
         (MODEL, "byok", PID)),
    ],
)
async def test_local_mint_echo_keeps_target_slot_identity(
    monkeypatch, conversation_id, role, main, worker, want
):
    """A bare mint echo must not replace the selected payer with Magpie."""
    from agentcore.api.routes.inference import proxy, token
    from agentcore.db.repositories import ConversationRepository

    conv = SimpleNamespace(id="conversation")
    monkeypatch.setattr(ConversationRepository, "get_by_id", AsyncMock(return_value=conv))
    selection = AsyncMock(return_value=main)
    monkeypatch.setattr(token, "resolve_conversation_model_selection", selection)
    monkeypatch.setattr(proxy, "resolve_conversation_model_selection", selection)
    monkeypatch.setattr(resolve, "resolve_account_default_model", AsyncMock(return_value=main))
    monkeypatch.setattr(resolve, "resolve_account_worker_selection", AsyncMock(return_value=worker))

    async def owned_credentials(**kw):
        return LLMCredentials(
            api_key="synthetic-only", base_url="https://fixture.invalid/v1",
            default_model=kw["model"], provider_id=kw["provider_id"],
            source="magpie" if kw["model_origin"] == "magpie" else "user",
        )

    monkeypatch.setattr(proxy, "preflight_llm_credentials", owned_credentials)
    # Catalog discovery is external; assert the actual resolved identity below,
    # not whether the catalog double was called.
    monkeypatch.setattr("agentcore.llm.catalog.validate_model_choice",
                        AsyncMock(return_value=True))
    echoed = await token._resolve_mint_model(None, "owner", conversation_id=conversation_id)
    cfg = await proxy._resolve_inference_credentials(
        None, None, SimpleNamespace(user_id="owner"),
        conversation_id=conversation_id, cost_role=role, requested_model=echoed,
    )
    assert (cfg.model, cfg.source, cfg.provider_id) == want


async def test_local_proxy_explicit_magpie_keeps_opaque_id():
    from agentcore.api.routes.inference.proxy import _explicit_selection_from_requested

    selected = _explicit_selection_from_requested("@magpie/opaque/team/model")
    assert (selected.model, selected.origin, selected.provider_id) == (
        "opaque/team/model", "magpie", None
    )


@pytest.mark.parametrize("requested", ["@byok/missing", "@unknown/model", "@platform/model"])
def test_local_proxy_invalid_exact_identity_does_not_fallback(requested):
    from agentcore.api.routes.inference.proxy import _explicit_selection_from_requested
    from agentcore.core.errors import ValidationError

    with pytest.raises(ValidationError):
        _explicit_selection_from_requested(requested)


async def test_cross_origin_worker_uses_magpie_route_marker(monkeypatch, creds):
    from agentcore.llm.model_profiles import LlmModelProfileService
    from agentcore.llm.model_selection import select_turn_profiles
    expanded = SimpleNamespace(main=resolve.ModelSelection(MODEL, "byok", PID),
        worker=resolve.ModelSelection("opaque/worker", "magpie"), reasoning_effort=None, context_budget=None)
    monkeypatch.setattr(LlmModelProfileService, "expand_for_conversation", AsyncMock(return_value=expanded))
    profiles = await select_turn_profiles(None, None, "owner", creds)
    assert profiles.agent_provider_id == "@magpie"
    assert profiles.route_model_for("agent", turn_provider_id=PID) == "@magpie/opaque/worker"
