"""The local gateway boundary uses the production discovery and credential seam."""

from unittest.mock import AsyncMock

import httpx
import pytest

from agentcore.llm import magpie


@pytest.fixture
def local_mode(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")
    monkeypatch.setattr(magpie, "discover_ports", AsyncMock(return_value=[3456]))


def handler(request: httpx.Request) -> httpx.Response:
    assert request.url.host == "127.0.0.1"
    assert request.headers["authorization"] == "Bearer magpie-agentcore"
    if request.url.path == "/api/hello":
        return httpx.Response(200, json={"name": "magpie", "version": "test"})
    assert request.url.path == "/v1/models"
    assert not request.url.params  # Magpie's default catalog contains chat models only.
    return httpx.Response(
        200,
        json={
            "data": [
                {"id": "route/team/model", "type": "model", "tool_call": True},
                {"id": "embed/local", "type": "model", "kind": "embedding"},
            ]
        },
    )


async def test_identity_then_catalog_and_opaque_credentials(local_mode):
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        connection = magpie.MagpieConnection(client=client)
        assert len(await connection.models()) == 2
        credentials = await connection.credentials("route/team/model")
        assert credentials.default_model == "route/team/model"
        assert credentials.source == "magpie"
        assert credentials.base_url == "http://127.0.0.1:3456/v1"
        assert credentials.api_key == "magpie-agentcore"
        assert (await connection.status())["state"] == "ready"


async def test_chat_catalog_does_not_request_unrelated_model_kinds(local_mode):
    calls = []

    def chat_catalog(request):
        calls.append(str(request.url))
        if request.url.path == "/api/hello":
            return httpx.Response(200, json={"name": "magpie", "version": "fixture"})
        # The real all-kind catalog can reuse an ID across non-chat kinds.
        rows = [{"id": "team/chat", "kind": "chat"}]
        if request.url.params:
            rows += [{"id": "asset/shared", "kind": "image"}] * 2
        return httpx.Response(200, json={"data": rows})

    async with httpx.AsyncClient(transport=httpx.MockTransport(chat_catalog)) as client:
        connection = magpie.MagpieConnection(client=client)
        assert (await connection.status())["state"] == "ready"
        assert (await connection.credentials("team/chat")).default_model == "team/chat"
        assert calls == ["http://127.0.0.1:3456/api/hello", "http://127.0.0.1:3456/v1/models"]


@pytest.mark.parametrize("kind", ["embedding", "image", "unknown", None, 7])
async def test_explicit_non_chat_kind_is_not_admitted(local_mode, kind):
    def catalog(request):
        if request.url.path == "/api/hello":
            return httpx.Response(200, json={"name": "magpie", "version": "fixture"})
        return httpx.Response(
            200, json={"data": [{"id": "team/non-chat", "type": "model", "kind": kind}]}
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(catalog)) as client:
        connection = magpie.MagpieConnection(client=client)
        assert (await connection.status())["state"] == "empty_catalog"
        with pytest.raises(magpie.MagpieError):
            await connection.credentials("team/non-chat")


async def test_no_random_choice_or_old_model_fallback(local_mode):
    def multi(request):
        response = handler(request)
        if request.url.path == "/v1/models":
            return httpx.Response(
                200,
                json={"data": [{"id": "a/one", "type": "chat"}, {"id": "b/two", "type": "chat"}]},
            )
        return response

    async with httpx.AsyncClient(transport=httpx.MockTransport(multi)) as client:
        connection = magpie.MagpieConnection(client=client)
        for choice in (None, "old-platform-model"):
            with pytest.raises(magpie.MagpieError):
                await connection.require_model(choice)


async def test_strict_local_blocks_before_any_request(local_mode, monkeypatch):
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "strict_local")
    calls = []

    def capture(request):
        calls.append(request)
        return handler(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(capture)) as client:
        connection = magpie.MagpieConnection(client=client)
        with pytest.raises(magpie.MagpieError, match="严格"):
            await connection.credentials("route/team/model")
        assert calls == []


@pytest.mark.parametrize(
    "bad",
    [
        "https://example.com:3425",
        "http://192.168.1.1:3425",
        "http://u:p@127.0.0.1:3425",
        "http://127.0.0.1:3425/?key=x",
        "http://localhost.attacker.invalid:3425",
    ],
)
def test_runtime_url_boundary_rejects_remote_and_secret_urls(bad):
    with pytest.raises(ValueError):
        magpie.loopback_origin(bad)


@pytest.mark.parametrize(
    "source,expected",
    [
        ("http://0.0.0.0:3456", "http://127.0.0.1:3456"),
        ("http://[::]:3456", "http://127.0.0.1:3456"),
        ("http://[::1]:3456", "http://[::1]:3456"),
    ],
)
def test_bind_addresses_only_normalize_to_loopback(source, expected):
    assert magpie.loopback_origin(source) == expected


@pytest.mark.parametrize(
    "status,state", [(401, "auth_required"), (503, "unavailable"), (302, "incompatible")]
)
async def test_refusal_and_redirect_never_load_catalog(local_mode, status, state):
    calls = []

    def refuse(request):
        calls.append(request.url.path)
        return httpx.Response(status, headers={"location": "https://invalid.example"})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(refuse), follow_redirects=False
    ) as client:
        connection = magpie.MagpieConnection(client=client)
        result = await connection.status()
        assert result["state"] == state
        assert "/v1/models" not in calls


async def test_wrong_identity_and_malformed_catalog_fail_closed(local_mode):
    for wrong_identity in (True, False):

        def malformed(request, *, wrong_identity=wrong_identity):
            if request.url.path == "/api/hello":
                return httpx.Response(200, json={"name": "other" if wrong_identity else "magpie"})
            return httpx.Response(200, json={"data": [{"id": ""}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(malformed)) as client:
            result = await magpie.MagpieConnection(client=client).status()
            assert result["state"] == "incompatible"


async def test_catalog_cache_avoids_repeated_cli_or_http(local_mode):
    calls = []

    def capture(request):
        calls.append(request.url.path)
        return handler(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(capture)) as client:
        connection = magpie.MagpieConnection(client=client)
        await connection.models()
        await connection.models()
        await connection.credentials("route/team/model")
        assert calls == ["/api/hello", "/v1/models"]
        magpie.discover_ports.assert_awaited_once()
