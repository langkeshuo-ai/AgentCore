import type { RunPlanPayload, SSEEvent } from "@/types/events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  execRuntime,
  projectRuntime,
  useExecutionStore,
} from "../../execution";
import { mergePlanInto, planFromRunPlan } from "../plan";

type WireRun = RunPlanPayload["runs"][number] & { dispatch_batch_id?: string };
const run = (id: string, batch?: string): WireRun => ({
  id,
  agent_id: id,
  task: id,
  depends_on: [],
  ...(batch === undefined ? {} : { dispatch_batch_id: batch }),
});
const wire = (...runs: WireRun[]): RunPlanPayload => ({
  execution_id: "exec-1",
  plan_type: "multi_agent",
  task_summary: "Tasks",
  agents: runs.map((r) => ({ id: r.agent_id, role: r.id, thinking: true })),
  runs,
});

beforeEach(() => useExecutionStore.setState({ byId: {} }));

describe("attested dispatch batches", () => {
  it("keeps wire identity through plan and pending/live projection", () => {
    const store = useExecutionStore.getState();
    const payload = wire(
      run("a", "batch-A"),
      run("b", "batch-A"),
      run("del_legacy_1"),
    );
    const plan = planFromRunPlan(payload);
    expect(plan.runs[0]).toMatchObject({ dispatchBatchId: "batch-A" });
    store.ingestPlan(plan, "live");
    expect(
      projectRuntime(execRuntime(useExecutionStore.getState(), "live"))?.runs,
    ).toEqual([
      expect.objectContaining({ id: "a", dispatchBatchId: "batch-A" }),
      expect.objectContaining({ id: "b", dispatchBatchId: "batch-A" }),
      expect.objectContaining({ id: "del_legacy_1", dispatchBatchId: null }),
    ]);
  });

  it("retains known values across cumulative, duplicate and out-of-order plans", () => {
    const first = planFromRunPlan(wire(run("a", "batch-A"), run("legacy")));
    const later = planFromRunPlan(
      wire(run("a"), run("legacy"), run("b", "batch-B")),
    );
    const merged = mergePlanInto(first, later);
    const stale = planFromRunPlan(wire(run("a", "conflicting-B"), run("b")));
    const again = mergePlanInto(mergePlanInto(merged, stale), later);
    expect(again.runs).toEqual([
      expect.objectContaining({ id: "a", dispatchBatchId: "batch-A" }),
      expect.objectContaining({ id: "legacy", dispatchBatchId: null }),
      expect.objectContaining({ id: "b", dispatchBatchId: "batch-B" }),
    ]);
    expect(first.runs).toHaveLength(2);
    expect(first.runs[0]).toMatchObject({ dispatchBatchId: "batch-A" });
    const reversed = mergePlanInto(later, first);
    expect(reversed.runs.find((r) => r.id === "a")).toMatchObject({
      dispatchBatchId: "batch-A",
    });
  });

  it("does not notify a status selector when only frames are appended", () => {
    const store = useExecutionStore.getState();
    store.ingestPlan(planFromRunPlan(wire(run("a"))), "live");
    const onStatusChange = vi.fn();
    const unsubscribe = useExecutionStore.subscribe(
      (state) => state.byId.live?.status,
      onStatusChange,
    );

    store.recordFrames(
      [
        {
          t: 1,
          kind: "run_output_delta",
          runId: "a",
          agentId: "a",
          delta: "token",
        },
      ],
      "live",
    );

    expect(onStatusChange).not.toHaveBeenCalled();
    store.setStatus("paused", "live");
    expect(onStatusChange).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("replays the same batches as live ingest despite retransmission", () => {
    const payloads = [
      wire(run("a", "batch-A")),
      wire(run("a"), run("b", "batch-B")),
      wire(run("a", "batch-A")),
    ];
    const store = useExecutionStore.getState();
    for (const p of payloads) store.ingestPlan(planFromRunPlan(p), "live");
    const events: SSEEvent[] = payloads.map((payload) => ({
      type: "run_plan",
      timestamp: "2026-12-09T00:00:00Z",
      payload,
    }));
    store.hydrateFromJournal("history", { finishReason: "stop", events });
    const current = useExecutionStore.getState();
    const live = projectRuntime(execRuntime(current, "live"));
    const history = projectRuntime(execRuntime(current, "history"));
    expect(live?.runs).toHaveLength(2);
    const expected = [
      expect.objectContaining({ id: "a", dispatchBatchId: "batch-A" }),
      expect.objectContaining({ id: "b", dispatchBatchId: "batch-B" }),
    ];
    expect(live?.runs).toEqual(expected);
    expect(history?.runs).toEqual(expected);
  });
});
