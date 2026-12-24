"""Gateway discovery/cache contracts, with no real ports, profiles or suppliers.

[INPUT]: Production Magpie connection, isolated clock and HTTP MockTransport.
[OUTPUT]: Availability, cache, recovery and admission regression coverage.
[POS]: LLM boundary tests; no inference requests are emitted.
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from agentcore.llm import magpie


@pytest.fixture
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3456]))
    clock = SimpleNamespace(now=100.0)
    # Do not replace asyncio's process-wide monotonic clock.
    monkeypatch.setattr(magpie, "time", SimpleNamespace(monotonic=lambda: clock.now))
    return clock


def gateway(request, rows=None):
    assert request.url.host == "127.0.0.1"
    assert request.method == "GET"
    if request.url.path == "/api/hello":
        return httpx.Response(200, json={"name": "magpie", "version": "fixture"})
    assert request.url.path == "/v1/models"
    return httpx.Response(200, json={"data": rows if rows is not None else [{"id": "team/chat"}]})


async def test_cached_catalog_is_a_snapshot_and_refreshes_after_expiry(local):
    rows = [{"id": "team/first", "modalities": ["text"]}]
    calls = []

    def respond(request):
        calls.append(request.url.path)
        return gateway(request, rows)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        connection = magpie.MagpieConnection(client=client)
        snapshot = await connection.models()
        snapshot[0]["modalities"].append("image")
        rows[:] = [{"id": "team/second"}]
        assert await magpie.default_chat_model(connection) == "team/first"
        assert (await connection.models())[0]["modalities"] == ["text"]
        assert calls == ["/api/hello", "/v1/models"]
        local.now += 61
        assert await magpie.default_chat_model(connection) == "team/second"
        with pytest.raises(magpie.MagpieError, match="不会替换旧选择"):
            await connection.credentials("team/first")
        assert (await connection.credentials("team/second")).default_model == "team/second"
        assert calls == ["/api/hello", "/v1/models"] * 2


@pytest.mark.parametrize("fault", ["connect", "timeout", 503, 408, 429])
@pytest.mark.parametrize("path", ["/api/hello", "/v1/models"])
async def test_transient_discovery_fault_is_not_an_incompatible_version(local, fault, path):
    """Status consumers must guide retry, not an unnecessary Magpie update.

    The UI maps MAGPIE_INCOMPATIBLE to version/update guidance; discovery's
    unavailable state supplies retry guidance for temporary connection failures.
    """
    failing = True
    calls = []

    def respond(request):
        calls.append(request.url.path)
        if failing and request.url.path == path:
            if fault == "connect":
                raise httpx.ConnectError("fixture", request=request)
            if fault == "timeout":
                raise httpx.ReadTimeout("fixture", request=request)
            return httpx.Response(fault)
        return gateway(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        connection = magpie.MagpieConnection(client=client)
        result = await connection.status()
        assert result["state"] == "unavailable"
        with pytest.raises(magpie.MagpieError) as caught:
            await connection.credentials("team/chat")
        assert caught.value.code == "MAGPIE_UNAVAILABLE"
        assert result["model_count"] == 0
        count = len(calls)
        failing = False
        # Failure cache bounds repeated discovery; recovery occurs after its TTL.
        assert (await connection.status())["state"] == "unavailable"
        assert len(calls) == count
        local.now += 4
        assert (await connection.status())["state"] == "ready"
        credentials = await connection.credentials("team/chat")
        assert credentials.base_url == "http://127.0.0.1:3456/v1"
        assert credentials.default_model == "team/chat"
        assert len(calls) == count + 2


async def test_expired_success_does_not_serve_stale_credentials_during_outage(local):
    failing = False

    def respond(request):
        return httpx.Response(503) if failing else gateway(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        connection = magpie.MagpieConnection(client=client)
        await connection.credentials("team/chat")
        local.now += 61
        failing = True
        with pytest.raises(magpie.MagpieError) as caught:
            await connection.credentials("team/chat")
        assert caught.value.state == "unavailable"
        assert (await connection.status())["model_count"] == 0
        failing = False
        local.now += 4
        assert (await connection.credentials("team/chat")).source == "magpie"


async def test_concurrent_cold_and_expired_refresh_are_single_flight(local):
    calls = []

    async def respond(request):
        calls.append(request.url.path)
        await asyncio.sleep(0)
        return gateway(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        connection = magpie.MagpieConnection(client=client)
        for _ in range(2):
            results = await asyncio.gather(*(connection.status() for _ in range(20)))
            assert all(result["state"] == "ready" for result in results)
            local.now += 61
        assert calls == ["/api/hello", "/v1/models"] * 2
        assert magpie.discover_ports.await_count == 2


@pytest.mark.parametrize("status", [401, 403])
async def test_auth_failure_never_falls_back_to_another_port(local, monkeypatch, status):
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3456, 3425]))
    ports = []

    def respond(request):
        ports.append(request.url.port)
        return httpx.Response(status) if request.url.port == 3456 else gateway(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await magpie.MagpieConnection(client=client).status()
        assert result["state"] == "auth_required"
        assert ports == [3456]


async def test_unavailable_port_can_fall_back_only_after_identity_check(local, monkeypatch):
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3456, 3425]))
    calls = []

    def respond(request):
        calls.append((request.url.port, request.url.path))
        return httpx.Response(503) if request.url.port == 3456 else gateway(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        credentials = await magpie.MagpieConnection(client=client).credentials("team/chat")
        assert credentials.base_url == "http://127.0.0.1:3425/v1"
        assert calls == [(3456, "/api/hello"), (3425, "/api/hello"), (3425, "/v1/models")]


def test_discovery_uses_isolated_config_home_and_deduplicates_default(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    assert magpie._settings_ports() == [3425]
    config = tmp_path / "magpie" / "settings.json"
    config.parent.mkdir()
    config.write_text('{"port": 3456}', encoding="utf-8")
    assert magpie._settings_ports() == [3456, 3425]
    config.write_text('{"port": 3425}', encoding="utf-8")
    assert magpie._settings_ports() == [3425]
    config.write_text('{"port": true}', encoding="utf-8")
    with pytest.raises(magpie.MagpieError) as caught:
        magpie._settings_ports()
    assert caught.value.state == "incompatible"


async def test_concurrent_failure_is_cached_and_recovery_is_single_flight(local):
    failing = True
    calls = []

    async def respond(request):
        calls.append(request.url.path)
        await asyncio.sleep(0)
        return httpx.Response(503) if failing else gateway(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        connection = magpie.MagpieConnection(client=client)
        results = await asyncio.gather(*(connection.status() for _ in range(20)))
        assert all(result["state"] == "unavailable" for result in results)
        assert calls == ["/api/hello"]
        local.now += 4
        failing = False
        results = await asyncio.gather(*(connection.status() for _ in range(20)))
        assert all(result["state"] == "ready" for result in results)
        assert calls == ["/api/hello", "/api/hello", "/v1/models"]


async def test_cancelled_refresh_does_not_poison_the_next_call(local):
    entered = asyncio.Event()
    release = asyncio.Event()
    blocking = True

    async def respond(request):
        if blocking:
            entered.set()
            await release.wait()
        return gateway(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        connection = magpie.MagpieConnection(client=client)
        task = asyncio.create_task(connection.models())
        try:
            await asyncio.wait_for(entered.wait(), timeout=2)
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        blocking = False
        assert (await connection.credentials("team/chat")).default_model == "team/chat"
