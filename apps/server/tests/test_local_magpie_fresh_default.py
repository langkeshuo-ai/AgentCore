"""Fresh local profiles resolve a stable Magpie default through real routes.

The fresh local account pins the official 标准 recipe (a virtual system
assembly).  That assembly has no stored main; when Magpie's catalog has chat
models it must resolve the first available chat model without writing rows,
while an unavailable/empty gateway stays empty.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from agentcore.llm import magpie
from agentcore.llm.magpie import MagpieError
from agentcore.llm.model_profiles import LlmModelProfileService, system_profile_default_id

FIRST = "vendor/first-chat"
SECOND = "vendor/second-chat"


def _handler(rows: list[dict], *, status: int = 200):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "127.0.0.1"
        assert request.url.port == 3456
        if status != 200:
            return httpx.Response(status)
        if request.url.path == "/api/hello":
            return httpx.Response(200, json={"name": "magpie", "version": "fixture"})
        assert request.url.path == "/v1/models"
        return httpx.Response(200, json={"data": rows})

    return handler


@pytest.fixture
def local_wiring(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3456]))
    monkeypatch.setattr(LlmModelProfileService, "_skill_maps", AsyncMock(return_value={}))

    from agentcore.api.dependencies import (
        get_current_user,
        get_db,
        get_user_repo,
    )
    from agentcore.api.routes import magpie as magpie_route
    from agentcore.db.repositories import (
        LlmModelProfileRepository,
        UserLlmProviderRepository,
        UserRepository,
    )
    from agentcore.main import app

    state = SimpleNamespace(
        user=SimpleNamespace(
            user_id="fresh",
            status="active",
            default_assembly_id=system_profile_default_id(),
        ),
        profiles=[],
        composer=None,
    )
    writes = SimpleNamespace(
        set_default=AsyncMock(),
        enable_picker_refs=AsyncMock(),
        set_composer=AsyncMock(),
        create=AsyncMock(),
        update=AsyncMock(),
        delete=AsyncMock(),
    )

    monkeypatch.setattr(
        UserRepository,
        "get_by_id",
        AsyncMock(side_effect=lambda user_id: state.user if user_id == "fresh" else None),
    )
    monkeypatch.setattr(UserRepository, "hidden_model_refs", AsyncMock(return_value=()))
    monkeypatch.setattr(UserRepository, "enabled_model_refs", AsyncMock(return_value=()))
    monkeypatch.setattr(UserRepository, "model_display_names", AsyncMock(return_value={}))
    monkeypatch.setattr(
        UserRepository,
        "composer_model_override",
        AsyncMock(side_effect=lambda user_id: state.composer),
    )
    monkeypatch.setattr(UserRepository, "vision_accept_refs", AsyncMock(return_value=()))
    monkeypatch.setattr(UserRepository, "set_default_model_profile", writes.set_default)
    monkeypatch.setattr(UserRepository, "enable_picker_refs", writes.enable_picker_refs)
    monkeypatch.setattr(UserRepository, "set_composer_model_override", writes.set_composer)

    monkeypatch.setattr(
        LlmModelProfileRepository,
        "list_for_user",
        AsyncMock(side_effect=lambda user_id, include_implicit=False: list(state.profiles)),
    )
    monkeypatch.setattr(
        LlmModelProfileRepository,
        "get",
        AsyncMock(
            side_effect=lambda profile_id, *, user_id: next(
                (row for row in state.profiles if row.id == profile_id and row.user_id == user_id),
                None,
            )
        ),
    )
    monkeypatch.setattr(LlmModelProfileRepository, "create", writes.create)
    monkeypatch.setattr(LlmModelProfileRepository, "update", writes.update)
    monkeypatch.setattr(LlmModelProfileRepository, "delete", writes.delete)

    monkeypatch.setattr(UserLlmProviderRepository, "list_for_user", AsyncMock(return_value=[]))
    monkeypatch.setattr(UserLlmProviderRepository, "first_for_user", AsyncMock(return_value=None))
    monkeypatch.setattr(UserLlmProviderRepository, "get", AsyncMock(return_value=None))

    async def _fake_user():
        return SimpleNamespace(user_id="fresh")

    async def _fake_db():
        yield None

    app.dependency_overrides[get_current_user] = _fake_user
    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[get_user_repo] = lambda: UserRepository(None)

    def install_gateway(rows: list[dict], *, status: int = 200) -> None:
        client = httpx.AsyncClient(transport=httpx.MockTransport(_handler(rows, status=status)))
        connection = magpie.MagpieConnection(client=client)
        monkeypatch.setattr(magpie, "magpie_connection", connection)
        monkeypatch.setattr(magpie_route, "magpie_connection", connection)

    yield SimpleNamespace(state=state, writes=writes, install_gateway=install_gateway)

    for dep in (get_current_user, get_db, get_user_repo):
        app.dependency_overrides.pop(dep, None)


async def _get(path: str) -> httpx.Response:
    from agentcore.main import app

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1"
    ) as client:
        return await client.get(path)


def _assert_no_writes(writes: SimpleNamespace) -> None:
    writes.set_default.assert_not_awaited()
    writes.enable_picker_refs.assert_not_awaited()
    writes.set_composer.assert_not_awaited()
    writes.create.assert_not_awaited()
    writes.update.assert_not_awaited()
    writes.delete.assert_not_awaited()


async def test_fresh_local_system_default_resolves_first_magpie_chat(local_wiring):
    local_wiring.install_gateway(
        [
            {"id": "images/only", "kind": "image"},
            {"id": FIRST, "kind": "chat", "context_window": 128000},
            {"id": SECOND, "kind": "chat", "context_window": 64000},
        ]
    )

    magpie_resp = await _get("/v1/users/me/magpie")
    assert magpie_resp.status_code == 200, magpie_resp.text
    assert magpie_resp.json()["state"] == "ready"
    assert magpie_resp.json()["model_count"] == 2

    first = await _get("/v1/users/me/models")
    assert first.status_code == 200, first.text
    body = first.json()
    assert [(m["id"], m["origin"], m["available"]) for m in body["models"]] == [
        (FIRST, "magpie", True),
        (SECOND, "magpie", True),
    ]
    assert body["current"]["id"] == FIRST
    assert body["current"]["origin"] == "magpie"
    assert body["composer_model"] is None

    assemblies = await _get("/v1/users/me/assemblies")
    assert assemblies.status_code == 200, assemblies.text
    listed = assemblies.json()
    assert listed["default_assembly_id"] == system_profile_default_id()
    default = next(row for row in listed["data"] if row["is_default"])
    assert default["id"] == system_profile_default_id()
    assert default["main"] == {
        "origin": "magpie",
        "provider_id": None,
        "model": FIRST,
    }

    # Repeated refreshes are idempotent: same answer, no persistence.
    second = await _get("/v1/users/me/models")
    assert second.json()["current"] == body["current"]
    again = await _get("/v1/users/me/assemblies")
    again_default = next(row for row in again.json()["data"] if row["is_default"])
    assert again_default["main"] == default["main"]
    assert local_wiring.state.user.default_assembly_id == system_profile_default_id()
    assert local_wiring.state.composer is None
    _assert_no_writes(local_wiring.writes)

    from agentcore.llm.resolve import ModelSelection, resolve_account_default_model

    selection = await resolve_account_default_model(None, "fresh")
    assert selection == ModelSelection(FIRST, "magpie", None)


async def test_explicit_magpie_selection_is_never_overwritten(local_wiring):
    row = SimpleNamespace(
        id="owned-1",
        user_id="fresh",
        name="Mine",
        kind="user",
        recipe=None,
        main_origin="magpie",
        main_model=SECOND,
        main_provider_id=None,
        worker_origin=None,
        worker_model=None,
        worker_provider_id=None,
        reasoning_effort=None,
        context_budget=None,
    )
    local_wiring.state.profiles = [row]
    local_wiring.state.user.default_assembly_id = "owned-1"
    local_wiring.install_gateway([{"id": FIRST, "kind": "chat"}, {"id": SECOND, "kind": "chat"}])

    catalog = (await _get("/v1/users/me/models")).json()
    assert catalog["current"]["id"] == SECOND
    assert catalog["current"]["origin"] == "magpie"

    assemblies = (await _get("/v1/users/me/assemblies")).json()
    default = next(r for r in assemblies["data"] if r["is_default"])
    assert default["main"] == {
        "origin": "magpie",
        "provider_id": None,
        "model": SECOND,
    }
    assert row.main_model == SECOND
    _assert_no_writes(local_wiring.writes)


@pytest.mark.parametrize("gateway_status", [503, 408, 429])
async def test_magpie_unavailable_keeps_empty_state_and_no_writes(local_wiring, gateway_status):
    local_wiring.install_gateway([], status=gateway_status)

    status = (await _get("/v1/users/me/magpie")).json()
    assert status["state"] == "unavailable"
    assert status["model_count"] == 0

    catalog = await _get("/v1/users/me/models")
    assert catalog.status_code == 200, catalog.text
    assert catalog.json()["current"]["id"] == ""
    assert [m for m in catalog.json()["models"] if m["origin"] == "magpie"] == []

    assemblies = await _get("/v1/users/me/assemblies")
    assert assemblies.status_code == 200, assemblies.text
    default = next(r for r in assemblies.json()["data"] if r["is_default"])
    assert default["main"] is None
    _assert_no_writes(local_wiring.writes)

    with pytest.raises(MagpieError) as exc:
        await LlmModelProfileService(None).expand("fresh", None)
    assert exc.value.state == "unavailable"


async def test_magpie_empty_catalog_keeps_empty_state_and_no_writes(local_wiring):
    local_wiring.install_gateway(
        [
            {"id": "images/only", "kind": "image"},
            {"id": "embed/only", "kind": "embedding"},
        ]
    )

    status = (await _get("/v1/users/me/magpie")).json()
    assert status["state"] == "empty_catalog"
    assert status["model_count"] == 0

    catalog = await _get("/v1/users/me/models")
    assert catalog.status_code == 200, catalog.text
    assert catalog.json()["current"]["id"] == ""
    assert catalog.json()["models"] == []

    assemblies = await _get("/v1/users/me/assemblies")
    assert assemblies.status_code == 200, assemblies.text
    default = next(r for r in assemblies.json()["data"] if r["is_default"])
    assert default["main"] is None
    _assert_no_writes(local_wiring.writes)

    with pytest.raises(MagpieError) as exc:
        await LlmModelProfileService(None).expand("fresh", None)
    assert exc.value.state == "empty_catalog"
