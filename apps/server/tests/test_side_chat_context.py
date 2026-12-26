"""Side chat reads the owner conversation window (Claude Code side chat shape)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

import agentcore.conversation.history as history_mod


class _EmptyJournalRepo:
    def __init__(self, _session: object) -> None:
        pass

    async def load_map(self, _ids: object) -> dict:
        return {}


def _msg(
    role: str,
    content: str,
    *,
    minutes: int = 0,
    usage: dict | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=f"{role}-{minutes}",
        role=role,
        content=content,
        created_at=datetime(2026, 1, 1, tzinfo=UTC) + timedelta(minutes=minutes),
        usage=usage,
        attachments=[],
        agent_mentions=[],
        evidence_ledger=None,
    )


def _conv(**kw) -> SimpleNamespace:
    base = dict(
        compaction_summary=None,
        compacted_through=None,
        deleted_at=None,
        side_chat_owner_id=None,
    )
    base.update(kw)
    return SimpleNamespace(**base)


def _wire(monkeypatch, *, convs: dict[str, SimpleNamespace], messages: dict[str, list]) -> None:
    class _FakeConvRepo:
        def __init__(self, _session):
            pass

        async def get_by_id_unscoped(self, conversation_id):
            return convs.get(conversation_id)

    class _FakeMsgRepo:
        def __init__(self, _session):
            pass

        async def list_recent(self, conversation_id, *, limit):
            return list(messages.get(conversation_id, []))[-limit:]

    monkeypatch.setattr(history_mod, "ConversationRepository", _FakeConvRepo)
    monkeypatch.setattr(history_mod, "MessageRepository", _FakeMsgRepo)
    monkeypatch.setattr("agentcore.db.repositories.TurnJournalRepository", _EmptyJournalRepo)


async def test_side_chat_window_prepends_owner_context(monkeypatch):
    convs = {"main": _conv(), "side": _conv(side_chat_owner_id="main")}
    messages = {
        "main": [
            _msg("user", "主对话问题", minutes=0),
            _msg("assistant", "主对话回答", minutes=1),
        ],
        "side": [
            _msg("user", "旁聊问题", minutes=2),
            _msg("assistant", "旁聊回答", minutes=3),
        ],
    }
    _wire(monkeypatch, convs=convs, messages=messages)

    out = await history_mod.load_chat_context(SimpleNamespace(), "side")

    assert out[0]["role"] == "assistant"
    assert "主对话" in out[0]["content"]
    contents = [item["content"] for item in out]
    assert contents.index("主对话回答") < contents.index("旁聊问题")
    assert out[-1]["content"] == "旁聊回答"


async def test_copied_side_chat_reads_only_its_own_snapshot(monkeypatch):
    convs = {
        "main": _conv(),
        "side": _conv(side_chat_owner_id="main", side_chat_context_copied=True),
    }
    messages = {
        "main": [
            _msg("user", "主对话问题", minutes=0),
            _msg("assistant", "主对话回答", minutes=1),
        ],
        "side": [
            _msg("user", "主对话问题", minutes=0),
            _msg("assistant", "主对话回答", minutes=1),
            _msg("user", "旁聊问题", minutes=2),
        ],
    }
    _wire(monkeypatch, convs=convs, messages=messages)

    out = await history_mod.load_chat_context(SimpleNamespace(), "side")

    assert [item["content"] for item in out] == [
        "主对话问题",
        "主对话回答",
        "旁聊问题",
    ]


async def test_copy_side_chat_history_skips_material_and_running(monkeypatch):
    from agentcore.db.repositories.messages import MessageRepository

    def _row(role, content, usage=None):
        return SimpleNamespace(
            id=f"{role}-{content}",
            role=role,
            content=content,
            reasoning_content=None,
            usage=usage,
            attachments=[],
            agent_mentions=[],
            citations=[],
            evidence_ledger=[],
            cost=None,
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )

    rows = [
        _row("user", "主问题"),
        _row("assistant", "主回答", {"status": "complete"}),
        _row("user", "材料", {"side_chat_delivery": {"request_id": "r1"}}),
        _row("assistant", "生成中", {"status": "running"}),
    ]

    class _Session:
        def __init__(self):
            self.added = []
            self.committed = False

        def add_all(self, items):
            self.added.extend(items)

        async def commit(self):
            self.committed = True

        async def flush(self):
            pass

    session = _Session()
    repo = MessageRepository(session)

    async def _list(_conversation_id):
        return rows

    monkeypatch.setattr(repo, "list_all_for_conversation", _list)

    count = await repo.copy_side_chat_history("main", "side")

    assert count == 2
    assert [message.content for message in session.added] == ["主问题", "主回答"]
    assert all(message.conversation_id == "side" for message in session.added)
    assert session.committed is True


async def test_main_window_keeps_auto_delivery_materials_for_the_model(monkeypatch):
    material = {"side_chat_delivery": {"request_id": "r1", "passive_context": True}}
    convs = {"main": _conv(), "side": _conv(side_chat_owner_id="main")}
    messages = {
        "main": [
            _msg("user", "主对话问题", minutes=0),
            _msg(
                "user",
                "[自动同步资料｜来源会话 side｜消息 x｜conclusion]\n以下是引用资料\n\n旁聊结论",
                minutes=1,
                usage=material,
            ),
            _msg("assistant", "主对话回答", minutes=2),
        ],
        "side": [],
    }
    _wire(monkeypatch, convs=convs, messages=messages)

    out = await history_mod.load_chat_context(SimpleNamespace(), "main")
    text = "\n".join(str(item.get("content") or "") for item in out)

    assert "旁聊结论" in text, "旁聊回答自动进入主对话模型窗口"


async def test_side_chat_window_skips_auto_delivery_materials(monkeypatch):
    material = {"side_chat_delivery": {"request_id": "r1", "passive_context": True}}
    convs = {"main": _conv(), "side": _conv(side_chat_owner_id="main")}
    messages = {
        "main": [
            _msg("user", "主对话问题", minutes=0),
            _msg(
                "user",
                "[自动同步资料｜来源会话 side｜消息 x｜task]\n以下是引用资料\n\n旁聊问题",
                minutes=1,
                usage=material,
            ),
            _msg("assistant", "主对话回答", minutes=2),
        ],
        "side": [
            _msg(
                "user",
                "[自动同步资料｜来源会话 main｜消息 y｜task]\n以下是引用资料\n\n主对话问题",
                minutes=3,
                usage=material,
            ),
            _msg("user", "旁聊问题", minutes=4),
            _msg("assistant", "旁聊回答", minutes=5),
        ],
    }
    _wire(monkeypatch, convs=convs, messages=messages)

    out = await history_mod.load_chat_context(SimpleNamespace(), "side")
    text = "\n".join(str(item.get("content") or "") for item in out)

    assert "自动同步资料" not in text
    assert "主对话问题" in text
    assert "旁聊问题" in text


async def test_main_window_unchanged_without_side_owner(monkeypatch):
    convs = {"main": _conv()}
    messages = {
        "main": [
            _msg("user", "主对话问题", minutes=0),
            _msg("assistant", "主对话回答", minutes=1),
        ]
    }
    _wire(monkeypatch, convs=convs, messages=messages)

    out = await history_mod.load_chat_context(SimpleNamespace(), "main")

    assert [item["content"] for item in out] == ["主对话问题", "主对话回答"]


@pytest.mark.parametrize("owner", [None, "missing", "deleted"])
async def test_side_chat_window_falls_back_to_own_history(monkeypatch, owner):
    convs = {"side": _conv(side_chat_owner_id="owner")}
    if owner is None:
        convs["side"].side_chat_owner_id = None
    elif owner == "deleted":
        convs["owner"] = _conv(deleted_at=datetime(2026, 1, 1, tzinfo=UTC))
    messages = {
        "side": [_msg("user", "旁聊问题", minutes=0)],
        "owner": [_msg("user", "主对话问题", minutes=1)],
    }
    _wire(monkeypatch, convs=convs, messages=messages)

    out = await history_mod.load_chat_context(SimpleNamespace(), "side")

    assert [item["content"] for item in out] == ["旁聊问题"]


def test_projected_detail_marks_auto_delivery_material_origin():
    from agentcore.api.routes.conversations.messages import _project_message_detail

    def _row(usage):
        return SimpleNamespace(
            id="m1",
            conversation_id="c1",
            role="user",
            content="[自动同步资料｜来源会话 main｜消息 x｜task]\n以下是引用资料\n\n继续",
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
            reasoning_content=None,
            trace_id=None,
            attachments=[],
            agent_mentions=[],
            citations=[],
            evidence_ledger=[],
            usage=usage,
        )

    material = _project_message_detail(
        _row({"side_chat_delivery": {"request_id": "r1", "passive_context": True}}),
        journal_rows=[],
        segments=[],
        slim=True,
    )
    assert material.origin == "side_chat_delivery"

    plain = _project_message_detail(
        _row(None), journal_rows=[], segments=[], slim=True
    )
    assert plain.origin is None
