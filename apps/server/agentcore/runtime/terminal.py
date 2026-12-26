"""Turn/run terminal-state read path — the only place to look first.

查「这个回合 / 这个 run 处于什么终态」从本模块开始。三层事实不要压成一种：

1. **节点关没关** — :class:`~agentcore.runtime.runs.types.RunPhase` /
   ``TERMINAL_PHASES`` / :func:`is_run_phase_terminal`
   调度器：这个 DAG 节点是否已完成，波能否推进。
2. **流怎么收口** — :class:`~agentcore.runtime.events.types.FinishReason`
   （含 ``PAUSED``）。``message_end.finish_reason``。``PAUSED`` 是收口但不是
   ``END_TURN``、也不是 ``CANCELLED``（闸卡挂起，回合并未做完）。
3. **产出好不好** — ``TurnOutcome`` / :func:`resolve_turn_outcome`
   ``ok | partial | paused | error``。闸卡挂起时为 ``None``；限流可续跑会显式盖
   ``paused``。

Run 关帧事件是**有意不同的集合**（格：product ⊂ stream-flush ⊂ close），禁止并成一个：

- :data:`RUN_CLOSE_EVENT_TYPES` — occupancy / first-wins（live sink、journal
  team_batch、coordination 耐久关帧）。completed / failed / cancelled / skipped。
- :data:`RUN_PRODUCT_EVENT_TYPES` — 可能带可重建产出（journal fold splice、
  attach replay）。仅 completed / failed。skipped 从未跑；cancelled 的 salvage
  走另一条路，fold 不在此拼 delta。
- :data:`RUN_STREAM_FLUSH_EVENT_TYPES` — 流式 checkpointer 冲刷边。completed /
  failed / cancelled（skipped 没有缓冲 delta）。
- :data:`LIVE_SETTLE_EVENT_TYPES` — live SSE 有界队列保送，不是第四种终态。
  occupancy close ∪ ``message_end`` ∪ ``error`` ∪ ``execution_completed``。
  过程帧可丢；这些关帧不能被过程挤掉。``execution_detached`` 是进后台的章，
  不算收工。

专门的中止收口（user stop / lease salvage）仍看 ``runtime.turn.interrupt``，
不要把它的 ``CANCELLED|INTERRUPTED`` 当成通用「回合终态」。

``RunPhase`` / ``TERMINAL_PHASES`` live in ``agentcore.runtime.runs.types``;
this module sits on the EventSink import path and must not import them eagerly.
"""

from __future__ import annotations

from typing import Any

from agentcore.runtime.events.types import EventType, FinishReason
from agentcore.runtime.turn.outcome import (
    PRODUCED_OUTCOMES,
    TurnOutcome,
    coerce_produced_outcome,
    resolve_turn_outcome,
)

# Occupancy: a run_id may enter one of these faces once. Scheduler-terminal
# phases and these close frames are the same four outcomes.
RUN_CLOSE_EVENT_TYPES: frozenset[EventType] = frozenset(
    {
        EventType.RUN_COMPLETED,
        EventType.RUN_FAILED,
        EventType.RUN_CANCELLED,
        EventType.RUN_SKIPPED,
    }
)

# Product-bearing close: reconstructed output/thinking is spliced only here.
RUN_PRODUCT_EVENT_TYPES: frozenset[EventType] = frozenset(
    {
        EventType.RUN_COMPLETED,
        EventType.RUN_FAILED,
    }
)

# Stream-channel flush edges (started writing, then closed). Skipped never wrote.
RUN_STREAM_FLUSH_EVENT_TYPES: frozenset[EventType] = frozenset(
    {
        EventType.RUN_COMPLETED,
        EventType.RUN_FAILED,
        EventType.RUN_CANCELLED,
    }
)

# Live SSE backpressure: fluency may drop; these must ride the same connection.
# Graph last-known stays in-progress until a close frame arrives — shedding a
# settle frame for a delta pins the canvas "running". Not DURABLE-at-large
# (``tool_use_end`` would fill the keep set) and not the background stamp.
LIVE_SETTLE_EVENT_TYPES: frozenset[EventType] = RUN_CLOSE_EVENT_TYPES | {
    EventType.MESSAGE_END,
    EventType.ERROR,
    EventType.EXECUTION_COMPLETED,
}

assert RUN_PRODUCT_EVENT_TYPES <= RUN_STREAM_FLUSH_EVENT_TYPES <= RUN_CLOSE_EVENT_TYPES
assert RUN_CLOSE_EVENT_TYPES < LIVE_SETTLE_EVENT_TYPES


def _terminal_phases() -> frozenset[Any]:
    from agentcore.runtime.runs.types import TERMINAL_PHASES

    return TERMINAL_PHASES


def is_run_phase_terminal(phase: object) -> bool:
    """True when a DAG node is done (scheduler may advance past it)."""
    return phase in _terminal_phases()


def is_run_close_event(event_type: object) -> bool:
    """True when ``event_type`` is an occupancy close frame (all four faces)."""
    return event_type in RUN_CLOSE_EVENT_TYPES


def is_run_product_event(event_type: object) -> bool:
    """True when ``event_type`` may carry reconstructed worker output."""
    return event_type in RUN_PRODUCT_EVENT_TYPES


def is_run_stream_flush_event(event_type: object) -> bool:
    """True when the stream checkpointer should flush at this run close."""
    return event_type in RUN_STREAM_FLUSH_EVENT_TYPES


def is_live_settle_event(event_type: object) -> bool:
    """True when live SSE must not shed this frame for a process/delta frame."""
    return event_type in LIVE_SETTLE_EVENT_TYPES


def is_gate_pause_finish(finish_reason: object) -> bool:
    """True when the stream closed as a gate pause (outcome stays ``None``)."""
    raw = getattr(finish_reason, "value", finish_reason)
    return raw == FinishReason.PAUSED.value


__all__ = [
    "FinishReason",
    "LIVE_SETTLE_EVENT_TYPES",
    "PRODUCED_OUTCOMES",
    "RUN_CLOSE_EVENT_TYPES",
    "RUN_PRODUCT_EVENT_TYPES",
    "RUN_STREAM_FLUSH_EVENT_TYPES",
    "TurnOutcome",
    "coerce_produced_outcome",
    "is_gate_pause_finish",
    "is_live_settle_event",
    "is_run_close_event",
    "is_run_phase_terminal",
    "is_run_product_event",
    "is_run_stream_flush_event",
    "resolve_turn_outcome",
]
