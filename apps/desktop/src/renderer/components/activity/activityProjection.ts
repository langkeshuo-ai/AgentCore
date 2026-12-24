import { type Message, assistantProjectionId } from "@/stores/conversation";
import type { Execution, ExecutionRuntime, RunNode } from "@/stores/execution";
import { projectRuntime } from "@/stores/execution";

export interface ActivityTurn {
  messageId: string;
  message: Message;
  execution: Execution | null;
  historyComplete: boolean;
  isReplay?: boolean;
}

export interface ActivityBatch {
  key: string;
  label: string;
  identityConfirmed: boolean;
  turn: ActivityTurn;
  runs: RunNode[];
}

/**
 * 流式性能：消息对象与 runtime 槽位都按不可变替换，按对象身份缓存投影结果，
 * 未变化的回合/批次保持同一引用，下游 memo 与稳定数组比较才能跳过重渲染。
 */
const turnCache = new WeakMap<
  Message,
  { runtime: ExecutionRuntime | undefined; turn: ActivityTurn }
>();

export function activityTurns(
  messages: readonly Message[],
  byId: Record<string, ExecutionRuntime>,
): ActivityTurn[] {
  return messages.flatMap((message) => {
    if (message.role !== "assistant") return [];
    const messageId = assistantProjectionId(message);
    const runtime = byId[messageId];
    const cached = turnCache.get(message);
    if (cached && cached.runtime === runtime) return [cached.turn];
    const turn: ActivityTurn = {
      messageId,
      message,
      execution: runtime ? projectRuntime(runtime) : null,
      historyComplete: message.runs?.eventsComplete !== false,
      isReplay: runtime != null && runtime.playhead !== null,
    };
    turnCache.set(message, { runtime, turn });
    return [turn];
  });
}

const batchCache = new WeakMap<ActivityTurn, ActivityBatch[]>();

function batchesForTurn(turn: ActivityTurn): ActivityBatch[] {
  const execution = turn.execution;
  if (!execution) return [];
  const batches: ActivityBatch[] = [];
  const grouped = new Map<string, { id: string | null; runs: RunNode[] }>();
  for (const run of execution.runs) {
    const id = run.dispatchBatchId ?? null;
    const key = id ? `dispatch:${id}` : `unconfirmed:${execution.id}`;
    const group = grouped.get(key) ?? { id, runs: [] };
    group.runs.push(run);
    grouped.set(key, group);
  }
  for (const [key, group] of grouped) {
    batches.push({
      key: `${turn.messageId}:${execution.id}:${key}`,
      label: group.id ? "编排" : "编队身份待确认",
      identityConfirmed: group.id != null,
      turn,
      runs: group.runs,
    });
  }
  return batches;
}

export function activityBatches(
  turns: readonly ActivityTurn[],
): ActivityBatch[] {
  const batches: ActivityBatch[] = [];
  for (const turn of turns) {
    if (!turn.execution) continue;
    let cached = batchCache.get(turn);
    if (!cached) {
      cached = batchesForTurn(turn);
      batchCache.set(turn, cached);
    }
    batches.push(...cached);
  }
  return batches;
}
