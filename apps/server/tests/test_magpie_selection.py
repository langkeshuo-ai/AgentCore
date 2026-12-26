"""Local Magpie identity at the real selection, admission and serialization seams."""

from __future__ import annotations

from dataclasses import asdict
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from agentcore.core.errors import AuthenticationError, LLMAuthError, ValidationError
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.model_ref import format_model_ref, parse_model_input

OPAQUE = "team/route/model"


@pytest.fixture
def local(monkeypatch):
    from agentcore.db.repositories import UserLlmProviderRepository

    monkeypatch.setenv("AGENTCORE_ENV", "local")
    # These are Magpie-only accounts. Mixed local catalogs also read owned rows.
    monkeypatch.setattr(UserLlmProviderRepository, "list_for_user", AsyncMock(return_value=[]))
    monkeypatch.setattr(UserLlmProviderRepository, "first_for_user", AsyncMock(return_value=None))
    rows = [
        {
            "id": OPAQUE,
            "display_name": "Gateway chat",
            "owned_by": "gateway",
            "reasoning": True,
            "context_window": 64000,
            "modalities": ["text", "image"],
            "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}],
        },
        {"id": "gpt-vision-tools-guessed", "kind": "chat"},
        {"id": "images/only", "kind": "image"},
        {"id": "future/unknown", "kind": "future"},
    ]

    async def require_model(model=None):
        from agentcore.llm.magpie import MagpieConnection

        return await MagpieConnection.require_model(connection, model)

    async def credentials(model):
        return LLMCredentials(
            api_key="application-test",
            base_url="http://127.0.0.1:3425/v1",
            default_model=await require_model(model),
            source="magpie",
            vendor_id="magpie",
        )

    connection = SimpleNamespace(
        models=AsyncMock(return_value=rows), require_model=require_model, credentials=credentials
    )
    monkeypatch.setattr("agentcore.llm.magpie.magpie_connection", connection)
    return connection, rows


@pytest.fixture
def account(monkeypatch):
    from agentcore.db.repositories import LlmModelProfileRepository, UserRepository

    row = SimpleNamespace(
        id="p1",
        name="Personal",
        kind="user",
        recipe=None,
        main_origin="magpie",
        main_model=OPAQUE,
        main_provider_id=None,
        worker_origin=None,
        worker_model=None,
        worker_provider_id=None,
        reasoning_effort=None,
        context_budget=None,
    )
    user = SimpleNamespace(user_id="u1", status="active", default_assembly_id="p1")
    monkeypatch.setattr(UserRepository, "get_by_id", AsyncMock(return_value=user))
    monkeypatch.setattr(LlmModelProfileRepository, "get", AsyncMock(return_value=row))
    return user, row


def test_magpie_ref_and_debate_roundtrip_keeps_opaque_id(local):
    from agentcore.runtime.costing import resolve_run_models
    from agentcore.runtime.debate.models import (
        ModelIdentity,
        identity_from_route_key,
        priced_model_from_route,
    )

    assert format_model_ref("magpie", OPAQUE) == "@magpie/team/route/model"
    parsed = parse_model_input("@magpie/team/route/model")
    assert (parsed.kind, parsed.origin, parsed.model, parsed.provider_id) == (
        "ref",
        "magpie",
        OPAQUE,
        "",
    )
    ident = ModelIdentity(model=OPAQUE, origin="magpie").normalized()
    assert ident.route_key() == f"@magpie/{OPAQUE}"  # Internal route disambiguates the source.
    assert ident.ref() == "@magpie/team/route/model"
    assert identity_from_route_key(ident.route_key()) == ident
    assert priced_model_from_route(ident.route_key()) == OPAQUE
    assert priced_model_from_route(OPAQUE) == OPAQUE
    assert resolve_run_models(None, OPAQUE, cost_role="arena") == (OPAQUE, OPAQUE)


def test_magpie_slot_schema_rejects_provider_id(local):
    from pydantic import ValidationError as SchemaError

    from agentcore.api.schemas.conversations import ConversationModelOverride
    from agentcore.api.schemas.llm_model_profiles import ModelProfileSlot

    slot = ModelProfileSlot(origin="magpie", model=OPAQUE)
    assert ConversationModelOverride(main=slot).model_dump()["main"] == {
        "origin": "magpie",
        "model": OPAQUE,
        "provider_id": None,
    }
    with pytest.raises(SchemaError):
        ModelProfileSlot(origin="magpie", model=OPAQUE, provider_id="old-provider")


async def test_live_catalog_only_chat_and_advertised_capabilities(local, account):
    from agentcore.api.schemas.model_catalog import ModelCatalogCurrent, ModelCatalogItem
    from agentcore.llm.catalog import resolve_model_catalog, validate_model_choice

    catalog = await resolve_model_catalog(None, "u1")
    assert [(m.id, m.origin, m.provider_id) for m in catalog.models] == [
        (OPAQUE, "magpie", None),
        ("gpt-vision-tools-guessed", "magpie", None),
    ]
    assert catalog.models[0].capabilities == ["reasoning", "vision"]
    assert catalog.models[0].context_length == 64000
    assert catalog.models[0].price is None
    assert catalog.models[1].capabilities == []
    assert catalog.models[0].reasoning_effort.options == ("low", "high")
    assert (
        ModelCatalogCurrent(**asdict(catalog.current), ref=catalog.current.ref).origin == "magpie"
    )
    assert (
        ModelCatalogItem(**asdict(catalog.models[0]), ref=catalog.models[0].ref).origin == "magpie"
    )
    assert await validate_model_choice(None, "u1", OPAQUE, "magpie")
    assert not await validate_model_choice(None, "u1", OPAQUE, "magpie", "old-provider")
    assert not await validate_model_choice(None, "u1", "images/only", "magpie")
    assert not await validate_model_choice(None, "u1", OPAQUE, "platform")


async def test_validate_magpie_choice_returns_false_when_offline(local, monkeypatch):
    from agentcore.llm.catalog import validate_model_choice
    from agentcore.llm.magpie import MagpieError

    async def _offline():
        raise MagpieError("offline")

    monkeypatch.setattr("agentcore.llm.magpie.magpie_connection.models", _offline)
    assert await validate_model_choice(None, "u1", OPAQUE, "magpie") is False


@pytest.mark.parametrize("old_origin", ["platform", "byok"])
async def test_old_profile_unselected_and_refused_without_rewriting(
    local, account, old_origin, monkeypatch
):
    from agentcore.llm.model_profiles import LlmModelProfileService

    _, row = account
    row.main_origin = old_origin
    before = vars(row).copy()
    service = LlmModelProfileService(None)
    monkeypatch.setattr(service, "_skill_maps", AsyncMock(return_value={}))
    view = await service.get_profile("u1", "p1")
    assert view.main is None
    with pytest.raises(ValidationError, match="选择|Magpie"):
        await service.expand("u1", "p1")
    assert vars(row) == before


async def test_new_override_can_replace_legacy_profile(local, account):
    from agentcore.llm.model_profiles import LlmModelProfileService

    _, row = account
    row.main_origin = "platform"
    conv = SimpleNamespace(
        assembly_id="p1",
        model_override={"main": {"origin": "magpie", "model": OPAQUE, "provider_id": None}},
    )
    expanded = await LlmModelProfileService(None).expand_for_conversation("u1", conv)
    assert (expanded.main.model, expanded.main.origin, expanded.main.provider_id) == (
        OPAQUE,
        "magpie",
        None,
    )
    assert row.main_origin == "platform"


async def test_local_admission_checks_identity_without_platform_or_byok(
    local, account, monkeypatch
):
    from agentcore.billing import gate
    from agentcore.db.repositories import UserRepository
    from agentcore.llm.resolve import ModelSelection

    user, _ = account
    monkeypatch.setattr(
        gate, "enforce_quota", AsyncMock(side_effect=AssertionError("platform quota"))
    )
    monkeypatch.setattr(
        gate, "resolve_user_llm_credentials", AsyncMock(side_effect=AssertionError("BYOK decrypt"))
    )
    creds = await gate.preflight_resolved_llm_credentials(
        session=None,
        user=user,
        cost_repo=None,
        byok_missing_message="missing",
        selection=ModelSelection(OPAQUE, "magpie"),
    )
    assert (creds.source, creds.vendor_id, creds.default_model) == ("magpie", "magpie", OPAQUE)
    for origin in ("platform", "byok"):
        with pytest.raises(ValidationError):
            await gate.preflight_llm_credentials(
                session=None,
                user=user,
                cost_repo=None,
                byok_missing_message="missing",
                model_origin=origin,
            )
    monkeypatch.setattr(UserRepository, "get_by_id", AsyncMock(return_value=None))
    with pytest.raises(AuthenticationError):
        await gate.preflight_llm_credentials(
            session=None,
            user=user,
            cost_repo=None,
            byok_missing_message="missing",
            model_origin="magpie",
        )


@pytest.mark.parametrize("purpose", ["chat", "title", "compaction", "file.rewrite"])
async def test_all_scenarios_and_converters_preserve_magpie(local, account, monkeypatch, purpose):
    from agentcore.api.routes.inference.proxy import _credentials_from_config
    from agentcore.billing.gate import _creds_from_cfg
    from agentcore.llm import resolve

    monkeypatch.setattr(
        resolve, "platform_llm_credentials", lambda *a, **kw: pytest.fail("platform fallback")
    )
    cfg = await resolve.resolve_model_config(None, "u1", purpose)
    assert (cfg.model, cfg.source, cfg.provider_id) == (OPAQUE, "magpie", None)
    for creds in (
        _creds_from_cfg(cfg),
        _credentials_from_config(cfg, conversation_id="c1", trace_id=None),
        await resolve.resolve_credentials(None, "u1"),
    ):
        assert (creds.source, creds.vendor_id, creds.default_model) == ("magpie", "magpie", OPAQUE)
    fallback = await resolve.resolve_background_user_fallback(None, "u1", purpose)
    assert fallback.source == "magpie"


@pytest.mark.parametrize("requested", [OPAQUE, "@magpie/team/route/model"])
async def test_inference_proxy_does_not_split_slashes(local, account, monkeypatch, requested):
    from agentcore.api.routes.inference.proxy import _resolve_inference_credentials
    from agentcore.billing import gate

    user, _ = account
    monkeypatch.setattr(gate, "enforce_quota", AsyncMock(side_effect=AssertionError("quota")))
    cfg = await _resolve_inference_credentials(None, None, user, requested_model=requested)
    assert (cfg.model, cfg.source, cfg.provider_id) == (OPAQUE, "magpie", None)


async def test_background_auth_failure_never_falls_back(local, account, monkeypatch):
    from agentcore.billing import gate

    monkeypatch.setattr(
        gate,
        "resolve_and_gate_background_user_fallback",
        AsyncMock(side_effect=AssertionError("fallback")),
    )
    resolved = await gate.resolve_and_gate_background(None, "u1")
    seen = []

    async def runner(credentials):
        seen.append((credentials.source, credentials.default_model))
        raise LLMAuthError("gateway rejected", provider_name="magpie", credential_source="magpie")

    result = await gate._invoke_background_runner(
        "u1", purpose="title", runner=runner, resolved=resolved
    )
    assert result.reason == gate.BackgroundSkipReason.AUTH_REJECTED
    assert seen == [("magpie", OPAQUE)]


def test_magpie_per_call_ledger_retains_source_and_never_invents_price(local):
    from agentcore.billing.ledger_call import assemble_ledger_call
    from agentcore.core.log_context import log_context
    from agentcore.llm.pricing import calculate_cost, resolve_credential_source
    from agentcore.llm.provider.protocol import TokenUsage

    usage = TokenUsage(input_tokens=100, output_tokens=10)
    for model in (OPAQUE, "glm-5.2", "doubao/opaque/chat"):
        with log_context(credential_source="magpie"):
            assert resolve_credential_source(model=model) == "magpie"
            assert calculate_cost(model, usage).credential_source == "magpie"
            call = assemble_ledger_call(model=model, usage=usage, credential_source="magpie")
            assert call.cost["credential_source"] == "magpie"
            assert call.cost_total_nano == 0
            assert call.cost_estimated_nano == 0
            assert call.model == model


async def test_magpie_call_quota_does_not_open_platform_pool(local, monkeypatch):
    from agentcore.billing import call_quota
    from agentcore.core.log_context import log_context

    monkeypatch.setattr(
        call_quota, "telemetry_session_factory", lambda: pytest.fail("platform quota DB")
    )
    with log_context(user_id="u1"):
        await call_quota.enforce_call_quota(provider_name="magpie", model=OPAQUE)


def test_magpie_picker_default_on_and_hidden_opt_out(local):
    from agentcore.llm.model_visibility import normalize_hidden_model_refs, picker_ref_enabled

    ref = "@magpie/team/route/model"
    assert picker_ref_enabled(ref, "magpie")
    assert normalize_hidden_model_refs([ref]) == [ref]
    assert not picker_ref_enabled(ref, "magpie", hidden_refs=[ref])


def test_local_turn_selection_without_credentials_never_uses_platform(local):
    from agentcore.llm.model_selection import select_turn_model

    with pytest.raises(ValidationError):
        select_turn_model(None)


async def test_local_selection_requires_explicit_or_unique_chat(local, account):
    from agentcore.core.errors import ModelSelectionError
    from agentcore.llm.model_profiles import LlmModelProfileService

    user, _ = account
    user.default_assembly_id = None
    service = LlmModelProfileService(None)
    with pytest.raises(ModelSelectionError) as caught:
        await service.expand("u1", None)
    assert (caught.value.field, caught.value.reason) == ("model", "empty")
    _, rows = local
    rows[:] = rows[:1]
    expanded = await service.expand("u1", None)
    assert expanded.main.model == OPAQUE
    assert expanded.main.origin == "magpie"


async def test_worker_slot_and_proxy_role_keep_magpie(local, account):
    from agentcore.api.routes.inference.proxy import _resolve_inference_credentials
    from agentcore.llm.model_selection import select_turn_profiles

    user, row = account
    row.worker_origin = "magpie"
    row.worker_model = "gpt-vision-tools-guessed"
    profiles = await select_turn_profiles(None, SimpleNamespace(assembly_id="p1"), "u1")
    assert profiles.model == OPAQUE
    assert profiles.model_overrides == {"agent": row.worker_model}
    assert profiles.agent_provider_id is None
    cfg = await _resolve_inference_credentials(None, None, user, cost_role="member")
    assert (cfg.model, cfg.source, cfg.provider_id) == (row.worker_model, "magpie", None)


async def test_local_new_profile_has_no_old_default(local, account, monkeypatch):
    from agentcore.llm.model_profiles import LlmModelProfileService

    service = LlmModelProfileService(None)
    captured = {}

    async def create(**kwargs):
        captured.update(kwargs)
        return SimpleNamespace(**{**vars(account[1]), **kwargs})

    monkeypatch.setattr(service._repo, "create", create)
    monkeypatch.setattr(service, "_skill_maps", AsyncMock(return_value={}))
    monkeypatch.setattr(
        "agentcore.assembly.membership.seed_assembly_skills_from_account", AsyncMock()
    )
    view = await service.create_profile("u1", name="Local")
    assert captured["main_origin"] == "magpie"
    assert captured["main_model"] == ""
    assert view.main is None


async def test_local_knobs_follow_live_metadata_not_id(local, account):
    from agentcore.api.schemas.conversations import ConversationModelOverride
    from agentcore.llm.model_profiles import LlmModelProfileService

    _, rows = local
    rows[0]["context_window"] = 256000
    svc = LlmModelProfileService(None)
    override = ConversationModelOverride.model_validate(
        {
            "main": {"origin": "magpie", "model": OPAQUE},
            "reasoning_effort": "high",
            "context_budget": 128000,
        }
    )
    normalized = await svc.normalize_conversation_override("u1", override)
    assert (normalized["reasoning_effort"], normalized["context_budget"]) == ("high", 128000)
    override.reasoning_effort = "medium"
    with pytest.raises(ValidationError):
        await svc.normalize_conversation_override("u1", override)


@pytest.mark.parametrize("status", ["disabled", "deleted"])
async def test_local_admission_rejects_inactive_identity(local, account, status):
    from agentcore.billing.gate import preflight_resolved_llm_credentials
    from agentcore.llm.resolve import ModelSelection

    user, _ = account
    user.status = status
    with pytest.raises(AuthenticationError):
        await preflight_resolved_llm_credentials(
            session=None,
            user=user,
            cost_repo=None,
            byok_missing_message="missing",
            selection=ModelSelection(OPAQUE, "magpie"),
        )


async def test_local_proxy_explicit_selection_replaces_old_profile(local, account):
    from agentcore.api.routes.inference.proxy import _resolve_inference_credentials

    user, row = account
    row.main_origin = "platform"
    cfg = await _resolve_inference_credentials(
        None, None, user, requested_model="@magpie/" + OPAQUE
    )
    assert cfg.model == OPAQUE
    for requested in ("@platform/" + OPAQUE, "@byok/p/" + OPAQUE):
        with pytest.raises(ValidationError):
            await _resolve_inference_credentials(None, None, user, requested_model=requested)


async def test_local_compaction_is_owner_scoped_and_checks_identity(local, account, monkeypatch):
    from agentcore.billing import gate
    from agentcore.db.repositories import ConversationRepository

    conv = SimpleNamespace(user_id="u1", assembly_id="p1", model_override=None)
    monkeypatch.setattr(ConversationRepository, "get_by_id_unscoped", AsyncMock(return_value=conv))
    result = await gate.resolve_and_gate_compaction(None, "u1", "c1")
    assert (result.credentials.source, result.credentials.default_model) == ("magpie", OPAQUE)
    conv.user_id = "other"
    result = await gate.resolve_and_gate_compaction(None, "u1", "c1")
    assert result.credentials is None


async def test_proxy_magpie_error_preserves_424(local):
    import json

    from agentcore.api.routes.inference.proxy import _forward_unary
    from agentcore.llm.magpie import MagpieError
    from agentcore.llm.provider.protocol import LLMRequest

    provider = SimpleNamespace(
        complete=AsyncMock(side_effect=MagpieError("unavailable")), close=AsyncMock()
    )
    response = await _forward_unary(
        provider,
        LLMRequest(messages=[], model=OPAQUE),
        user_id="u1",
        conversation_id=None,
        credential_source="magpie",
    )
    assert response.status_code == 424
    assert json.loads(response.body)["error"]["code"] == "MAGPIE_UNAVAILABLE"


def test_magpie_auth_latch_is_not_byok_or_platform(local):
    from agentcore.llm.turn_auth_dead import (
        bind_turn_auth_dead,
        credential_source_from_provider_name,
        is_turn_auth_dead,
        mark_turn_auth_dead,
        reset_turn_auth_dead,
    )

    assert credential_source_from_provider_name("magpie") == "magpie"
    token = bind_turn_auth_dead()
    try:
        assert mark_turn_auth_dead(
            LLMAuthError("rejected", provider_name="magpie", credential_source="magpie")
        )
        assert is_turn_auth_dead("magpie")
        assert not is_turn_auth_dead("user")
        assert not is_turn_auth_dead("platform")
    finally:
        reset_turn_auth_dead(token)


def test_magpie_origin_constraints_and_additive_migration():
    import importlib.util
    import io
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import CheckConstraint

    from agentcore.db.models.llm_profiles import LlmModelProfile

    for constraint in LlmModelProfile.__table__.constraints:
        if isinstance(constraint, CheckConstraint) and constraint.name in (
            "ck_llm_model_profiles_main_origin",
            "ck_llm_model_profiles_worker_origin",
        ):
            assert "'magpie'" in str(constraint.sqltext)
    path = (
        Path(__file__).parents[1]
        / "agentcore/db/migrations/versions/c6a9e2f4b8d1_magpie_model_origins.py"
    )
    spec = importlib.util.spec_from_file_location("magpie_model_origins", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.down_revision == "c4f1a8e2b7d9"
    output = io.StringIO()
    context = MigrationContext.configure(
        dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output}
    )
    with Operations.context(context):
        migration.upgrade()
    sql = output.getvalue()
    assert sql.count("'magpie'") == 2
    assert sql.count("ALTER TABLE assemblies") == 6
    for slot in ("main", "worker"):
        assert f"ALTER COLUMN {slot}_model TYPE VARCHAR(2048)" in sql
    assert not any(word in sql.upper() for word in ("UPDATE ", "DELETE ", "INSERT "))


async def test_local_catalog_lists_choices_even_when_selection_missing_or_removed(local, account):
    from agentcore.llm.catalog import resolve_model_catalog

    user, row = account
    user.default_assembly_id = None
    catalog = await resolve_model_catalog(None, "u1")
    assert catalog.current.id == ""
    assert len(catalog.models) == 2
    user.default_assembly_id = "p1"
    row.main_model = "removed/chat"
    catalog = await resolve_model_catalog(None, "u1")
    assert catalog.current.id == ""
    assert len(catalog.models) == 2


def test_debate_magpie_parse_and_event_serialization(local):
    from agentcore.runtime.debate.models import side_wire_fields
    from agentcore.runtime.events.payloads.debate import DebateSideInfo
    from agentcore.tools.builtin.debate.schema import parse_moderator_fields, parse_sides

    sides, error = parse_sides(
        [
            {"name": "For", "stance": "Support", "model": "@magpie/" + OPAQUE},
            {"name": "Against", "stance": "Oppose", "model": "@magpie/gpt-vision-tools-guessed"},
        ]
    )
    assert not error
    assert sides[0].origin == "magpie"
    assert sides[0].model == OPAQUE
    payload = DebateSideInfo.model_validate(side_wire_fields(sides[0]))
    assert payload.origin == "magpie"
    assert payload.model == OPAQUE
    assert parse_moderator_fields("@magpie/" + OPAQUE) == (OPAQUE, "magpie", "", "")


async def test_local_profile_update_uses_advertised_knobs(local, account, monkeypatch):
    from agentcore.llm.model_profiles import LlmModelProfileService

    _, rows = local
    rows[0]["context_window"] = 256000
    service = LlmModelProfileService(None)
    captured = {}

    async def update(profile_id, *, user_id, **kwargs):
        captured.update(kwargs)
        return SimpleNamespace(**{**vars(account[1]), **kwargs})

    monkeypatch.setattr(service._repo, "update", update)
    monkeypatch.setattr(service, "_skill_maps", AsyncMock(return_value={}))
    result = await service.update_profile(
        "u1",
        "p1",
        reasoning_effort="high",
        context_budget=128000,
        fields_set={"reasoning_effort", "context_budget"},
    )
    assert (result.reasoning_effort, result.context_budget) == ("high", 128000)
    assert captured == {"reasoning_effort": "high", "context_budget": 128000}


async def test_explicit_proxy_choice_does_not_reuse_legacy_profile_knobs(local, account):
    from agentcore.api.routes.inference.proxy import _resolve_profile_reasoning_effort

    _, row = account
    row.main_origin = "platform"
    assert await _resolve_profile_reasoning_effort(None, "u1", None, selected_model=OPAQUE) is None
