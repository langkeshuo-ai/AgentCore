"""Journal-only failure pack: redacted files, skip non-failures, never raise."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

from agentcore.runtime.journal.failure_pack import (
    FAILURE_PACK_SCHEMA,
    HEAD_ROWS,
    MAX_PACK_ROWS,
    TAIL_ROWS,
    locate_failure_pack,
    write_journal_failure_pack,
)
from agentcore.runtime.journal.persist import persist_turn_journal

_SECRET_USER = "please write my diary SECRET_USER"
_SECRET_PROMPT = "You are the CEO. User said SECRET_PROMPT"
_SECRET_BODY = "here is the full assistant reply"

_ERROR_ENTRIES = [
    {
        "kind": "turn_started",
        "payload": {
            "system_prompt": _SECRET_PROMPT,
            "user_message": _SECRET_USER,
            "model_profile": "chat",
            "history_len": 2,
        },
        "ts": None,
    },
    {
        "kind": "llm_call",
        "payload": {
            "run_id": "cap",
            "content": _SECRET_BODY,
            "finish_reason": "stop",
            "usage": {"input": 3, "output": 4},
        },
        "ts": None,
    },
    {"kind": "turn_end", "payload": {"finish_reason": "error"}, "ts": None},
]


def _assert_no_secrets(text: str) -> None:
    assert _SECRET_USER not in text
    assert _SECRET_PROMPT not in text
    assert _SECRET_BODY not in text
    assert "diary" not in text
    assert "full assistant reply" not in text


def _fake_persist_session(monkeypatch):
    class Repo:
        def __init__(self, _s):
            pass

        async def record(self, **_kw) -> None:
            return None

        async def append(self, *, turn_id, seq, conversation_id, trace_id, entry) -> int:
            del turn_id, conversation_id, trace_id, entry
            return seq if seq is not None else 0

    class Session:
        async def rollback(self):
            pass

    monkeypatch.setattr("agentcore.db.repositories.TurnJournalRepository", Repo)
    monkeypatch.setattr("agentcore.config.settings.observability_span_export_enabled", False)
    return Session()


def test_error_writes_meta_and_redacted_without_user_text(tmp_path: Path) -> None:
    root = tmp_path / "packs"
    tid = "a" * 32
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    out = root / tid
    meta_path = out / "meta.json"
    journal_path = out / "journal.redacted.jsonl"
    assert meta_path.is_file()
    assert journal_path.is_file()
    assert not (out / "decision_spine.json").exists()
    assert not (out / "timeline.jsonl").exists()

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    assert meta["schema_version"] == FAILURE_PACK_SCHEMA
    assert meta["kind"] == "journal_only"
    assert meta["finish_reason"] == "error"
    assert meta["trace_id"] == tid
    assert meta["journal"]["mode"] == "redacted"
    assert set(meta["files"]) == {"journal.redacted.jsonl", "meta.json"}

    dumped = meta_path.read_text(encoding="utf-8") + journal_path.read_text(encoding="utf-8")
    _assert_no_secrets(dumped)
    rows = [
        json.loads(line)
        for line in journal_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert len(rows) == 3
    started = next(r for r in rows if r["kind"] == "turn_started")
    assert started["payload"]["model_profile"] == "chat"
    assert "user_message" not in started["payload"]
    llm = next(r for r in rows if r["kind"] == "llm_call")
    assert llm["payload"]["run_id"] == "cap"
    assert "content" not in llm["payload"]


def test_end_turn_does_not_write(tmp_path: Path) -> None:
    root = tmp_path / "packs"
    write_journal_failure_pack(
        [
            {"kind": "run_plan", "payload": {}},
            {"kind": "turn_end", "payload": {"finish_reason": "end_turn"}},
        ],
        message_id="m1",
        conversation_id="c1",
        trace_id="b" * 32,
        packs_root=root,
    )
    assert not root.exists() or not any(root.iterdir())


def test_write_error_does_not_raise(tmp_path: Path, monkeypatch) -> None:
    def _boom(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr(
        "agentcore.runtime.journal.failure_pack._write_jsonl",
        _boom,
    )
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id="c" * 32,
        packs_root=tmp_path / "packs",
    )


def test_missing_trace_skips(tmp_path: Path) -> None:
    root = tmp_path / "packs"
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=None,
        packs_root=root,
    )
    assert not root.exists() or not any(root.iterdir())


def test_gc_drops_packs_older_than_ttl(tmp_path: Path, monkeypatch) -> None:
    seen: list[tuple[str, dict]] = []

    def _info(event, **kw):
        seen.append((event, kw))

    monkeypatch.setattr(
        "agentcore.runtime.journal.failure_pack.logger.info",
        _info,
    )
    root = tmp_path / "packs"
    stale = root / "oldpack"
    stale.mkdir(parents=True)
    (stale / "meta.json").write_text("{}\n", encoding="utf-8")
    old = time.time() - 31 * 86400
    os.utime(stale, (old, old))
    tid = "d" * 32
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    assert not stale.exists()
    assert (root / tid / "meta.json").is_file()
    expired = [kw for ev, kw in seen if ev == "journal.failure_pack_gc_expired"]
    assert expired
    assert expired[0]["trace_id"] == "oldpack"


def test_locate_and_format_auto_pack_line(tmp_path: Path) -> None:
    from agentcore.runtime.journal.failure_pack import (
        failure_pack_pointer,
        format_auto_pack_line,
        locate_failure_pack,
    )

    tid = "e" * 32
    root = tmp_path / "packs"
    assert locate_failure_pack(tid, packs_root=root) is None
    assert format_auto_pack_line(tid, packs_root=root) is None
    assert failure_pack_pointer(tid, packs_root=root) is None
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    found = locate_failure_pack(tid, packs_root=root)
    assert found == root / tid
    line = format_auto_pack_line(tid, packs_root=root)
    assert line is not None
    assert "logs/packs/" + tid in line.replace("\\", "/")
    assert "无原文" in line
    pointer = failure_pack_pointer(tid, packs_root=root)
    assert pointer == {"kind": "journal_only", "path": f"logs/packs/{tid}"}
    assert locate_failure_pack("not-a-trace", packs_root=root) is None


async def test_persist_error_closer_calls_write_pack(monkeypatch) -> None:
    session = _fake_persist_session(monkeypatch)
    calls: list[dict] = []

    def _capture(entries, *, message_id, conversation_id, trace_id, packs_root=None):
        del packs_root
        calls.append(
            {
                "finish": (entries[-1].get("payload") or {}).get("finish_reason"),
                "message_id": message_id,
                "conversation_id": conversation_id,
                "trace_id": trace_id,
            }
        )

    monkeypatch.setattr(
        "agentcore.runtime.journal.failure_pack.write_journal_failure_pack",
        _capture,
    )
    await persist_turn_journal(
        session,  # type: ignore[arg-type]
        message_id="m1",
        conversation_id="c1",
        trace_id="e" * 32,
        entries=_ERROR_ENTRIES,
    )
    assert calls == [
        {
            "finish": "error",
            "message_id": "m1",
            "conversation_id": "c1",
            "trace_id": "e" * 32,
        }
    ]


async def test_persist_end_turn_does_not_call_write_pack(monkeypatch) -> None:
    session = _fake_persist_session(monkeypatch)
    calls: list[object] = []
    monkeypatch.setattr(
        "agentcore.runtime.journal.failure_pack.write_journal_failure_pack",
        lambda *a, **k: calls.append((a, k)),
    )
    await persist_turn_journal(
        session,  # type: ignore[arg-type]
        message_id="m1",
        conversation_id="c1",
        trace_id="f" * 32,
        entries=[
            {"kind": "run_plan", "payload": {}},
            {"kind": "turn_end", "payload": {"finish_reason": "end_turn"}},
        ],
    )
    assert calls == []


async def test_persist_pack_write_error_does_not_raise(monkeypatch) -> None:
    session = _fake_persist_session(monkeypatch)

    def _boom(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr(
        "agentcore.runtime.journal.failure_pack.write_journal_failure_pack",
        _boom,
    )
    await persist_turn_journal(
        session,  # type: ignore[arg-type]
        message_id="m1",
        conversation_id="c1",
        trace_id="g" * 32,
        entries=_ERROR_ENTRIES,
    )


def test_default_packs_root_follows_log_file(tmp_path, monkeypatch) -> None:
    from agentcore.config import PROJECT_ROOT, settings
    from agentcore.runtime.journal.failure_pack import _default_packs_root

    monkeypatch.setattr(settings, "log_file", str(tmp_path / "prod.jsonl"))
    assert _default_packs_root() == tmp_path / "packs"

    monkeypatch.setattr(settings, "log_file", "logs/dev.jsonl")
    assert _default_packs_root() == PROJECT_ROOT / "logs" / "packs"

    monkeypatch.setattr(settings, "log_file", "")
    assert _default_packs_root() == PROJECT_ROOT / "logs" / "packs"


def _read_rows(out_dir: Path) -> list[dict]:
    return [
        json.loads(line)
        for line in (out_dir / "journal.redacted.jsonl").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def _error_entries(total: int) -> list[dict]:
    entries = [
        {"kind": "llm_call", "payload": {"run_id": f"r{i}"}, "ts": None}
        for i in range(total - 1)
    ]
    entries.append({"kind": "turn_end", "payload": {"finish_reason": "error"}, "ts": None})
    return entries


def test_rows_over_cap_keeps_head_and_tail(tmp_path: Path) -> None:
    root = tmp_path / "packs"
    tid = "1" * 32
    total = MAX_PACK_ROWS + 300
    write_journal_failure_pack(
        _error_entries(total),
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )

    out_dir = root / tid
    meta = json.loads((out_dir / "meta.json").read_text(encoding="utf-8"))
    rows = _read_rows(out_dir)
    assert len(rows) == MAX_PACK_ROWS == HEAD_ROWS + TAIL_ROWS
    assert meta["rows_total"] == total
    assert meta["rows_kept"] == MAX_PACK_ROWS
    assert meta["truncated"] is True
    assert meta["truncation"] == {
        "head_rows": HEAD_ROWS,
        "tail_rows": TAIL_ROWS,
        "rows_dropped": total - MAX_PACK_ROWS,
    }
    assert meta["journal"]["rows"] == MAX_PACK_ROWS

    assert [row["seq"] for row in rows[:HEAD_ROWS]] == list(range(HEAD_ROWS))
    assert [row["seq"] for row in rows[HEAD_ROWS:]] == list(range(total - TAIL_ROWS, total))
    assert rows[0]["payload"]["run_id"] == "r0"
    assert rows[-1]["kind"] == "turn_end"
    kept_seqs = {row["seq"] for row in rows}
    assert HEAD_ROWS not in kept_seqs
    assert total - TAIL_ROWS - 1 not in kept_seqs


def test_rows_at_cap_not_truncated_and_one_over_truncates(tmp_path: Path) -> None:
    root = tmp_path / "packs"
    for offset, expected_truncated in ((0, False), (1, True)):
        tid = f"{offset + 2}" * 32
        total = MAX_PACK_ROWS + offset
        write_journal_failure_pack(
            _error_entries(total),
            message_id="m1",
            conversation_id="c1",
            trace_id=tid,
            packs_root=root,
        )
        out_dir = root / tid
        meta = json.loads((out_dir / "meta.json").read_text(encoding="utf-8"))
        rows = _read_rows(out_dir)
        assert meta["rows_total"] == total
        assert meta["rows_kept"] == min(total, MAX_PACK_ROWS)
        assert meta["truncated"] is expected_truncated
        assert len(rows) == meta["rows_kept"]
        if expected_truncated:
            assert meta["truncation"]["rows_dropped"] == 1
            assert [row["seq"] for row in rows[:HEAD_ROWS]] == list(range(HEAD_ROWS))
            assert [row["seq"] for row in rows[HEAD_ROWS:]] == list(range(HEAD_ROWS + 1, total))
        else:
            assert "truncation" not in meta
            assert [row["seq"] for row in rows] == list(range(total))


def test_small_pack_meta_records_rows_total_and_kept(tmp_path: Path) -> None:
    root = tmp_path / "packs"
    tid = "4" * 32
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    meta = json.loads((root / tid / "meta.json").read_text(encoding="utf-8"))
    assert meta["rows_total"] == meta["rows_kept"] == meta["journal"]["rows"] == 3
    assert meta["truncated"] is False
    assert "truncation" not in meta


def test_meta_write_failure_leaves_no_orphan_pack_dir(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "packs"
    tid = "5" * 32

    def _boom(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr("agentcore.runtime.journal.failure_pack._write_json", _boom)
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    assert not (root / tid).exists()
    assert not root.exists() or not any(root.iterdir())
    assert locate_failure_pack(tid, packs_root=root) is None


def test_jsonl_write_failure_leaves_no_partial_or_orphan(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "packs"
    tid = "6" * 32

    def _boom(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr("agentcore.runtime.journal.failure_pack.os.fsync", _boom)
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    assert not (root / tid).exists()
    assert not root.exists() or not any(root.iterdir())
    assert locate_failure_pack(tid, packs_root=root) is None


def test_commit_replace_failure_cleans_staging(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "packs"
    tid = "7" * 32
    real_replace = os.replace

    def _replace(src, dst):
        if Path(dst) == root / tid:
            raise OSError("replace failed")
        return real_replace(src, dst)

    monkeypatch.setattr("agentcore.runtime.journal.failure_pack.os.replace", _replace)
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    assert not (root / tid).exists()
    assert not root.exists() or not any(root.iterdir())
    assert locate_failure_pack(tid, packs_root=root) is None


def test_successful_write_leaves_only_pack_files(tmp_path: Path) -> None:
    root = tmp_path / "packs"
    tid = "8" * 32
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    assert {p.name for p in root.iterdir()} == {tid}
    assert {p.name for p in (root / tid).iterdir()} == {"meta.json", "journal.redacted.jsonl"}


def test_failed_rewrite_keeps_existing_pack_intact(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "packs"
    tid = "9" * 32
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m1",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    out_dir = root / tid
    old_meta = (out_dir / "meta.json").read_text(encoding="utf-8")
    old_journal = (out_dir / "journal.redacted.jsonl").read_text(encoding="utf-8")

    def _boom(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr("agentcore.runtime.journal.failure_pack._write_jsonl", _boom)
    write_journal_failure_pack(
        _ERROR_ENTRIES,
        message_id="m2",
        conversation_id="c1",
        trace_id=tid,
        packs_root=root,
    )
    assert (out_dir / "meta.json").read_text(encoding="utf-8") == old_meta
    assert (out_dir / "journal.redacted.jsonl").read_text(encoding="utf-8") == old_journal
    assert {p.name for p in out_dir.iterdir()} == {"meta.json", "journal.redacted.jsonl"}
