import asyncio

import pytest

from agentcore.llm.provider.protocol import LLMChunk, LLMMessage, TokenUsage, ToolCallDelta
from agentcore.runtime.events import EventSink, EventType
from agentcore.runtime.runs.builder import build_run_plan
from agentcore.runtime.runs.cutoff import (
    DEGRADED_HANDOFF_WARNING,
    REASON_DEGRADED_HANDOFF,
)
from agentcore.runtime.runs.executor import build_agent_executor
from agentcore.runtime.runs.executor.shared import (
    _hard_gap_blocks_completion,
    _priced_failure,
)
from agentcore.runtime.runs.types import Deliverable, RunPhase
from agentcore.tools.file_products import file_product, with_file_products_marker


def test_priced_failure_stamps_landed_files_from_transcript():
    """队员写成功后异常失败：FAILED RunState 带着 transcript 上已自报的落盘产物。"""
    paths = ["收入.csv", "支出.csv"]
    transcript = [
        LLMMessage(
            role="tool",
            tool_call_id="w1",
            content=with_file_products_marker("已写入", [file_product(p) for p in paths]),
        )
    ]
    state = _priced_failure(
        "上游限流，暂时无法继续本回合。",
        model="m",
        usage=TokenUsage(),
        rounds=2,
        duration_ms=10,
        transcript=transcript,
    )
    assert state.phase is RunPhase.FAILED
    assert state.files_touched == paths
    assert [a["path"] for a in state.file_acceptance] == paths
    assert all(a["status"] == "accepted" for a in state.file_acceptance)


def test_priced_failure_without_products_leaves_ledger_empty():
    """无自报落盘的异常失败不得发明产物。"""
    state = _priced_failure(
        "boom before messages",
        model=None,
        usage=TokenUsage(),
        rounds=0,
        duration_ms=1,
        transcript=[LLMMessage(role="assistant", content="半成品草稿")],
    )
    assert state.files_touched == []
    assert state.file_acceptance == []


def test_hard_gap_blocks_completion_never_fails_empty_or_unlanded():
    """空交 / 未落盘不再把节点打成 FAILED。"""
    gaps = [{"description": DEGRADED_HANDOFF_WARNING, "reason": REASON_DEGRADED_HANDOFF}]
    assert (
        _hard_gap_blocks_completion(gaps, {"degraded": True}, Deliverable(strict=False))
        is None
    )
    assert _hard_gap_blocks_completion(gaps, {"degraded": True}, None) is None
    assert (
        _hard_gap_blocks_completion(
            gaps,
            {"summary": "薄", "degraded": True},
            Deliverable(strict=True),
            files_touched=0,
        )
        is None
    )
    assert (
        _hard_gap_blocks_completion(
            [{"description": "声明的交付物路径未落盘：site/sections/s0.html"}],
            None,
            Deliverable(strict=True),
        )
        is None
    )


def test_hard_gap_blocks_completion_soft_warning_alone_ok():
    """Anti-slop soft warnings alone must not trip hard-gap fail."""
    gaps = [{"description": "anti-slop：渐变过多"}]
    assert (
        _hard_gap_blocks_completion(gaps, None, Deliverable(strict=True))
        is None
    )


@pytest.mark.parametrize("reason", ["redirect", "worker_timeout"])
@pytest.mark.parametrize("narration", ["", "Superseded tool narration."])
async def test_worker_cancel_after_tool_resumes_from_only_the_live_draft(reason, narration):
    from agentcore.runtime.runs.executor import continue_run
    from agentcore.runtime.runs.session import RunSession
    from agentcore.runtime.runs.wave import WaveScheduler
    from agentcore.tools.registry import ToolRegistry
    from tests.runs_executor.conftest import _ContentProvider, _ctx, _flash_profiles, _ResearchTool

    class InterruptedProvider:
        base_url = "http://test.invalid/v1"
        calls = 0

        async def stream(self, request):
            self.calls += 1
            if self.calls == 1:
                if narration:
                    yield LLMChunk(delta_content=narration)
                yield LLMChunk(
                    delta_tool_calls=[
                        ToolCallDelta(index=0, id="c1", function_name="search", arguments_delta="{}")
                    ],
                    usage=TokenUsage(input_tokens=10, output_tokens=2),
                )
                return
            yield LLMChunk(delta_content="Latest ")
            yield LLMChunk(delta_content="draft")
            raise asyncio.CancelledError(reason)

    plan, errors = build_run_plan([{"role": "Researcher", "task": "Research"}], id_prefix="t")
    assert errors == []
    provider = InterruptedProvider()
    sink = EventSink()
    tools = ToolRegistry()
    tools.register(_ResearchTool())
    executor = build_agent_executor(
        plan=plan,
        llm=provider,
        tools=tools,
        sink=sink,
        base_tool_context=_ctx(),
        profile_set=_flash_profiles(),
        system_prompt="SYS",
        user_message="Research",
        execution_id="cancel-draft-test",
        approval_gate=None,
    )
    states = await WaveScheduler().run(plan, executor)
    state = states["t_1"]
    assert state.phase is RunPhase.CANCELLED
    assert state.error == ("redirected" if reason == "redirect" else "worker_timeout")
    assert state.content == "Latest draft"
    assert state.transcript[-1] == LLMMessage(role="assistant", content="Latest draft")
    tool_turn = next(m for m in state.transcript if m.tool_calls)
    result = next(m for m in state.transcript if m.role == "tool")
    assert tool_turn.tool_calls[0].id == result.tool_call_id == "c1"
    assert result.content == "result"
    assert state.usage["input"] == 10
    assert state.usage["output"] == 2
    assert state.cost
    assert provider.calls == 2
    cancelled = [e for e in sink._history if e.type is EventType.RUN_CANCELLED]
    assert [e.payload["reason"] for e in cancelled] == [reason]
    if narration:
        assert any(e.type is EventType.RUN_OUTPUT_RESET for e in sink._history)

    resumed_provider = _ContentProvider(["Resumed draft"])
    resumed = await continue_run(
        session=RunSession(
            run_id="t_1",
            spec=plan.by_id("t_1"),
            transcript=state.transcript,
            content=state.content,
            partial=True,
        ),
        feedback="Finish the saved draft",
        continuation_run_id="t_1_resume",
        llm=resumed_provider,
        tools=ToolRegistry(),
        sink=EventSink(),
        base_tool_context=_ctx(),
        execution_id="cancel-draft-resume-test",
        profile_set=_flash_profiles(),
        approval_gate=None,
    )
    assert resumed.phase is RunPhase.COMPLETED
    assert resumed.content == "Resumed draft"
    request = resumed_provider.requests[0]
    assert ("assistant", "Latest draft") in request
    assert request[-2] == ("assistant", "Latest draft")
    assert request[-1][0] == "user"
