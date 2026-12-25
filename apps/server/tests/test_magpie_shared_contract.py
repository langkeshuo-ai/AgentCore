"""Shared anti-drift contract between Python discovery (agentcore.llm.magpie)
and the desktop CLI discovery module (apps/desktop/src/main/magpie-discovery.ts).

Both test suites read tests/fixtures/magpie_contract.json. Changing a rule or a
Chinese message on one side without the other turns one of these suites red.
"""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest

from agentcore.llm import magpie

FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "magpie_contract.json").read_text(encoding="utf-8")
)


@pytest.fixture(autouse=True)
def local_mode(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


def test_messages_match_shared_fixture():
    assert FIXTURE["messages"] == magpie._MESSAGES


@pytest.mark.parametrize("case", FIXTURE["chat_model"], ids=lambda c: str(c["row"]))
def test_chat_model_filter_matches_fixture(case):
    assert magpie.is_chat_model(case["row"]) is case["chat"]


@pytest.mark.parametrize("case", FIXTURE["loopback"], ids=lambda c: c["input"])
def test_loopback_origin_matches_fixture(case):
    if "expected" in case:
        assert magpie.loopback_origin(case["input"]) == case["expected"]
    else:
        with pytest.raises(ValueError):
            magpie.loopback_origin(case["input"])


@pytest.mark.parametrize("case", FIXTURE["port_discovery"], ids=lambda c: c["name"])
def test_port_discovery_matches_fixture(case, monkeypatch, tmp_path):
    base = tmp_path / "xdg"
    settings = base / "magpie" / "settings.json"
    if case.get("oversized"):
        settings.parent.mkdir(parents=True, exist_ok=True)
        settings.write_bytes(b"{" + b" " * 70000 + b"}")
    elif case.get("settings") is not None:
        settings.parent.mkdir(parents=True, exist_ok=True)
        settings.write_text(case["settings"], encoding="utf-8")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(base))
    expected = case["expected"]
    if "ports" in expected:
        assert magpie._settings_ports() == expected["ports"]
    else:
        with pytest.raises(magpie.MagpieError) as exc:
            magpie._settings_ports()
        assert exc.value.state == expected["state"]
        assert exc.value.message == FIXTURE["messages"][expected["state"]]


def _make_client(case: dict, calls: list[str]):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host in {"127.0.0.1", "::1"}
        assert request.headers["authorization"] == "Bearer magpie-agentcore"
        calls.append(request.url.path)
        path = request.url.path
        spec = case["hello"] if path == "/api/hello" else case["models"]
        status = spec.get("status", 200)
        headers = spec.get("headers", {})
        if "raw" in spec:
            return httpx.Response(status, content=spec["raw"].encode("utf-8"), headers=headers)
        if "body" in spec:
            return httpx.Response(status, json=spec["body"], headers=headers)
        return httpx.Response(status, headers=headers)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.parametrize("case", FIXTURE["connection"], ids=lambda c: c["name"])
async def test_connection_matches_fixture(case, monkeypatch):
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3425]))
    calls: list[str] = []
    async with _make_client(case, calls) as client:
        connection = magpie.MagpieConnection(client=client)
        result = await connection.status()
    expected = case["expected"]
    assert calls == expected["calls"]
    assert result["state"] == expected["state"]
    assert result["version"] == expected["version"]
    assert connection._origin == expected["origin"]
    if expected["state"] in {"ready", "empty_catalog"}:
        chat_ids = [
            row["id"] for row in connection._rows if magpie.is_chat_model(row)
        ]
        assert chat_ids == expected["model_ids"]
    assert result["message"] == FIXTURE["messages"][expected["state"]]


@pytest.mark.parametrize("case", FIXTURE["model_ids"], ids=lambda c: repr(c["id"])[:40])
async def test_model_id_validation_matches_fixture(case, monkeypatch):
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3425]))
    spec = {
        "hello": {"status": 200, "body": {"name": "magpie", "version": "fixture"}},
        "models": {"status": 200, "body": {"data": [{"id": case["id"]}]}},
    }
    async with _make_client(spec, []) as client:
        connection = magpie.MagpieConnection(client=client)
        result = await connection.status()
    assert result["state"] == ("ready" if case["valid"] else "incompatible")


async def test_model_messages_match_shared_fixture(monkeypatch):
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3425]))
    spec = {
        "hello": {"status": 200, "body": {"name": "magpie"}},
        "models": {"status": 200, "body": {"data": [{"id": "a/one"}, {"id": "b/two"}]}},
    }
    async with _make_client(spec, []) as client:
        connection = magpie.MagpieConnection(client=client)
        with pytest.raises(magpie.MagpieError) as exc:
            await connection.require_model("stale/model")
        assert exc.value.message == FIXTURE["model_messages"]["missing"]
