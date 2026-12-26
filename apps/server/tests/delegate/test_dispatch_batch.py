"""Dispatch grouping is attested metadata, never reconstructed execution identity."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from agentcore.runtime.delegate.plan_events import plan_event
from agentcore.runtime.delegate.supervised import apply_replan
from agentcore.runtime.events.payloads.run import RunPlanPayload
from agentcore.runtime.journal import plan_from_journal, runs_from_entries
from agentcore.runtime.runs.builder import build_added_nodes, build_run_plan
from agentcore.runtime.runs.plan import RunPlan
from agentcore.runtime.runs.serialize import (
    plan_from_json,
    plan_snapshot_fact,
    plan_to_json,
    spec_from_json,
    spec_to_json,
)
from tests.delegate.conftest import Provider, ctx, tool


def _spec(run_id: str, batch: str | None = None):
    raw = {
        "run_id": run_id,
        "agent_id": run_id,
        "role": "Research",
        "task": "Inspect",
        "thinking": True,
    }
    if batch is not None:
        raw["dispatch_batch_id"] = batch
    return spec_from_json(raw)


def _wire(plan: RunPlan):
    return plan_event(SimpleNamespace(_depth=1, _captain_run_id=None), "exec", plan)


@pytest.mark.asyncio
@pytest.mark.parametrize("dag", [False, True])
async def test_real_delegate_dispatch_attests_one_batch_per_new_call(monkeypatch, dag):
    t = tool(Provider([]))
    emitted = []
    t._sink.emit = emitted.append
    monkeypatch.setattr("agentcore.runtime.plan_only.is_plan_only", lambda: True)
    tasks = [
        {"id": "research", "role": "Research", "task": "Inspect", "thinking": True},
        {"id": "review", "role": "Review", "task": "Check", "thinking": True},
    ]
    if dag:
        tasks[1]["depends_on"] = ["research"]
    for _ in range(2):
        result = await t.execute({"tasks": tasks, "coordinate": False}, ctx())
        assert result.success, result.error
    plans = [e.payload for e in emitted if e.type.value == "run_plan"]
    assert len(plans) == 2
    first = [r.get("dispatch_batch_id") for r in plans[0]["runs"] if r.get("kind") != "captain"]
    second = [r.get("dispatch_batch_id") for r in plans[1]["runs"] if r.get("kind") != "captain"]
    assert first[0] is not None
    assert first == [first[0], first[0]]
    assert second[0] is not None and second[0] != first[0]
    assert second == [second[0], second[0]]
    assert all(
        "dispatch_batch_id" not in r for p in plans for r in p["runs"] if r.get("kind") == "captain"
    )


@pytest.mark.asyncio
async def test_same_turn_append_keeps_old_batches_in_cumulative_plan(monkeypatch):
    from agentcore.runtime.runs.types import RunPhase, RunState

    t = tool(Provider([]))
    t._base_tool_context.execution_id = "exec-live"
    t._message_id = "m1"
    t._conversation_id = "conv-1"
    t._captain_run_id = "cap-1"
    t._calls = 1
    t._last_graph_execution_id = "exec-live"
    host = RunPlan(nodes=[_spec("old", "dispatch-old"), _spec("legacy")])
    t._last_graph_plan = host
    t._last_graph_seed = {
        n.run_id: RunState(phase=RunPhase.COMPLETED, content="") for n in host.nodes
    }
    emitted = []
    t._sink.emit = emitted.append
    monkeypatch.setattr("agentcore.runtime.plan_only.is_plan_only", lambda: True)
    result = await t.execute(
        {
            "tasks": [{"role": "Write", "task": "Draft"}, {"role": "Review", "task": "Check"}],
            "coordinate": False,
        },
        ctx(),
    )
    assert result.success, result.error
    plans = [e.payload for e in emitted if e.type.value == "run_plan"]
    assert len(plans) == 1
    assert plans[0]["execution_id"] == "exec-live"
    runs = plans[0]["runs"]
    by_id = {r["id"]: r for r in runs}
    assert by_id["old"]["dispatch_batch_id"] == "dispatch-old"
    assert "dispatch_batch_id" not in by_id["legacy"]
    assert by_id["cap-1"]["kind"] == "captain"
    assert "dispatch_batch_id" not in by_id["cap-1"]
    added = [r for r in runs if r["id"] not in {"old", "legacy", "cap-1"}]
    assert len(added) == 2
    batch = added[0].get("dispatch_batch_id")
    assert batch is not None and batch != "dispatch-old"
    assert all(r.get("dispatch_batch_id") == batch for r in added)
    assert [n.dispatch_batch_id for n in host.nodes[:2]] == ["dispatch-old", None]


def test_snapshot_resume_and_journal_retransmit_keep_attested_batch(monkeypatch):
    plan = RunPlan(nodes=[_spec("run-a", "dispatch-a"), _spec("del_looks_like_a_batch_1")])
    raw = plan_to_json(plan)
    assert raw["nodes"][0].get("dispatch_batch_id") == "dispatch-a"
    assert raw["nodes"][1].get("dispatch_batch_id") is None
    assert plan_to_json(plan_from_json(raw)) == raw
    fact = plan_snapshot_fact(plan)
    restored = plan_from_journal([{"kind": fact.kind, "payload": fact.payload}])
    assert restored is not None

    # Resume / event retransmission must not invoke a mint at all.
    def unexpected_mint():
        pytest.fail("snapshot/resume/retransmit minted a new batch")

    monkeypatch.setattr("agentcore.runtime.runs.builder.new_id", unexpected_mint)
    for _ in range(2):
        event = _wire(restored)
        validated = RunPlanPayload.model_validate(event.payload)
        assert (
            validated.model_dump(exclude_none=True)["runs"][0]["dispatch_batch_id"] == "dispatch-a"
        )
        journal = runs_from_entries(
            [{"kind": "run_plan", "payload": event.payload, "ts": "2026-12-09T00:00:00Z"}]
        )
        assert journal is not None
        assert journal["events"][0]["payload"]["runs"][0]["dispatch_batch_id"] == "dispatch-a"
        assert "dispatch_batch_id" not in journal["events"][0]["payload"]["runs"][1]
    assert plan_to_json(restored) == raw


@pytest.mark.asyncio
async def test_replan_adds_get_a_new_batch_without_restamping_old_runs(monkeypatch):
    plan = RunPlan(nodes=[_spec("old", "dispatch-old"), _spec("legacy")])
    t = tool(Provider([]))
    minted = []

    def mint():
        minted.append(f"new-{len(minted)}")
        return minted[-1]

    monkeypatch.setattr("agentcore.runtime.runs.builder.new_id", mint)
    adds = [
        {"id": "a", "role": "Research", "task": "Inspect"},
        {"id": "b", "role": "Review", "task": "Check", "depends_on": ["a"]},
    ]
    errors = await apply_replan(t, plan, {}, [], adds)
    assert errors == []
    batches = [spec_to_json(n).get("dispatch_batch_id") for n in plan.nodes]
    assert batches[:2] == ["dispatch-old", None]
    assert batches[2] is not None and batches[2] != "dispatch-old"
    assert batches[2:] == [batches[2], batches[2]]
    assert len(minted) == 1
    first_adds = plan_to_json(plan)
    assert await apply_replan(t, plan, {}, [{"run_id": "old", "note": "Keep focus"}], []) == []
    assert await apply_replan(t, plan, {}, [], []) == []
    assert len(minted) == 1
    assert [spec_to_json(n).get("dispatch_batch_id") for n in plan.nodes] == batches
    assert plan_to_json(plan)["nodes"][2:] == first_adds["nodes"][2:]
    assert await apply_replan(t, plan, {}, [], [{"role": "Write", "task": "Draft"}]) == []
    assert spec_to_json(plan.nodes[-1]).get("dispatch_batch_id") not in {None, *batches}
    assert len(minted) == 2


def test_rejected_add_and_legacy_builder_do_not_claim_batch_identity():
    plan = RunPlan(nodes=[_spec("old", "dispatch-old")])
    before = plan_to_json(plan)
    specs, errors = build_added_nodes([{"role": "", "task": "invalid"}], plan)
    assert errors and specs == []
    assert plan_to_json(plan) == before
    legacy, errors = build_run_plan(
        [{"role": "Research", "task": "Inspect", "dispatch_batch_id": "untrusted"}],
        id_prefix="del_not_authority",
    )
    assert not errors
    assert spec_to_json(legacy.nodes[0]).get("dispatch_batch_id") is None
