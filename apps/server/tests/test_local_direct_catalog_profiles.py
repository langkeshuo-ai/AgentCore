"""Mixed local catalog/profile behavior; only fake provider rows and gateway data."""

from __future__ import annotations

from dataclasses import asdict
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from agentcore.core.errors import ValidationError
from agentcore.llm import catalog, model_profiles, resolve
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.magpie import MagpieConnection, MagpieError
from agentcore.llm.model_profiles import LlmModelProfileService, ProfileSlot

OPAQUE = "gateway/" + "x" * 2040  # Magpie's full 2048-character opaque identity.
DIRECT = "deepseek-flash"


def _provider(pid="direct", *, vendor="deepseek"):
    return SimpleNamespace(
        id=pid, user_id="u1", label=pid, vendor_id=vendor,
        base_url="http://127.0.0.1:19999/v1", api_key_enc=b"fake-cipher",
    )


def _credentials(row, user_id):
    assert row.user_id == user_id
    return LLMCredentials(
        api_key="fake-only", base_url=row.base_url, default_model=DIRECT,
        source="user", provider_id=row.id, vendor_id=row.vendor_id,
    )


def _profile(**changes):
    return SimpleNamespace(**{
        "id": "profile", "name": "Local", "kind": "user", "recipe": None,
        "main_origin": "byok", "main_model": DIRECT, "main_provider_id": "direct",
        "worker_origin": None, "worker_model": None, "worker_provider_id": None,
        "reasoning_effort": None, "context_budget": None,
        **changes,
    })


@pytest.fixture
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    providers = [_provider(), _provider("worker")]

    async def load_provider(_session, user_id, provider_id):
        return next((p for p in providers if p.id == provider_id and p.user_id == user_id), None)

    async def first_provider(_session, user_id):
        return next((p for p in providers if p.user_id == user_id), None)

    monkeypatch.setattr(resolve, "_load_provider", load_provider)
    monkeypatch.setattr(resolve, "_default_chat_provider_row", first_provider)
    monkeypatch.setattr(resolve, "_decrypt_provider", _credentials)
    monkeypatch.setattr(catalog, "_decrypt_provider", _credentials)
    monkeypatch.setattr(catalog, "list_user_providers", AsyncMock(return_value=providers))
    monkeypatch.setattr(catalog, "_discover_provider_models", AsyncMock(return_value=[DIRECT]))
    monkeypatch.setattr(
        catalog, "_platform_entries", lambda **kw: pytest.fail("local platform catalog")
    )
    monkeypatch.setattr(
        model_profiles, "platform_catalog_visible", lambda: pytest.fail("local platform gate")
    )
    monkeypatch.setattr(
        resolve, "platform_llm_credentials", lambda *a: pytest.fail("platform credentials")
    )
    rows = [{
        "id": OPAQUE, "kind": "chat", "context_window": 256000,
        "supported_reasoning_levels": [{"effort": "gateway-only"}],
    }, {"id": "images-only", "kind": "image"}]
    gateway = SimpleNamespace(models=AsyncMock(return_value=rows))

    async def require_model(model=None):
        return await MagpieConnection.require_model(gateway, model)

    gateway.require_model = require_model
    monkeypatch.setattr("agentcore.llm.magpie.magpie_connection", gateway)
    return providers, gateway, rows


@pytest.fixture
def service(local, monkeypatch):
    svc = LlmModelProfileService(None)
    row = _profile()
    monkeypatch.setattr(svc, "_default_id", AsyncMock(return_value="profile"))
    monkeypatch.setattr(svc._repo, "get", AsyncMock(return_value=row))
    monkeypatch.setattr(svc, "_skill_maps", AsyncMock(return_value={}))
    monkeypatch.setattr(svc._users, "set_default_model_profile", AsyncMock())
    monkeypatch.setattr(svc._users, "enable_picker_refs", AsyncMock())

    async def update(_profile_id, *, user_id, **kwargs):
        assert user_id == "u1"
        vars(row).update(kwargs)
        return row

    monkeypatch.setattr(svc._repo, "update", update)
    return svc, row


async def test_catalog_combines_owned_byok_and_magpie_without_platform(local, monkeypatch):
    monkeypatch.setattr(catalog, "resolve_account_default_model", AsyncMock(
        return_value=resolve.ModelSelection(DIRECT, "byok", "direct")
    ))
    result = await catalog.resolve_model_catalog(None, "u1")
    identities = {(m.id, m.origin, m.provider_id) for m in result.models}
    assert (DIRECT, "byok", "direct") in identities
    assert (DIRECT, "byok", "worker") in identities
    assert (OPAQUE, "magpie", None) in identities
    assert not any(m.origin == "platform" or m.id == "images-only" for m in result.models)
    assert result.byok_configured
    assert asdict(result.current) == {"id": DIRECT, "origin": "byok", "provider_id": "direct"}


async def test_catalog_direct_survives_magpie_outage(local, monkeypatch):
    _, gateway, _ = local
    gateway.models.side_effect = MagpieError("unavailable")
    monkeypatch.setattr(catalog, "resolve_account_default_model", AsyncMock(
        return_value=resolve.ModelSelection(DIRECT, "byok", "direct")
    ))
    result = await catalog.resolve_model_catalog(None, "u1")
    assert result.current.ref == f"@byok/direct/{DIRECT}"
    assert result.byok_configured and result.models
    assert all(m.origin == "byok" for m in result.models)
    assert await catalog.validate_model_choice(None, "u1", DIRECT, "byok", "direct")
    assert not await catalog.validate_model_choice(None, "u1", DIRECT, "byok", "foreign")
    assert not await catalog.validate_model_choice(None, "u1", DIRECT, "platform")


async def test_stale_official_deepseek_seed_uses_relay_catalog_without_persisting(
    local, monkeypatch
):
    row = _provider()
    row.base_url = "https://api.tokenrouter.com/v1"

    monkeypatch.setattr(
        catalog,
        "_discover_provider_models",
        AsyncMock(return_value=["DeepSeek V4.1 Flash 1214 (free)"]),
    )
    result = await model_profiles._repair_stale_deepseek_seed(
        None, row, "deepseek-flash", _credentials(row, "u1")
    )
    assert result == "DeepSeek V4.1 Flash 1214 (free)"
    catalog._discover_provider_models.assert_awaited_once_with(row, _credentials(row, "u1"))


async def test_stale_deepseek_seed_on_official_endpoint_is_unchanged(monkeypatch):
    row = _provider()
    row.base_url = "https://api.deepseek.com/v1"
    discovery = AsyncMock(side_effect=AssertionError("official endpoint must not be discovered"))
    monkeypatch.setattr(catalog, "_discover_provider_models", discovery)
    result = await model_profiles._repair_stale_deepseek_seed(
        None, row, "deepseek-flash", _credentials(row, "u1")
    )
    assert result == "deepseek-flash"
    discovery.assert_not_awaited()


async def test_stale_seed_keeps_explicit_model_when_relay_lists_it(local, monkeypatch):
    row = _provider()
    row.base_url = "https://api.tokenrouter.com/v1"
    monkeypatch.setattr(
        catalog,
        "_discover_provider_models",
        AsyncMock(return_value=["deepseek-flash", "relay-chat"]),
    )
    result = await model_profiles._repair_stale_deepseek_seed(
        None, row, "deepseek-flash", _credentials(row, "u1")
    )
    assert result == "deepseek-flash"


async def test_catalog_stale_selection_is_empty_not_replaced(local, monkeypatch):
    monkeypatch.setattr(catalog, "resolve_account_default_model", AsyncMock(
        side_effect=ValidationError("selected provider missing")
    ))
    result = await catalog.resolve_model_catalog(None, "u1")
    assert result.current.id == ""
    assert any(m.origin == "byok" for m in result.models)
    assert any(m.origin == "magpie" for m in result.models)


async def test_custom_picker_model_does_not_revive_undecryptable_provider(local, monkeypatch):
    monkeypatch.setattr(catalog, "_decrypt_provider", lambda row, uid: None)
    monkeypatch.setattr(catalog, "resolve_account_default_model", AsyncMock(
        side_effect=ValidationError("cannot decrypt")
    ))
    result = await catalog.resolve_model_catalog(
        None, "u1", enabled_refs=["@byok/direct/typed-model", "@byok/foreign/typed-model"]
    )
    assert not any(m.origin == "byok" and m.available for m in result.models)
    assert not any(m.provider_id == "foreign" for m in result.models)


async def test_live_direct_selection_checks_owner_without_gateway(local):
    _, gateway, _ = local
    gateway.models.side_effect = AssertionError("direct selection must not consult Magpie")
    selected = await model_profiles._live_selection(None, "u1", ProfileSlot("byok", DIRECT, "direct"))
    assert selected == resolve.ModelSelection(DIRECT, "byok", "direct")


async def test_local_default_expands_with_multiple_magpie_models(local, monkeypatch):
    _, _gateway, rows = local
    rows.append({"id": "second/chat", "kind": "chat"})
    monkeypatch.setattr(resolve, "_default_chat_provider_row", AsyncMock(return_value=None))
    svc = LlmModelProfileService(None)
    expanded = await svc._expand_platform_default(
        "u1", model_profiles.system_profile_default_id()
    )
    assert (expanded.main.origin, expanded.main.model) == ("magpie", OPAQUE)


async def test_local_default_byok_without_model_falls_back_to_magpie(local, monkeypatch):
    _, _gateway, rows = local
    rows.append({"id": "second/chat", "kind": "chat"})
    monkeypatch.setattr(
        resolve,
        "_decrypt_provider",
        lambda row, uid: LLMCredentials(
            api_key="fake-only",
            base_url=row.base_url,
            default_model="",
            source="user",
            provider_id=row.id,
            vendor_id=row.vendor_id,
        ),
    )
    svc = LlmModelProfileService(None)
    expanded = await svc._expand_platform_default(
        "u1", model_profiles.system_profile_default_id()
    )
    assert (expanded.main.origin, expanded.main.model) == ("magpie", OPAQUE)


@pytest.mark.parametrize("slot", [
    ProfileSlot("byok", DIRECT), ProfileSlot("byok", DIRECT, "foreign"),
    ProfileSlot("platform", DIRECT), ProfileSlot("magpie", OPAQUE, "direct"),
    ProfileSlot("byok", "", "direct"),
])
async def test_local_invalid_explicit_slot_fails_not_replaced(local, slot):
    with pytest.raises(ValidationError):
        await model_profiles._live_selection(None, "u1", slot)


async def test_local_undecryptable_explicit_provider_fails(local, monkeypatch):
    monkeypatch.setattr(resolve, "_decrypt_provider", lambda row, uid: None)
    with pytest.raises(ValidationError):
        await model_profiles._live_selection(None, "u1", ProfileSlot("byok", DIRECT, "direct"))


@pytest.mark.parametrize("main_origin,worker_origin", [
    ("byok", "byok"), ("byok", "magpie"), ("magpie", "byok"),
])
async def test_profile_view_and_expansion_preserve_both_slot_sources(
    service, main_origin, worker_origin
):
    svc, row = service
    row.main_origin = main_origin
    row.main_model = DIRECT if main_origin == "byok" else OPAQUE
    row.main_provider_id = "direct" if main_origin == "byok" else None
    row.worker_origin = worker_origin
    row.worker_model = DIRECT if worker_origin == "byok" else OPAQUE
    row.worker_provider_id = "worker" if worker_origin == "byok" else None
    view = await svc.get_profile("u1", row.id)
    expanded = await svc.expand("u1", row.id)
    assert asdict(view.main) == asdict(expanded.main)
    assert asdict(view.worker) == asdict(expanded.worker)
    assert expanded.main.origin == main_origin
    assert expanded.worker.origin == worker_origin


async def test_default_expansion_uses_direct_without_magpie(local, service):
    svc, _ = service
    _, gateway, _ = local
    gateway.models.side_effect = AssertionError("direct default must not consult Magpie")
    expanded = await svc.expand("u1", None)
    assert expanded.main == resolve.ModelSelection(DIRECT, "byok", "direct")


async def test_custom_provider_without_model_does_not_hide_magpie_catalog_current(
    local, monkeypatch
):
    from agentcore.db.repositories import UserRepository

    providers, _, _ = local
    providers[:] = [_provider(vendor="custom")]

    def credentials(row, user_id):
        assert row.user_id == user_id
        return LLMCredentials(
            api_key="fake-only",
            base_url=row.base_url,
            default_model="",
            source="user",
            provider_id=row.id,
            vendor_id="custom",
        )

    monkeypatch.setattr(resolve, "_decrypt_provider", credentials)
    monkeypatch.setattr(catalog, "_decrypt_provider", credentials)
    monkeypatch.setattr(catalog, "_discover_provider_models", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        UserRepository,
        "get_by_id",
        AsyncMock(return_value=SimpleNamespace(
            user_id="u1", default_assembly_id=model_profiles.system_profile_default_id()
        )),
    )

    result = await catalog.resolve_model_catalog(None, "u1")

    assert result.current.ref == f"@magpie/{OPAQUE}"
    assert any(
        entry.id == OPAQUE and entry.origin == "magpie" and entry.available
        for entry in result.models
    )


async def test_never_selected_account_can_start_from_first_direct(local, service, monkeypatch):
    svc, _ = service
    monkeypatch.setattr(svc, "_default_id", AsyncMock(return_value=None))
    _, gateway, _ = local
    gateway.models.side_effect = MagpieError("unavailable")
    expanded = await svc.expand("u1", None)
    assert expanded.main == resolve.ModelSelection(DIRECT, "byok", "direct")


async def test_never_selected_account_can_start_from_magpie(local, service, monkeypatch):
    svc, _ = service
    providers, _, _ = local
    providers.clear()
    monkeypatch.setattr(svc, "_default_id", AsyncMock(return_value=None))
    expanded = await svc.expand("u1", None)
    assert expanded.main == resolve.ModelSelection(OPAQUE, "magpie")


async def test_defaultless_account_still_requires_model_for_custom_provider(
    local, service, monkeypatch
):
    svc, _ = service
    providers, gateway, _ = local
    providers[:] = [_provider(vendor="custom")]
    monkeypatch.setattr(svc, "_default_id", AsyncMock(return_value=None))
    monkeypatch.setattr(
        resolve,
        "_decrypt_provider",
        lambda row, user_id: LLMCredentials(
            api_key="fake-only",
            base_url=row.base_url,
            default_model="",
            source="user",
            provider_id=row.id,
            vendor_id="custom",
        ),
    )

    with pytest.raises(ValidationError, match="请为直连服务商明确选择模型"):
        await svc.expand("u1", None)
    gateway.models.assert_not_awaited()


@pytest.mark.parametrize("explicit", [None, "missing-profile"])
async def test_missing_selected_profile_never_uses_initial_fallback(service, monkeypatch, explicit):
    svc, _ = service
    monkeypatch.setattr(svc._repo, "get", AsyncMock(return_value=None))
    with pytest.raises(ValidationError):
        await svc.expand("u1", explicit)


async def test_stale_default_snapshot_does_not_repin_another_profile(service, monkeypatch):
    svc, _ = service
    monkeypatch.setattr(svc._repo, "get", AsyncMock(return_value=None))
    with pytest.raises(ValidationError):
        await svc.snapshot_default_profile_id("u1")
    svc._users.set_default_model_profile.assert_not_awaited()


@pytest.mark.parametrize("changes", [
    {"main_provider_id": "deleted"},
    {"main_origin": "platform", "main_provider_id": None},
    {"worker_origin": "byok", "worker_provider_id": "deleted", "worker_model": DIRECT},
    {"worker_origin": "magpie", "worker_provider_id": "direct", "worker_model": OPAQUE},
    {"worker_origin": "byok", "worker_provider_id": "worker", "worker_model": ""},
])
async def test_stale_main_or_worker_never_replaced(service, changes):
    svc, row = service
    vars(row).update(changes)
    before = vars(row).copy()
    with pytest.raises(ValidationError):
        await svc.expand("u1", row.id)
    assert vars(row) == before


async def test_disappeared_explicit_magpie_model_never_uses_direct(local, service):
    from agentcore.core.errors import ModelSelectionError

    svc, row = service
    row.main_origin, row.main_provider_id, row.main_model = "magpie", None, "deleted-model"
    with pytest.raises(ModelSelectionError) as caught:
        await svc.expand("u1", row.id)
    assert caught.value.field == "model"
    assert caught.value.reason == "not_in_catalog"
    assert caught.value.model == "deleted-model"


async def test_set_default_validates_stale_worker_before_changing_pin(service):
    svc, row = service
    row.worker_origin, row.worker_provider_id, row.worker_model = "byok", "deleted", DIRECT
    with pytest.raises(ValidationError):
        await svc.set_default("u1", row.id)
    svc._users.set_default_model_profile.assert_not_awaited()


async def test_pinning_profile_validates_stale_worker(service):
    svc, row = service
    row.worker_origin, row.worker_provider_id, row.worker_model = "byok", "deleted", DIRECT
    with pytest.raises(ValidationError):
        await svc.ensure_profile_usable("u1", row.id)


async def test_stale_local_default_is_not_marked_as_another_profile(service):
    svc, _ = service
    views = [svc._view_system(model_profiles.system_profile_default_id(), is_default=False)]
    marked = svc._mark_default(views, "missing-profile")
    assert not any(view.is_default for view in marked)


async def test_direct_override_knobs_use_vendor_rules_without_magpie(local, service):
    from agentcore.api.schemas.conversations import ConversationModelOverride

    svc, _ = service
    _, gateway, _ = local
    gateway.models.side_effect = AssertionError("BYOK knobs are not Magpie knobs")
    override = ConversationModelOverride.model_validate({
        "main": {"origin": "byok", "model": DIRECT, "provider_id": "direct"},
        "worker": {"origin": "byok", "model": DIRECT, "provider_id": "worker"},
        "reasoning_effort": "high", "context_budget": 128000,
    })
    normalized = await svc.normalize_conversation_override("u1", override)
    assert normalized["main"]["provider_id"] == "direct"
    assert normalized["worker"]["provider_id"] == "worker"
    assert normalized["reasoning_effort"] == "high"
    assert normalized["context_budget"] == 128000
    override.reasoning_effort = "gateway-only"
    with pytest.raises(ValidationError):
        await svc.normalize_conversation_override("u1", override)


async def test_magpie_override_keeps_opaque_id_and_live_knobs(service):
    from agentcore.api.schemas.conversations import ConversationModelOverride

    svc, _ = service
    normalized = await svc.normalize_conversation_override("u1", ConversationModelOverride.model_validate({
        "main": {"origin": "magpie", "model": OPAQUE},
        "worker": {"origin": "byok", "model": DIRECT, "provider_id": "worker"},
        "reasoning_effort": "gateway-only", "context_budget": 128000,
    }))
    assert normalized["main"]["model"] == OPAQUE
    assert normalized["reasoning_effort"] == "gateway-only"
    assert normalized["context_budget"] == 128000


async def test_conversation_direct_override_can_replace_old_platform_profile(local, service):
    svc, row = service
    row.main_origin, row.main_provider_id = "platform", None
    _, gateway, _ = local
    gateway.models.side_effect = AssertionError("direct override must not consult Magpie")
    conv = SimpleNamespace(assembly_id=row.id, model_override={
        "main": {"origin": "byok", "model": DIRECT, "provider_id": "direct"},
        "worker": {"origin": "byok", "model": DIRECT, "provider_id": "worker"},
        "reasoning_effort": "high", "context_budget": 128000,
    })
    expanded = await svc.expand_for_conversation("u1", conv)
    assert expanded.main == resolve.ModelSelection(DIRECT, "byok", "direct")
    assert expanded.worker == resolve.ModelSelection(DIRECT, "byok", "worker")
    assert expanded.reasoning_effort == "high" and expanded.context_budget == 128000
    assert row.main_origin == "platform"


async def test_profile_save_uses_direct_knobs_and_never_probes(local, service, monkeypatch):
    svc, row = service
    _, gateway, _ = local
    gateway.models.side_effect = AssertionError("direct save must not consult Magpie")
    probe = AsyncMock(side_effect=AssertionError("save must not probe paid inference"))
    monkeypatch.setattr(svc, "_byok_reachability_warnings", probe)
    view = await svc.update_profile(
        "u1", row.id, main=ProfileSlot("byok", DIRECT, "direct"),
        worker=ProfileSlot("byok", DIRECT, "worker"), reasoning_effort="high",
        context_budget=128000, fields_set={"main", "worker", "reasoning_effort", "context_budget"},
    )
    assert view.main.provider_id == "direct" and view.worker.provider_id == "worker"
    assert view.reasoning_effort == "high" and view.context_budget == 128000
    svc._users.enable_picker_refs.assert_awaited_once_with(
        "u1", [f"@byok/direct/{DIRECT}", f"@byok/worker/{DIRECT}"]
    )
    probe.assert_not_awaited()


@pytest.mark.parametrize("worker", [
    {"origin": "byok", "model": "", "provider_id": "worker"},
    {"origin": "byok", "model": DIRECT, "provider_id": "deleted"},
    {"origin": "unrecognized", "model": DIRECT, "provider_id": "worker"},
])
async def test_invalid_stored_override_worker_never_becomes_follow_main(service, worker):
    svc, _ = service
    conv = SimpleNamespace(assembly_id="profile", model_override={
        "main": {"origin": "byok", "model": DIRECT, "provider_id": "direct"},
        "worker": worker,
    })
    with pytest.raises(ValidationError):
        await svc.expand_for_conversation("u1", conv)


async def test_new_unselected_profile_can_expand_to_direct(service):
    svc, row = service
    row.main_origin, row.main_model, row.main_provider_id = "magpie", "", None
    expanded = await svc.expand("u1", row.id)
    assert expanded.main == resolve.ModelSelection(DIRECT, "byok", "direct")
    assert row.main_model == ""  # Initial choice is not persisted as an explicit pin.


async def test_local_picker_keeps_direct_opt_in_and_gateway_opt_out(local):
    from agentcore.llm.model_ref import format_model_ref, parse_model_input
    from agentcore.llm.model_visibility import byok_refs_from_slots, picker_ref_enabled

    direct = format_model_ref("byok", DIRECT, "direct")
    gateway = format_model_ref("magpie", OPAQUE)
    assert parse_model_input(gateway).model == OPAQUE
    assert parse_model_input(direct).provider_id == "direct"
    assert byok_refs_from_slots(ProfileSlot("byok", DIRECT, "direct"), ProfileSlot("magpie", OPAQUE)) == [direct]
    assert not picker_ref_enabled(direct, "byok")
    assert picker_ref_enabled(direct, "byok", enabled_refs=[direct])
    assert not picker_ref_enabled(direct, "byok", hidden_refs=[direct], enabled_refs=[direct])
    assert picker_ref_enabled(gateway, "magpie")
    assert not picker_ref_enabled(gateway, "magpie", hidden_refs=[gateway])


async def test_switching_main_source_snaps_knobs_for_new_source(service):
    svc, row = service
    row.main_origin, row.main_provider_id, row.main_model = "magpie", None, OPAQUE
    row.reasoning_effort = "gateway-only"
    view = await svc.update_profile(
        "u1", row.id, main=ProfileSlot("byok", DIRECT, "direct"), fields_set={"main"}
    )
    assert view.main.origin == "byok" and view.reasoning_effort is None
