"""Structured ModelSelectionError: fields, reasons, and raising sites."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from agentcore.core.errors import ModelSelectionError, ValidationError
from agentcore.llm import model_profiles, resolve
from agentcore.llm.context_budget import normalize_context_budget
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.model_profiles import ProfileSlot


def test_model_selection_error_is_a_validation_error_with_details() -> None:
    exc = ModelSelectionError(
        "请选择模型",
        field="model",
        reason="empty",
        slot="main",
        provider_id="p1",
        model="m1",
    )
    assert isinstance(exc, ValidationError)
    assert exc.status_code == 422
    assert exc.field == "model"
    assert exc.reason == "empty"
    assert exc.slot == "main"
    assert exc.provider_id == "p1"
    assert exc.model == "m1"
    assert exc.details == {
        "field": "model",
        "reason": "empty",
        "slot": "main",
        "provider_id": "p1",
        "model": "m1",
    }


def test_model_selection_error_omits_unknown_details() -> None:
    exc = ModelSelectionError("x", field="origin", reason="local_only")
    assert exc.details == {"field": "origin", "reason": "local_only"}
    assert exc.slot is None and exc.provider_id is None and exc.model is None


@pytest.mark.parametrize(
    ("model_id", "value"),
    [
        ("deepseek-v4-flash", 0),
        ("deepseek-v4-flash", True),
        ("gpt-4o", 128_000),
        ("deepseek-v4-flash", 100_000),
    ],
)
def test_context_budget_errors_are_structured(model_id: str, value: object) -> None:
    with pytest.raises(ModelSelectionError) as caught:
        normalize_context_budget(model_id, value)  # type: ignore[arg-type]
    assert caught.value.field == "context_budget"
    assert caught.value.reason == "invalid_budget"
    assert caught.value.model == model_id


@pytest.fixture
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    row = SimpleNamespace(
        id="direct",
        user_id="u1",
        label="direct",
        vendor_id="deepseek",
        base_url="http://127.0.0.1:19999/v1",
        api_key_enc=b"fake",
    )
    creds = LLMCredentials(
        api_key="fake-only",
        base_url=row.base_url,
        default_model="deepseek-flash",
        source="user",
        provider_id=row.id,
        vendor_id=row.vendor_id,
    )
    monkeypatch.setattr(resolve, "_load_provider", AsyncMock(return_value=row))
    monkeypatch.setattr(resolve, "_decrypt_provider", lambda _row, _uid: creds)
    return row, creds


async def test_live_selection_empty_model(local) -> None:
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "u1", ProfileSlot("byok", "  ", "direct"))
    assert (caught.value.field, caught.value.reason) == ("model", "empty")


async def test_live_selection_missing_provider(local, monkeypatch) -> None:
    monkeypatch.setattr(resolve, "_load_provider", AsyncMock(return_value=None))
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "u1", ProfileSlot("byok", "m", "gone"))
    assert (caught.value.field, caught.value.reason) == ("provider_id", "not_found")
    assert caught.value.provider_id == "gone"


async def test_live_selection_undecryptable_provider(local, monkeypatch) -> None:
    monkeypatch.setattr(resolve, "_decrypt_provider", lambda _row, _uid: None)
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "u1", ProfileSlot("byok", "m", "direct"))
    assert (caught.value.field, caught.value.reason) == ("provider_id", "undecryptable")


async def test_live_selection_local_origin_policy(local) -> None:
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "u1", ProfileSlot("platform", "m"))
    assert (caught.value.field, caught.value.reason) == ("origin", "local_only")


async def test_live_selection_magpie_only_in_local(local, monkeypatch) -> None:
    monkeypatch.setenv("AGENTCORE_ENV", "development")
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "u1", ProfileSlot("magpie", "m"))
    assert (caught.value.field, caught.value.reason) == ("origin", "magpie_only")


async def test_live_selection_policy_blocked_egress(local, monkeypatch) -> None:
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "strict_local")
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "u1", ProfileSlot("byok", "m", "direct"))
    assert (caught.value.field, caught.value.reason) == ("origin", "policy_blocked")
    assert caught.value.provider_id == "direct"


async def test_live_selection_deleted_magpie_model(local, monkeypatch) -> None:
    from agentcore.llm.magpie import MagpieConnection

    rows = [{"id": "gateway/a", "kind": "chat"}, {"id": "gateway/b", "kind": "chat"}]
    gateway = SimpleNamespace(models=AsyncMock(return_value=rows))

    async def require_model(model=None):
        return await MagpieConnection.require_model(gateway, model)

    gateway.require_model = require_model
    monkeypatch.setattr("agentcore.llm.magpie.magpie_connection", gateway)
    with pytest.raises(ModelSelectionError) as caught:
        await model_profiles._live_selection(None, "u1", ProfileSlot("magpie", "deleted"))
    assert (caught.value.field, caught.value.reason) == ("model", "not_in_catalog")
    assert caught.value.model == "deleted"


async def test_validate_slot_errors_carry_slot_label(monkeypatch) -> None:
    monkeypatch.setenv("AGENTCORE_ENV", "development")
    svc = model_profiles.LlmModelProfileService(None)
    with pytest.raises(ModelSelectionError) as caught:
        await svc._validate_slot("u1", ProfileSlot("byok", ""), label="worker")
    assert (caught.value.field, caught.value.reason, caught.value.slot) == (
        "model",
        "empty",
        "worker",
    )

    with pytest.raises(ModelSelectionError) as caught:
        await svc._validate_slot("u1", ProfileSlot("platform", "m", "p1"), label="main")
    assert (caught.value.field, caught.value.reason, caught.value.slot) == (
        "provider_id",
        "not_found",
        "main",
    )

    with pytest.raises(ModelSelectionError) as caught:
        await svc._validate_slot("u1", ProfileSlot("byok", "m"), label="main")
    assert (caught.value.field, caught.value.reason, caught.value.slot) == (
        "provider_id",
        "empty",
        "main",
    )

    svc._providers.get = AsyncMock(return_value=None)
    with pytest.raises(ModelSelectionError) as caught:
        await svc._validate_slot("u1", ProfileSlot("byok", "m", "gone"), label="worker")
    assert (caught.value.field, caught.value.reason, caught.value.slot) == (
        "provider_id",
        "not_found",
        "worker",
    )
    assert caught.value.provider_id == "gone"
