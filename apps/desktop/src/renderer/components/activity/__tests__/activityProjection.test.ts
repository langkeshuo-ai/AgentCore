import type { Message } from "@/stores/conversation";
import type { ExecutionRuntime } from "@/stores/execution";
import { describe, expect, it } from "vitest";
import { activityBatches, activityTurns } from "../activityProjection";

const message = (id: string, runs?: Message["runs"]): Message => ({
  id,
  role: "assistant",
  content: "",
  createdAt: "2026-12-09T00:00:00Z",
  executionId: "exec-1",
  isStreaming: false,
  runs,
});

const runtime = (): ExecutionRuntime => ({
  plan: {
    id: "exec-1",
    planType: "multi_agent",
    taskSummary: "Run tasks",
    agents: [
      { id: "agent-a", role: "Engineer A" },
      { id: "agent-b", role: "Engineer B" },
    ],
    runs: [
      { id: "run-a", agentId: "agent-a", task: "Inspect", dependsOn: [] },
      { id: "run-b", agentId: "agent-b", task: "Review", dependsOn: [] },
    ],
  },
  frames: [],
  playhead: null,
  status: "running",
  debate: null,
  debateRounds: [],
  crossExamEnabled: false,
  debateOpening: null,
  evidenceLedger: [],
  workerToolPhases: {},
  runProcesses: null,
  coordinationWait: null,
  executionDetached: null,
  deliveryStatus: null,
  userInterjections: [],
  attestedOutcome: null,
});

describe("activity projection", () => {
  it("keeps execution identity tied to its assistant message", () => {
    const turns = activityTurns([message("m1"), message("m2")], {
      m1: runtime(),
    });
    expect(turns.map((turn) => [turn.messageId, turn.execution?.id])).toEqual([
      ["m1", "exec-1"],
      ["m2", undefined],
    ]);
  });

  it("keeps replay and partial-history facts separate from received execution state", () => {
    const rt = runtime();
    rt.frames = [
      {
        t: 1,
        kind: "run_started",
        runId: "run-a",
        agentId: "agent-a",
        runKind: "agent",
        parentRunId: null,
      },
    ];
    rt.playhead = 1;
    const [turn] = activityTurns(
      [
        {
          ...message("bubble"),
          serverMessageId: "server-turn",
          isStreaming: true,
        },
      ],
      { "server-turn": rt },
    );
    expect(turn?.isReplay).toBe(true);
    expect(turn?.execution?.runs[0]?.status).toBe("running");
    expect(turn?.historyComplete).toBe(true);
    expect(activityTurns([message("missing")], {})[0]?.isReplay).toBe(false);
    const [partial] = activityTurns(
      [
        message("partial", {
          events: [],
          finishReason: "",
          eventsComplete: false,
        }),
      ],
      { partial: rt },
    );
    expect(partial?.historyComplete).toBe(false);
    expect(partial?.execution?.runs[0]?.status).toBe("running");
  });

  it("groups only attested dispatch batches and retains legacy unknowns", () => {
    const rt = runtime();
    if (!rt.plan) throw new Error("Fixture requires a plan");
    rt.plan = {
      ...rt.plan,
      runs: [
        {
          id: "a",
          agentId: "agent-a",
          task: "Inspect",
          dependsOn: [],
          dispatchBatchId: "batch-A",
          delegateBatch: 4,
        },
        {
          id: "b",
          agentId: "agent-b",
          task: "Review",
          dependsOn: [],
          dispatchBatchId: "batch-A",
          delegateBatch: 8,
        },
        {
          id: "c",
          agentId: "agent-a",
          task: "Write",
          dependsOn: ["a"],
          dispatchBatchId: "batch-B",
          delegateBatch: 4,
        },
        {
          id: "del_looks_like_batch_1",
          agentId: "agent-b",
          task: "Legacy",
          dependsOn: [],
          delegateBatch: 4,
        },
      ],
    };
    const batches = activityBatches(activityTurns([message("m1")], { m1: rt }));
    expect(
      batches.map((b) => [b.identityConfirmed, b.runs.map((r) => r.id)]),
    ).toEqual([
      [true, ["a", "b"]],
      [true, ["c"]],
      [false, ["del_looks_like_batch_1"]],
    ]);
    expect(batches[2]?.label).toBe("编队身份待确认");
    expect(new Set(batches.map((b) => b.key)).size).toBe(3);
  });

  it("does not present legacy presentation batches as confirmed dispatch identities", () => {
    const turns = activityTurns([message("m1")], { m1: runtime() });
    const batches = activityBatches(turns);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.identityConfirmed).toBe(false);
    expect(batches[0]?.label).toBe("编队身份待确认");
    expect(batches[0]?.runs.map((run) => run.id)).toEqual(["run-a", "run-b"]);
  });

  it("reuses unchanged turn and batch objects across unrelated store updates", () => {
    const m1 = message("m1");
    const m2 = message("m2");
    const rt = runtime();
    const first = activityTurns([m1, m2], { m1: rt });
    const firstBatches = activityBatches(first);
    // 其它会话的 execution 槽位刷新：byId 新对象，但 m1/m2 的 runtime 未变。
    const second = activityTurns([m1, m2], { m1: rt, other: runtime() });
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(activityBatches(second)[0]).toBe(firstBatches[0]);
    // runtime 槽位替换后，该回合必须重新投影。
    const nextRt = { ...rt, status: "completed" as const };
    const third = activityTurns([m1, m2], { m1: nextRt });
    expect(third[0]).not.toBe(first[0]);
    expect(third[0]?.execution?.status).toBe("completed");
    expect(third[1]).toBe(first[1]);
  });
});
