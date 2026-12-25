"""Sidecar prefers cloud-assembled history unless the caller already confirmed one."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from agentcore.account.credentials import AccountCloudError, AccountCredentials
from agentcore.sidecar.chat_history import coerce_history_rows, resolve_sidecar_turn_history

pytestmark = pytest.mark.anyio


def test_coerce_history_rows_keeps_ledger_drops_junk():
    rows = coerce_history_rows(
        [
            {"role": "user", "content": "a"},
            {"role": "assistant", "content": "b", "evidence_ledger": [{"id": "1"}]},
            {"role": "system", "content": "no"},
            {"role": "user"},
            "x",
        ]
    )
    assert rows == [
        {"role": "user", "content": "a"},
        {"role": "assistant", "content": "b", "evidence_ledger": [{"id": "1"}]},
    ]


def test_coerce_history_rows_keeps_tool_rounds():
    rows = coerce_history_rows(
        [
            {
                "role": "assistant",
                "content": "看",
                "tool_calls": [{"id": "c1", "function": {"name": "read", "arguments": "{}"}}],
                "reasoning_content": "想",
            },
            {"role": "tool", "content": "正文", "tool_call_id": "c1"},
            {"role": "tool", "content": "缺 id"},
            {"role": "system", "content": "no"},
        ]
    )
    assert rows[0]["tool_calls"][0]["id"] == "c1"
    assert rows[0]["reasoning_content"] == "想"
    assert rows[1] == {"role": "tool", "content": "正文", "tool_call_id": "c1"}
    assert len(rows) == 2


async def test_resolve_uses_fallback_without_creds():
    out = await resolve_sidecar_turn_history(
        "c1",
        creds=None,
        fallback=[{"role": "user", "content": "stamped"}],
    )
    assert out == [{"role": "user", "content": "stamped"}]


async def test_resolve_skips_cloud_when_not_prefer_cloud(monkeypatch):
    async def _ok(*_a, **_k):
        raise AssertionError("cloud must not be called")

    monkeypatch.setattr("agentcore.sidecar.chat_history.cloud_chat_context", _ok)
    out = await resolve_sidecar_turn_history(
        "c1",
        creds=AccountCredentials(api_key="k", base_url="https://x/v1/account"),
        fallback=[{"role": "user", "content": "desktop"}],
        prefer_cloud=False,
    )
    assert out == [{"role": "user", "content": "desktop"}]


async def test_resolve_skips_cloud_for_confirmed_empty_when_not_prefer_cloud(monkeypatch):
    calls = {"n": 0}

    async def _ok(*_a, **_k):
        calls["n"] += 1
        return {"history": [{"role": "user", "content": "should-not"}]}

    monkeypatch.setattr("agentcore.sidecar.chat_history.cloud_chat_context", _ok)
    out = await resolve_sidecar_turn_history(
        "c1",
        creds=AccountCredentials(api_key="k", base_url="https://x/v1/account"),
        fallback=[],
        prefer_cloud=False,
    )
    assert out == []
    assert calls["n"] == 0


async def test_resolve_prefers_cloud(monkeypatch):
    async def _ok(creds, *, conversation_id):
        assert conversation_id == "c1"
        assert creds.api_key == "k"
        return {"history": [{"role": "assistant", "content": "from-cloud"}]}

    monkeypatch.setattr("agentcore.sidecar.chat_history.cloud_chat_context", _ok)
    out = await resolve_sidecar_turn_history(
        "c1",
        creds=AccountCredentials(api_key="k", base_url="https://x/v1/account"),
        fallback=[{"role": "user", "content": "stamped"}],
    )
    assert out == [{"role": "assistant", "content": "from-cloud"}]


async def test_resolve_falls_back_on_cloud_error(monkeypatch):
    async def _boom(*_a, **_k):
        raise AccountCloudError("down", code="account_cloud_unreachable")

    monkeypatch.setattr("agentcore.sidecar.chat_history.cloud_chat_context", _boom)
    out = await resolve_sidecar_turn_history(
        "c1",
        creds=AccountCredentials(api_key="k", base_url="https://x/v1/account"),
        fallback=[{"role": "user", "content": "stamped"}],
    )
    assert out == [{"role": "user", "content": "stamped"}]


async def test_resolve_raises_when_cloud_fails_without_confirmed_fallback(monkeypatch):
    from agentcore.sidecar.chat_history import ChatContextUnavailableError

    calls = {"n": 0}

    async def _boom(*_a, **_k):
        calls["n"] += 1
        raise AccountCloudError("down", code="account_cloud_unreachable")

    monkeypatch.setattr("agentcore.sidecar.chat_history.cloud_chat_context", _boom)
    with pytest.raises(ChatContextUnavailableError, match="未能加载对话历史"):
        await resolve_sidecar_turn_history(
            "c1",
            creds=AccountCredentials(api_key="k", base_url="https://x/v1/account"),
            fallback=None,
        )
    assert calls["n"] == 1


async def test_resolve_keeps_confirmed_empty_fallback_on_cloud_error(monkeypatch):
    async def _boom(*_a, **_k):
        raise AccountCloudError("down", code="account_cloud_unreachable")

    monkeypatch.setattr("agentcore.sidecar.chat_history.cloud_chat_context", _boom)
    out = await resolve_sidecar_turn_history(
        "c1",
        creds=AccountCredentials(api_key="k", base_url="https://x/v1/account"),
        fallback=[],
    )
    assert out == []


async def test_resolve_retries_server_error_then_succeeds(monkeypatch):
    calls = {"n": 0}

    async def _flaky(*_a, **_k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise AccountCloudError("5xx", code="account_cloud_server")
        return {"history": [{"role": "user", "content": "after-retry"}]}

    monkeypatch.setattr("agentcore.sidecar.chat_history.cloud_chat_context", _flaky)
    out = await resolve_sidecar_turn_history(
        "c1",
        creds=AccountCredentials(api_key="k", base_url="https://x/v1/account"),
        fallback=None,
    )
    assert out == [{"role": "user", "content": "after-retry"}]
    assert calls["n"] == 2


async def test_assemble_owned_chat_context_404(monkeypatch):
    from agentcore.conversation.chat_context import assemble_owned_chat_context
    from agentcore.core.errors import NotFoundError

    class _Repo:
        def __init__(self, _session):
            pass

        async def get_by_id(self, *_a, **_k):
            return None

    monkeypatch.setattr(
        "agentcore.conversation.chat_context.ConversationRepository",
        _Repo,
    )
    with pytest.raises(NotFoundError):
        await assemble_owned_chat_context(SimpleNamespace(), "c1", user_id="u1")


async def test_assemble_owned_chat_context_reads_saved_window_without_compaction(monkeypatch):
    """History is readable even when the optional LLM summarizer is slow or down."""
    from agentcore.conversation.chat_context import assemble_owned_chat_context

    conv = SimpleNamespace(mode="normal")

    class _Repo:
        def __init__(self, _session):
            pass

        async def get_by_id(self, *_a, **_k):
            return conv

    class _Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return False

    raw_rows = [
        {"role": "assistant", "content": "已有摘要"},
        {"role": "user", "content": "最近一条"},
        {"role": "assistant", "content": "最近回复"},
    ]
    compact_calls = []
    model_calls = []

    async def _forbidden_compaction(*_a, **_k):
        compact_calls.append(1)
        raise AssertionError("read path must not wait for optional LLM summarization")

    async def _forbidden_model_resolve(*_a, **_k):
        model_calls.append(1)
        raise AssertionError("read path must not resolve a model for compaction")

    async def _load(session, conversation_id):
        assert isinstance(session, _Session)
        assert conversation_id == "c1"
        return raw_rows

    monkeypatch.setattr("agentcore.conversation.chat_context.ConversationRepository", _Repo)
    monkeypatch.setattr("agentcore.conversation.chat_context.async_session_factory", _Session)
    monkeypatch.setattr("agentcore.conversation.chat_context.load_chat_context", _load)
    monkeypatch.setattr(
        "agentcore.conversation.chat_context.compact_before_turn",
        _forbidden_compaction,
        raising=False,
    )
    monkeypatch.setattr(
        "agentcore.conversation.chat_context.resolve_conversation_model_selection",
        _forbidden_model_resolve,
        raising=False,
    )

    assert await assemble_owned_chat_context(_Session(), "c1", user_id="u1") == raw_rows
    assert compact_calls == []
    assert model_calls == []
