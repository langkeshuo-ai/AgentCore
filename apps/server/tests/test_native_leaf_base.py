"""Native protocol leaves share one base without collapsing their drifted hooks."""

from __future__ import annotations

import difflib
import inspect
import json
from pathlib import Path

import httpx
import pytest

from agentcore.llm.provider.anthropic import AnthropicMessagesProvider
from agentcore.llm.provider.native_leaf import NativeLeafBase
from agentcore.llm.provider.responses import OpenAIResponsesProvider


def test_native_leaves_share_base_and_keep_drifted_hooks():
    assert issubclass(AnthropicMessagesProvider, NativeLeafBase)
    assert issubclass(OpenAIResponsesProvider, NativeLeafBase)
    assert AnthropicMessagesProvider.path == "/messages"
    assert OpenAIResponsesProvider.path == "/responses"
    assert hasattr(AnthropicMessagesProvider, "list_models")
    assert not hasattr(OpenAIResponsesProvider, "list_models")

    anthropic_headers = inspect.signature(AnthropicMessagesProvider._call_headers)
    responses_headers = inspect.signature(OpenAIResponsesProvider._call_headers)
    assert "payload" in anthropic_headers.parameters
    assert "payload" not in responses_headers.parameters


def test_native_leaf_modules_are_not_near_duplicates():
    provider_dir = Path(__file__).resolve().parents[1] / "agentcore" / "llm" / "provider"
    anthropic = (provider_dir / "anthropic.py").read_text(encoding="utf-8")
    responses = (provider_dir / "responses.py").read_text(encoding="utf-8")
    ratio = difflib.SequenceMatcher(
        None, anthropic.splitlines(), responses.splitlines()
    ).ratio()
    assert ratio < 0.6


async def _mock_provider(provider_cls, handler):
    base_url = "http://example.invalid/v1"
    provider = provider_cls(name="user", api_key="k", base_url=base_url)
    await provider._client.aclose()
    provider._client = httpx.AsyncClient(
        base_url=base_url, transport=httpx.MockTransport(handler)
    )
    return provider


@pytest.mark.parametrize(
    ("provider_cls", "expected_path", "probe_keys", "tools_key"),
    [
        (
            AnthropicMessagesProvider,
            "/v1/messages",
            ("max_tokens", "messages"),
            "input_schema",
        ),
        (
            OpenAIResponsesProvider,
            "/v1/responses",
            ("max_output_tokens", "input"),
            "parameters",
        ),
    ],
)
async def test_probe_and_probe_tools_use_native_path_and_payload(
    provider_cls, expected_path, probe_keys, tools_key
):
    seen: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={})

    provider = await _mock_provider(provider_cls, handler)
    try:
        await provider.probe(model="m")
        assert await provider.probe_tools(model="m") is True
    finally:
        await provider.close()

    assert [path for path, _ in seen] == [expected_path, expected_path]
    probe_payload, tools_payload = seen[0][1], seen[1][1]
    assert probe_payload["model"] == "m"
    assert probe_payload["stream"] is False
    assert all(key in probe_payload for key in probe_keys)
    assert tools_payload["model"] == "m"
    assert tools_payload["stream"] is False
    assert tools_key in tools_payload["tools"][0]


@pytest.mark.parametrize(
    ("status", "expected"),
    [(200, True), (429, True), (400, False), (401, None), (404, None), (500, None)],
)
async def test_probe_tools_status_classification(status, expected):
    provider = await _mock_provider(
        AnthropicMessagesProvider,
        lambda request: httpx.Response(status, json={}),
    )
    try:
        assert await provider.probe_tools(model="m") is expected
    finally:
        await provider.close()


async def test_anthropic_list_models_parses_unique_ids():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/models"
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "claude-a"},
                    {"id": "claude-a"},
                    {"id": "claude-b"},
                    {"id": 3},
                ]
            },
        )

    provider = await _mock_provider(AnthropicMessagesProvider, handler)
    try:
        assert await provider.list_models() == ["claude-a", "claude-b"]
    finally:
        await provider.close()


@pytest.mark.parametrize(
    "provider_cls", [AnthropicMessagesProvider, OpenAIResponsesProvider]
)
async def test_clone_preserves_configuration(provider_cls):
    provider = provider_cls(
        name="user",
        api_key="k",
        base_url="http://example.invalid/v1",
        extra_headers={"X-Tenant": "t"},
        display_name="Custom",
        vendor_id="anthropic",
        provider_id="p1",
    )
    cloned = provider.clone()
    try:
        assert type(cloned) is provider_cls
        assert cloned is not provider
        assert cloned.name == "user"
        assert cloned.display_name == "Custom"
        assert cloned.base_url == "http://example.invalid/v1"
        assert cloned._vendor_id == "anthropic"
        assert cloned._provider_id == "p1"
        assert cloned._extra_headers == {"X-Tenant": "t"}
    finally:
        await provider.close()
        await cloned.close()


@pytest.mark.parametrize(
    "provider_cls", [AnthropicMessagesProvider, OpenAIResponsesProvider]
)
async def test_close_marks_instance_closed_without_closing_pooled_client(provider_cls):
    provider = provider_cls(
        name="user", api_key="k", base_url="http://example.invalid/v1"
    )
    client = provider._client
    await provider.close()
    assert provider._closed is True
    assert not client.is_closed
    await provider.close()
