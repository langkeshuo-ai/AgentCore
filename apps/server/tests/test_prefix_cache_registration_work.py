"""Bound discarded fingerprint work without changing first-write or turn semantics."""

from __future__ import annotations

import pytest

from agentcore.core.log_context import log_context
from agentcore.observability import prefix_cache as probe
from agentcore.runtime.context import ContextAssembler


@pytest.fixture(autouse=True)
def _clean_probe():
    probe.reset_prefix_cache_state()
    yield
    probe.reset_prefix_cache_state()


def _count_digests(monkeypatch):
    calls: list[int] = []
    original = probe.digest_text

    def counted(text: str) -> str:
        calls.append(len(text))
        return original(text)

    monkeypatch.setattr(probe, "digest_text", counted)
    return calls


@pytest.mark.parametrize(
    "first_turn,repeat_turn",
    [("t1", "t1"), ("", "t1"), ("t1", ""), ("", "")],
    ids=["same-turn", "bind-turn-late", "missing-turn", "unlabelled-turn"],
)
@pytest.mark.parametrize(
    "repeat_text",
    ["original", "discarded replacement 合成上下文" * 1000],
    ids=["same-text", "changed-large-text"],
)
def test_duplicate_scope_keeps_first_record_without_hashing(
    monkeypatch, first_turn, repeat_turn, repeat_text
):
    probe.record_prompt_sections(
        scope="base", sections=[("base", "original")], conversation_id="c1", turn_id=first_turn
    )
    first = probe._conversation_sections["c1"].scopes["base"]
    calls = _count_digests(monkeypatch)

    probe.record_prompt_sections(
        scope="base", sections=[("base", repeat_text)], conversation_id="c1", turn_id=repeat_turn
    )

    entry = probe._conversation_sections["c1"]
    assert entry.scopes["base"] is first
    assert entry.turn_id == (first_turn or repeat_turn)
    assert calls == []


def test_real_new_turn_hashes_new_text_and_keeps_previous_leaves(monkeypatch):
    probe.record_prompt_sections(
        scope="base", sections=[("base", "original")], conversation_id="c1", turn_id="t1"
    )
    first = probe._conversation_sections["c1"].scopes["base"]
    calls = _count_digests(monkeypatch)

    probe.record_prompt_sections(
        scope="base", sections=[("base", "changed")], conversation_id="c1", turn_id="t2"
    )

    entry = probe._conversation_sections["c1"]
    assert entry.turn_id == "t2"
    assert entry.previous_leaves == first.sections
    assert entry.scopes["base"] is not first
    assert entry.scopes["base"].sections[0].digest != first.sections[0].digest
    assert entry.scopes["base"].sections[0].chars == 7
    assert calls == [7, 7]


def test_duplicate_scope_still_refreshes_conversation_lru(monkeypatch):
    monkeypatch.setattr(probe, "_MAX_CONVERSATIONS", 2)
    for conversation in ("c1", "c2"):
        probe.record_prompt_sections(
            scope="base",
            sections=[("base", "original")],
            conversation_id=conversation,
            turn_id="t1",
        )
    calls = _count_digests(monkeypatch)

    probe.record_prompt_sections(
        scope="base", sections=[("base", "ignored")], conversation_id="c1", turn_id="t1"
    )
    assert calls == []
    probe.record_prompt_sections(
        scope="base", sections=[("base", "third")], conversation_id="c3", turn_id="t1"
    )

    assert list(probe._conversation_sections) == ["c1", "c3"]


def test_different_scope_in_same_turn_is_not_skipped(monkeypatch):
    probe.record_prompt_sections(
        scope="base", sections=[("base", "original")], conversation_id="c1", turn_id="t1"
    )
    calls = _count_digests(monkeypatch)
    probe.record_prompt_sections(
        scope="tail", sections=[("tail", "new tail")], conversation_id="c1", turn_id="t1"
    )

    assert list(probe._conversation_sections["c1"].scopes) == ["base", "tail"]
    assert calls == [len("new tail"), len("new tail")]


def test_context_assembler_duplicate_tracking_keeps_prompt_and_skips_hashes(monkeypatch):
    assembler = ContextAssembler().add("base", "SYSTEM 合成", 100).add("tail", "TAIL", 200)
    expected = "SYSTEM 合成\nTAIL"
    with log_context(conversation_id="c1", trace_id="t1"):
        assembler.track_sections(scope="worker_turn")
        first = probe._conversation_sections["c1"].scopes["worker_turn"]
        calls = _count_digests(monkeypatch)
        assert assembler.track_sections(scope="worker_turn") is assembler

    assert calls == []
    assert assembler.render() == expected
    assert probe._conversation_sections["c1"].scopes["worker_turn"] is first
