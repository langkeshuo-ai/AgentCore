"""Run model package (统一 Run 模型).

统一 Run 模型（types / plan / scheduler / wave / concurrency / builder /
executor）是 CEO ``delegate`` 原语的执行地基：``delegate`` 用 ``build_run_plan``
建图、``WaveScheduler`` + ``build_agent_executor`` 分波执行。旧的外部 planner +
``run_multi_agent`` 路径已退役。

→ 见设计: docs/03-AI核心/执行引擎架构设计.md §八（Run 模型）
"""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.runtime.runs.builder import (
        build_added_nodes,
        build_run_plan,
    )
    from agentcore.runtime.runs.concurrency import (
        child_budget,
        current_budget,
        reseed_nested_delegation_budget,
        reset_budget,
        resolve_max_parallel,
        set_budget,
    )
    from agentcore.runtime.runs.executor import (
        build_agent_executor,
        build_captain_executor,
        build_captain_resumer,
        continue_run,
    )
    from agentcore.runtime.runs.plan import (
        RunPlan,
        RunPlanError,
    )
    from agentcore.runtime.runs.scheduler import (
        BoundaryOutcome,
        BoundaryReason,
        OnBoundary,
        RunExecutor,
        RunScheduler,
    )
    from agentcore.runtime.runs.session import (
        RunSession,
    )
    from agentcore.runtime.runs.types import (
        TERMINAL_PHASES,
        BatchMetrics,
        Deliverable,
        RunContract,
        RunKind,
        RunOrigin,
        RunPhase,
        RunPolicy,
        RunSpec,
        RunState,
    )
    from agentcore.runtime.runs.wave import (
        WaveScheduler,
    )

_EXPORTS: dict[str, str] = {
    "build_added_nodes": ".builder",
    "build_run_plan": ".builder",
    "child_budget": ".concurrency",
    "current_budget": ".concurrency",
    "reseed_nested_delegation_budget": ".concurrency",
    "reset_budget": ".concurrency",
    "resolve_max_parallel": ".concurrency",
    "set_budget": ".concurrency",
    "build_agent_executor": ".executor",
    "build_captain_executor": ".executor",
    "build_captain_resumer": ".executor",
    "continue_run": ".executor",
    "RunPlan": ".plan",
    "RunPlanError": ".plan",
    "BoundaryOutcome": ".scheduler",
    "BoundaryReason": ".scheduler",
    "OnBoundary": ".scheduler",
    "RunExecutor": ".scheduler",
    "RunScheduler": ".scheduler",
    "RunSession": ".session",
    "TERMINAL_PHASES": ".types",
    "BatchMetrics": ".types",
    "Deliverable": ".types",
    "RunContract": ".types",
    "RunKind": ".types",
    "RunOrigin": ".types",
    "RunPhase": ".types",
    "RunPolicy": ".types",
    "RunSpec": ".types",
    "RunState": ".types",
    "WaveScheduler": ".wave",
}

__all__ = list(_EXPORTS)


def __getattr__(name: str) -> Any:
    module_name = _EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module = import_module(module_name, __name__)
    value = getattr(module, name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))

__all__ = [
    "build_run_plan",
    "build_added_nodes",
    "build_agent_executor",
    "build_captain_executor",
    "build_captain_resumer",
    "continue_run",
    "RunPlan",
    "RunPlanError",
    "RunExecutor",
    "RunScheduler",
    "BoundaryReason",
    "BoundaryOutcome",
    "OnBoundary",
    "RunSession",
    "WaveScheduler",
    "resolve_max_parallel",
    "RunKind",
    "RunPhase",
    "RunOrigin",
    "RunPolicy",
    "Deliverable",
    "RunContract",
    "RunSpec",
    "RunState",
    "BatchMetrics",
    "TERMINAL_PHASES",
    "child_budget",
    "current_budget",
    "set_budget",
    "reset_budget",
    "reseed_nested_delegation_budget",
]
