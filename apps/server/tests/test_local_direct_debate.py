"""Local orchestration preserves explicit model origins; no live inference."""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from agentcore.core.errors import BYOKKeyMissingError, ValidationError
from agentcore.llm import factory, resolve
from agentcore.llm.catalog import ModelCatalog, ModelCatalogCurrent, ModelCatalogEntry
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.model_selection import select_turn_profiles
from agentcore.llm.profiles import TurnProfiles
from agentcore.runtime.debate import models
from agentcore.runtime.debate.types import DebateConfig, DebateForm, DebateSide
from agentcore.runtime.delegate.task_models import (
    ensure_delegate_route_extras,
    prepare_task_model_fields,
)

PID = "11111111-1111-4111-8111-111111111111"


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


@asynccontextmanager
async def session():
    yield "owned-session"


def creds(origin="byok"):
    return LLMCredentials(
        source="user" if origin == "byok" else "magpie",
        provider_id=PID if origin == "byok" else None,
        default_model="same/model",
        base_url="https://fixture.invalid/v1" if origin == "byok" else "http://127.0.0.1:3425/v1",
        api_key="fixture-not-real" if origin == "byok" else "magpie-agentcore",
    )


def catalog():
    return ModelCatalog(
        current=ModelCatalogCurrent(id="same/model", origin="magpie"),
        byok_configured=True,
        models=[
            ModelCatalogEntry(id="same/model", origin="magpie", display_name="Magpie", vendor="", available=True),
            ModelCatalogEntry(id="same/model", origin="byok", provider_id=PID, display_name="Direct", vendor="", available=True),
        ],
    )


async def test_selected_byok_main_remains_moderator_with_duplicate_raw_id():
    cfg = DebateConfig(motion="m", form=DebateForm.DEBATE, sides=[
        DebateSide(key="a", name="a", stance="for"),
        DebateSide(key="b", name="b", stance="against"),
    ])
    error = await models.prepare_debate_model_plan(
        cfg, user_id="owner", turn_model="same/model", turn_origin="byok",
        turn_provider_id=PID, catalog=catalog(),
    )
    assert error == ""
    assert (cfg.moderator_origin, cfg.moderator_provider_id) == ("byok", PID)
    assert cfg.moderator_route == f"@byok/{PID}/same/model"


async def test_turn_profiles_keep_main_identity_for_production_debate(monkeypatch):
    from agentcore.llm.model_profiles import LlmModelProfileService

    monkeypatch.setattr(LlmModelProfileService, "expand_for_conversation", AsyncMock(return_value=SimpleNamespace(
        main=resolve.ModelSelection("same/model", "byok", PID), worker=None,
        reasoning_effort=None, context_budget=None,
    )))
    profiles = await select_turn_profiles(None, SimpleNamespace(), "owner", creds())
    assert (profiles.main_origin, profiles.main_provider_id) == ("byok", PID)
    assert TurnProfiles(model="legacy").main_origin is None


@pytest.mark.parametrize("origin", ["byok", "magpie"])
async def test_delegate_and_debate_extras_route_exact_origin(monkeypatch, origin):
    monkeypatch.setattr("agentcore.db.base.async_session_factory", session)
    exact = AsyncMock(return_value=creds(origin))
    monkeypatch.setattr(resolve, "resolve_selection_credentials", exact)
    router = factory.build_router(creds("magpie" if origin == "byok" else "byok"))
    ident = models.ModelIdentity("same/model", origin, PID if origin == "byok" else "")
    items = [{"model": ident.ref()}]
    errors, identities = await prepare_task_model_fields(items, user_id="owner", catalog=catalog())
    assert errors == []
    await ensure_delegate_route_extras(router, identities, user_id="owner")
    provider, raw = router._route(items[0]["model"])
    assert provider.name == ("user" if origin == "byok" else "magpie")
    assert raw == "same/model"
    exact.assert_awaited_once_with("owned-session", "owner", resolve.ModelSelection("same/model", origin, PID if origin == "byok" else None))
    assert router.clone()._route(items[0]["model"])[1] == raw
    await router.close()


async def test_deleted_explicit_debate_provider_never_uses_default(monkeypatch):
    monkeypatch.setattr("agentcore.db.base.async_session_factory", session)
    monkeypatch.setattr(resolve, "resolve_selection_credentials", AsyncMock(side_effect=BYOKKeyMissingError("deleted")))
    router = factory.build_router(creds("magpie"))
    with pytest.raises(BYOKKeyMissingError):
        await models.ensure_debate_route_extras(router, [models.ModelIdentity("m", "byok", PID)], user_id="owner")
    with pytest.raises(ValidationError):
        router._route(f"@byok/{PID}/m")
    await router.close()


async def test_local_debate_never_registers_platform():
    router = factory.build_router(creds("magpie"))
    with pytest.raises(ValidationError):
        await models.ensure_debate_route_extras(router, [models.ModelIdentity("m", "platform")], user_id="owner")
    await router.close()


def test_byok_route_pricing_strips_only_explicit_namespace():
    assert models.priced_model_from_route(f"@byok/{PID}/team/opaque") == "team/opaque"
    assert models.priced_model_from_route(f"{PID}/opaque") == f"{PID}/opaque"
