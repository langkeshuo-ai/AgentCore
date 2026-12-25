"""Five corners where a small regression silently changes production numbers.

Each test pins a boundary that is easy to get wrong without any exception:
token-budget arithmetic, fold-cut recency, redaction accounting, bounded-queue
eviction, and wire-catalog validation.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from agentcore.conversation.compact_prompt import recency_keep_index
from agentcore.conversation.transcript import (
    CLEARED_TOOL_RESULT,
    _clear_stale_tool_results,
)
from agentcore.llm.turn_catalog import catalog_from_wire
import agentcore.runtime.events.sink as sink_mod
from agentcore.runtime.events.chat import content_delta, error_event
from agentcore.runtime.events.sink import (
    EventSink,
    _bounded_put,
    _keep_live_settle_event,
)
from agentcore.runtime.journal.failure_pack import (
    locate_failure_pack,
    write_journal_failure_pack,
)


def _assistant(tcid: str) -> dict:
    return {
        "role": "assistant",
        "content": "",
        "tool_calls": [
            {
                "id": tcid,
                "type": "function",
                "function": {"name": "read", "arguments": "{}"},
            }
        ],
    }


def _tool(tcid: str, content: str) -> dict:
    return {"role": "tool", "content": content, "tool_call_id": tcid}


def _rounds(*contents: str) -> list[dict]:
    rows: list[dict] = []
    for index, content in enumerate(contents):
        rows.append(_assistant(f"c{index}"))
        rows.append(_tool(f"c{index}", content))
    return rows


def test_clear_stale_tool_results_budget_boundaries() -> None:
    """Clearing is span-granular, stops at the next span, and never touches the newest."""
    # 3 rounds × 100 CJK tokens = 300; CLEARED_TOOL_RESULT is 30 tokens.
    rows = _rounds("字" * 100, "字" * 100, "字" * 100)

    # Exact fit: total == budget must not clear anything.
    assert _clear_stale_tool_results(rows, token_budget=300) == rows

    # One token over: only the oldest round is cleared; 300 + 30 - 100 = 230 <= 299.
    out = _clear_stale_tool_results(rows, token_budget=299)
    assert [row["content"] for row in out if row["role"] == "tool"] == [
        CLEARED_TOOL_RESULT,
        "字" * 100,
        "字" * 100,
    ]

    # 230 > 229, so the second round is cleared too; the newest stays verbatim.
    out = _clear_stale_tool_results(rows, token_budget=229)
    assert [row["content"] for row in out if row["role"] == "tool"] == [
        CLEARED_TOOL_RESULT,
        CLEARED_TOOL_RESULT,
        "字" * 100,
    ]

    # Newest round alone over budget: still verbatim; only older rounds clear.
    two = _rounds("字" * 10, "字" * 100)
    out = _clear_stale_tool_results(two, token_budget=5)
    assert [row["content"] for row in out if row["role"] == "tool"] == [
        CLEARED_TOOL_RESULT,
        "字" * 100,
    ]

    # Single round: no older span exists, so even budget 0 leaves it untouched.
    one = _rounds("字" * 100)
    assert _clear_stale_tool_results(one, token_budget=0) == one

    # Negative budget is a no-op (not "clear everything").
    assert _clear_stale_tool_results(rows, token_budget=-1) == rows


def test_recency_keep_index_zero_tokens_empty_and_journals() -> None:
    """Fold-cut keeps the latest user turn; zero-token turns and journals are counted."""
    assert recency_keep_index([], token_budget=100) == 0

    assistant_only = [
        SimpleNamespace(role="assistant", content="字" * 10, id="a1"),
        SimpleNamespace(role="assistant", content="字" * 10, id="a2"),
    ]
    assert recency_keep_index(assistant_only, token_budget=0) == 2

    batch = [
        SimpleNamespace(role="user", content="字" * 10, id="u1"),
        SimpleNamespace(role="assistant", content="字" * 10, id="a1"),
        SimpleNamespace(role="user", content="字" * 10, id="u2"),
        SimpleNamespace(role="assistant", content="字" * 10, id="a2"),
    ]
    # 40 tokens total: exact fit keeps everything; 39 drops the older turn.
    assert recency_keep_index(batch, token_budget=40) == 0
    assert recency_keep_index(batch, token_budget=39) == 2
    # Negative budget clamps to 0; latest user-led turn is always kept.
    assert recency_keep_index(batch, token_budget=-5) == 2

    # Zero-token turns fit even at budget 0 (strict >, not >=).
    empty = [
        SimpleNamespace(role="user", content="", id="u1"),
        SimpleNamespace(role="assistant", content="", id="a1"),
        SimpleNamespace(role="user", content="", id="u2"),
        SimpleNamespace(role="assistant", content="", id="a2"),
    ]
    assert recency_keep_index(empty, token_budget=0) == 0

    # A journal attached to a user row is ignored; an assistant journal is replayed.
    journal = [
        {
            "kind": "llm_call",
            "payload": {
                "run_id": "cap",
                "content": "",
                "tool_calls": [
                    {
                        "id": "c1",
                        "type": "function",
                        "function": {"name": "read", "arguments": "{}"},
                    }
                ],
            },
        },
        {
            "kind": "tool_call",
            "payload": {"run_id": "cap", "tool_call_id": "c1", "result": "字" * 400},
        },
    ]
    assert recency_keep_index(batch, token_budget=40, journals={"u1": journal}) == 0
    assert recency_keep_index(batch, token_budget=40, journals={"a1": []}) == 0
    assert recency_keep_index(batch, token_budget=40, journals={"a1": journal}) == 2
    assert recency_keep_index(batch, token_budget=1000, journals={"a1": journal}) == 0


def test_failure_pack_redaction_clip_and_row_accounting(tmp_path: Path) -> None:
    """Pack rows stay allowlisted, clipped at 240, counted honestly, and path-safe."""
    secret_user = "please write my diary SECRET_USER"
    secret_system = "You are the CEO. SECRET_SYSTEM"
    secret_body = "here is the full assistant reply SECRET_BODY"
    long_error = "e" * 241
    exact_tool = "t" * 240
    entries = [
        {
            "kind": "turn_started",
            "payload": {
                "system_prompt": secret_system,
                "user_message": secret_user,
                "model_profile": "chat",
                "history_len": 2,
            },
            "ts": "2026-01-01T00:00:00Z",
        },
        {
            "kind": "llm_call",
            "payload": {
                "run_id": "cap",
                "content": secret_body,
                "finish_reason": "error",
                "error": long_error,
                "tool_name": exact_tool,
                "usage": {"input": 3, "output": 4},
            },
            "ts": None,
        },
        {
            "kind": "tool_call",
            "payload": {
                "run_id": "cap",
                "tool_call_id": "c1",
                "result": secret_body,
                "success": False,
                "content": ["nested secret"],
            },
            "ts": None,
        },
        {"kind": "turn_end", "payload": {"finish_reason": "error"}, "ts": None},
    ]
    root = tmp_path / "packs"
    trace_id = "a" * 32
    write_journal_failure_pack(
        entries,
        message_id="m1",
        conversation_id="c1",
        trace_id=trace_id,
        packs_root=root,
    )

    out_dir = root / trace_id
    meta = json.loads((out_dir / "meta.json").read_text(encoding="utf-8"))
    lines = [
        json.loads(line)
        for line in (out_dir / "journal.redacted.jsonl")
        .read_text(encoding="utf-8")
        .splitlines()
        if line.strip()
    ]
    assert meta["journal"]["rows"] == len(lines) == len(entries)
    assert [row["seq"] for row in lines] == [0, 1, 2, 3]
    assert all(row["turn_id"] == "m1" for row in lines)

    dumped = (out_dir / "meta.json").read_text(encoding="utf-8") + (
        out_dir / "journal.redacted.jsonl"
    ).read_text(encoding="utf-8")
    for secret in (secret_user, secret_system, secret_body, "nested secret"):
        assert secret not in dumped

    started = lines[0]
    assert started["payload"]["model_profile"] == "chat"
    assert started["payload"]["history_len"] == 2
    assert "system_prompt" not in started["payload"]
    assert "user_message" not in started["payload"]
    assert started["_omitted_chars"] == len(secret_system) + len(secret_user)

    llm = lines[1]
    assert llm["payload"]["run_id"] == "cap"
    assert "content" not in llm["payload"]
    # 240 chars fit verbatim; 241 clips to 239 + ellipsis and reports 2 omitted.
    assert llm["payload"]["tool_name"] == exact_tool
    assert llm["payload"]["error"] == "e" * 239 + "…"
    assert llm["_omitted_chars"] == len(secret_body) + 2

    tool = lines[2]
    assert tool["payload"]["success"] is False
    assert "result" not in tool["payload"]
    assert "content" not in tool["payload"]
    assert tool["_omitted_chars"] == len(secret_body) + len('["nested secret"]')

    # Unsafe trace ids never escape the packs root and never write a pack.
    for bad in ("../escape", "a/b", ".", "..", "  "):
        write_journal_failure_pack(
            entries,
            message_id="m1",
            conversation_id="c1",
            trace_id=bad,
            packs_root=root,
        )
        assert locate_failure_pack(bad, packs_root=root) is None
    assert {child.name for child in root.iterdir()} == {trace_id}
    assert not (tmp_path / "escape").exists()


async def test_event_sink_bounded_queue_evicts_fluency_and_keeps_settle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bounded spool sheds oldest fluency, preserves order, and never drops settle."""
    queue: asyncio.Queue[object] = asyncio.Queue(maxsize=3)
    for index in range(5):
        _bounded_put(queue, f"f{index}", keep=lambda _item: False)
    assert [queue.get_nowait() for _ in range(3)] == ["f2", "f3", "f4"]

    # Settle frames stay while older fluency is evicted; incoming fluency is refused
    # only when the queue is already all settle frames.
    queue = asyncio.Queue(maxsize=2)
    keep_settle = lambda item: item.startswith("e")  # noqa: E731
    assert _bounded_put(queue, "e1", keep=keep_settle) is True
    assert _bounded_put(queue, "e2", keep=keep_settle) is True
    assert _bounded_put(queue, "f1", keep=keep_settle) is False
    assert queue.qsize() == 2
    assert _bounded_put(queue, "e3", keep=keep_settle) is False
    assert [queue.get_nowait() for _ in range(2)] == ["e2", "e3"]

    # EventSink spool: frames emitted before any subscriber are bounded and replay
    # in FIFO order through subscribe(backlog=True).
    monkeypatch.setattr(sink_mod, "_SUBSCRIBER_QUEUE_MAXSIZE", 3)
    sink = EventSink()
    for index in range(5):
        sink.emit(content_delta(f"d{index}"))
    sub = sink.subscribe(backlog=True)
    replayed = [await sub.get() for _ in range(3)]
    assert [event.payload["delta"] for event in replayed] == ["d2", "d3", "d4"]
    assert sink._queue.qsize() == 0

    # A settle frame survives later fluency pressure in the spool.
    sink = EventSink()
    sink.emit(content_delta("a"))
    sink.emit(content_delta("b"))
    sink.emit(error_event("E_TEST", "boom"))
    for delta in ("c", "d", "e"):
        sink.emit(content_delta(delta))
    sub = sink.subscribe(backlog=True)
    events = [await sub.get() for _ in range(3)]
    assert [event.type.value for event in events] == [
        "error",
        "content_delta",
        "content_delta",
    ]
    assert [event.payload.get("delta") for event in events[1:]] == ["d", "e"]

    # Direct keep predicate agrees with the sink's settle classification.
    assert _keep_live_settle_event(None) is True
    assert _keep_live_settle_event(error_event("E_TEST", "boom")) is True
    assert _keep_live_settle_event(content_delta("x")) is False


def test_catalog_from_wire_magpie_empty_current_id() -> None:
    """Magpie may have an empty current id; every other origin and every row may not."""
    magpie = catalog_from_wire(
        {
            "current": {"id": "  ", "origin": "magpie", "provider_id": ""},
            "byok_configured": False,
            "models": [
                {
                    "id": "team/route/model",
                    "origin": "magpie",
                    "display_name": "Gateway chat",
                    "vendor": "magpie",
                    "available": True,
                    "price": {"input": None, "output": 1.5},
                    "context_length": 100,
                }
            ],
        }
    )
    assert magpie.current.id == ""
    assert magpie.current.origin == "magpie"
    assert magpie.current.provider_id is None
    assert magpie.models[0].id == "team/route/model"
    assert magpie.models[0].price == {"output": "1.5"}
    assert magpie.models[0].available is True
    assert magpie.models[0].custom is False
    assert magpie.models[0].context_length == 100

    for origin in ("platform", "byok"):
        with pytest.raises(ValueError, match=r"^current\.id$"):
            catalog_from_wire(
                {"current": {"id": "   ", "origin": origin}, "models": []}
            )

    # The empty-id allowance is only for current; a magpie model row still needs id.
    with pytest.raises(ValueError, match=r"^id$"):
        catalog_from_wire(
            {
                "current": {"id": "", "origin": "magpie"},
                "models": [{"id": " ", "origin": "magpie"}],
            }
        )

    with pytest.raises(ValueError, match=r"^current$"):
        catalog_from_wire({"models": []})
    with pytest.raises(ValueError, match=r"^current\.origin$"):
        catalog_from_wire({"current": {"id": "m", "origin": "other"}, "models": []})
    with pytest.raises(ValueError, match=r"^models$"):
        catalog_from_wire({"current": {"id": "m", "origin": "platform"}, "models": {}})
    with pytest.raises(ValueError, match=r"^context_length$"):
        catalog_from_wire(
            {
                "current": {"id": "m", "origin": "platform"},
                "models": [
                    {"id": "m", "origin": "platform", "context_length": True}
                ],
            }
        )
    with pytest.raises(ValueError, match=r"^unavailable_reason$"):
        catalog_from_wire(
            {
                "current": {"id": "m", "origin": "platform"},
                "models": [
                    {
                        "id": "m",
                        "origin": "platform",
                        "unavailable_reason": {
                            "code": "unknown",
                            "required_protocol": "anthropic_messages",
                        },
                    }
                ],
            }
        )
