"""Mixed-origin routing must preserve the selected payer, including cloned workers."""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from agentcore.core.errors import BYOKKeyMissingError, ValidationError
from agentcore.llm import factory, resolve
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.profiles import TurnProfiles

PID = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


@asynccontextmanager
async def session():
    yield "owned-session"


def credentials(source="user", provider_id=PID, model="main"):
    return LLMCredentials(source=source, provider_id=provider_id, default_model=model,
        base_url="http://127.0.0.1:3425/v1" if source == "magpie" else "https://fixture.invalid/v1",
        api_key="magpie-agentcore" if source == "magpie" else "fixture-not-real")


@pytest.mark.parametrize("main_source,worker_marker", [("user", OTHER), ("user", "@magpie"), ("magpie", PID), ("magpie", "@magpie")])
async def test_worker_extra_is_resolved_exactly_and_clone_preserves_route(monkeypatch, main_source, worker_marker):
    monkeypatch.setattr("agentcore.db.base.async_session_factory", session)
    main = credentials(main_source, None if main_source == "magpie" else PID)
    worker = credentials("magpie" if worker_marker == "@magpie" else "user", None if worker_marker == "@magpie" else worker_marker, "opaque/worker")
    exact = AsyncMock(return_value=worker)
    monkeypatch.setattr(resolve, "resolve_selection_credentials", exact)
    profiles = TurnProfiles(model="main", model_overrides={"agent": "opaque/worker"}, agent_provider_id=worker_marker)
    router = await factory.build_turn_router(main, user_id="owner", profiles=profiles)
    route = profiles.route_model_for("agent", turn_provider_id=main.provider_id)
    provider, model = router._route(route)
    assert model == "opaque/worker"
    assert provider.base_url == worker.base_url
    assert router.clone()._route(route)[1] == "opaque/worker"
    expected = resolve.ModelSelection("opaque/worker", "magpie" if worker_marker == "@magpie" else "byok", None if worker_marker == "@magpie" else worker_marker)
    exact.assert_awaited_once_with("owned-session", "owner", expected)
    await router.close()


async def test_missing_worker_fails_before_default_leaf_is_built(monkeypatch):
    monkeypatch.setattr("agentcore.db.base.async_session_factory", session)
    monkeypatch.setattr(resolve, "resolve_selection_credentials", AsyncMock(side_effect=BYOKKeyMissingError("missing")))
    build = Mock(side_effect=AssertionError("must not dispatch on main"))
    monkeypatch.setattr(factory, "build_provider", build)
    with pytest.raises(BYOKKeyMissingError):
        await factory.build_turn_router(credentials(), user_id="owner", profiles=TurnProfiles(model="main", model_overrides={"agent": "worker"}, agent_provider_id=OTHER))
    build.assert_not_called()


async def test_background_fallback_keeps_byok_identity_and_fails_when_deleted(monkeypatch):
    from agentcore.llm.model_profiles import LlmModelProfileService

    selected = resolve.ModelSelection("opaque/main", "byok", PID)
    monkeypatch.setattr(LlmModelProfileService, "expand_for_conversation_id", AsyncMock(return_value=SimpleNamespace(main=selected)))
    owned = AsyncMock(return_value=credentials(model="opaque/main"))
    monkeypatch.setattr(resolve, "resolve_provider_credentials", owned)
    cfg = await resolve.resolve_background_user_fallback(None, "owner", conversation_id="conversation")
    assert (cfg.model, cfg.source, cfg.provider_id) == ("opaque/main", "byok", PID)
    owned.return_value = None
    with pytest.raises(BYOKKeyMissingError):
        await resolve.resolve_background_user_fallback(None, "owner", conversation_id="conversation")


@pytest.mark.parametrize("slot", [resolve.ModelSelection("m", "platform"), resolve.ModelSelection("m", "byok"), resolve.ModelSelection("", "byok", PID)])
async def test_incomplete_or_platform_selection_never_loads_any_provider(monkeypatch, slot):
    load = AsyncMock(side_effect=AssertionError("must not load"))
    monkeypatch.setattr(resolve, "resolve_provider_credentials", load)
    with pytest.raises(ValidationError):
        await resolve.resolve_selection_credentials(None, "owner", slot)
    load.assert_not_called()


async def test_opaque_magpie_id_cannot_be_interpreted_as_registered_supplier(monkeypatch):
    monkeypatch.setattr("agentcore.db.base.async_session_factory", session)
    main = credentials("magpie", None, f"{PID}/opaque-main")
    monkeypatch.setattr(resolve, "resolve_selection_credentials", AsyncMock(return_value=credentials(model="worker")))
    router = await factory.build_turn_router(main, user_id="owner", profiles=TurnProfiles(model=main.default_model, model_overrides={"agent": "worker"}, agent_provider_id=PID))
    selected, model = router._route(main.default_model)
    assert selected.name == "magpie"
    assert model == main.default_model
    await router.close()
