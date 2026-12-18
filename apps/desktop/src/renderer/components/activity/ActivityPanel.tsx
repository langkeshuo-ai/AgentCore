import { toolPhaseText } from "@/components/chat/message-bubble/constants";
import { SectionLabel } from "@/components/ui";
import { useRunDetailOpener } from "@/hooks/useRunDetailOpener";
import { useChatPaneId } from "@/lib/chatPane";
import { ensureFullMessageRuns } from "@/services/messages";
import { isReconnectRetryBanner } from "@/services/turns/helpers";
import { useActiveError, useActiveMessages } from "@/stores/conversation";
import {
  runPhaseLabel,
  runStatusLabel,
  useExecutionStore,
} from "@/stores/execution";
import { useRunStopPendingStore } from "@/stores/runStopPending";
import { useServerHealthStore } from "@/stores/serverHealth";
import { useSidePanelStore } from "@/stores/sidePanel";
import { memo, useEffect, useMemo, useRef } from "react";
import { ActivityContextStatsView } from "./ActivityContextStatsView";
import {
  type ActivityBatch,
  type ActivityTurn,
  activityBatches,
  activityTurns,
} from "./activityProjection";
import { normalizeActivitySection } from "./activitySections";

type OpenRun = (messageId: string, runId: string, role: string) => void;

function useActivityTurns(): ActivityTurn[] {
  const messages = useActiveMessages();
  const byId = useExecutionStore((s) => s.byId);
  const prevRef = useRef<ActivityTurn[]>([]);
  return useMemo(() => {
    const next = activityTurns(messages, byId);
    const prev = prevRef.current;
    // 逐项引用比较：activityTurns 已按消息/runtime 身份缓存，若全部回合未变
    // （典型：其它会话的 execution 槽位刷新）则复用旧数组，下游 memo 得以跳过。
    if (
      prev.length === next.length &&
      prev.every((turn, i) => turn === next[i])
    ) {
      return prev;
    }
    prevRef.current = next;
    return next;
  }, [messages, byId]);
}

export function ActivityPanel() {
  const rawSection = useSidePanelStore((s) => s.activitySection);
  const section = normalizeActivitySection(rawSection);
  const onOpenRun = useRunDetailOpener();
  const conversationId = useChatPaneId();
  const turns = useActivityTurns();
  const batches = useMemo(() => activityBatches(turns), [turns]);

  useEffect(() => {
    if (!conversationId) return;
    for (const turn of turns) {
      if (!turn.historyComplete)
        void ensureFullMessageRuns(conversationId, turn.messageId);
    }
  }, [conversationId, turns]);
  const latest = turns.at(-1) ?? null;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-card"
      data-testid="activity-surface"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {section === "files" || section === "changes" ? (
          <p className="text-sm text-muted-foreground">
            正在打开{section === "files" ? "工作区文件" : "改动"}…
          </p>
        ) : section === "context" ? (
          <ActivityContextStatsView turns={turns} />
        ) : (
          <ActivityFeed
            latest={latest}
            batches={batches}
            onOpenRun={onOpenRun}
          />
        )}
      </div>
    </div>
  );
}

const ActivityFeed = memo(function ActivityFeed({
  latest,
  batches,
  onOpenRun,
}: {
  latest: ActivityTurn | null;
  batches: ActivityBatch[];
  onOpenRun: OpenRun;
}) {
  if (!latest?.execution && !batches.length) return <EmptyState />;
  return (
    <div className="space-y-4">
      {latest?.execution ? <ExecutionSummary turn={latest} /> : null}
      {batches.length > 0 ? (
        <section className="space-y-2" aria-label="编排队列">
          <SectionLabel>编排队列</SectionLabel>
          <TeamList batches={batches} onOpenRun={onOpenRun} />
        </section>
      ) : null}
    </div>
  );
});

function EmptyState() {
  return (
    <p className="py-8 text-center text-sm text-muted-foreground">
      此会话还没有已记录的编排活动。
    </p>
  );
}

function ExecutionSummary({ turn }: { turn: ActivityTurn }) {
  const execution = turn.execution;
  if (!execution) return null;
  const runs = execution.runs;
  const complete = runs.filter((run) => run.status === "completed").length;
  const failed = runs.filter((run) => run.status === "failed").length;
  const active = runs.filter((run) => run.status === "running").length;
  const waiting = runs.filter((run) => run.status === "pending").length;
  return (
    <section className="border-b border-border pb-3">
      <h2 className="text-sm font-semibold">
        {execution.taskSummary || "当前回合"}
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        {complete}/{runs.length} 完成{active ? ` · ${active} 执行中` : ""}
        {failed ? ` · ${failed} 失败` : ""}
        {waiting ? ` · ${waiting} 等待调度` : ""}
      </p>
      {!turn.historyComplete && (
        <p className="mt-1 text-xs text-warning">
          历史事件仍在补齐，当前状态可能不完整。
        </p>
      )}
    </section>
  );
}

const TeamList = memo(function TeamList({
  batches,
  onOpenRun,
}: { batches: ActivityBatch[]; onOpenRun: OpenRun }) {
  const stopping = useRunStopPendingStore((s) => s.pending);
  const connection = useServerHealthStore((s) => s.status);
  const error = useActiveError();
  const synchronization =
    connection === "offline"
      ? "连接中断，等待同步"
      : isReconnectRetryBanner(error)
        ? "正在重连，等待同步"
        : connection === "checking"
          ? "连接状态确认中，等待同步"
          : null;
  if (!batches.length) return null;
  return (
    <div className="space-y-3">
      {batches.map((batch) => (
        <section
          key={batch.key}
          className="border-b border-border pb-3 last:border-0"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="truncate text-xs font-semibold">
              {batch.label} · {batch.turn.execution?.taskSummary || "回合"}
            </h3>
            {!batch.identityConfirmed && (
              <span className="shrink-0 text-xs text-warning">
                未回传稳定批次身份
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {batch.turn.isReplay
              ? "历史回放，非实时状态"
              : (synchronization ??
                (batch.turn.message.isStreaming && batch.turn.historyComplete
                  ? "回合接收中，仅展示已回传状态"
                  : "实时状态未确认，仅展示已回传状态"))}
          </p>
          {!batch.turn.historyComplete && (
            <p className="mt-1 text-xs text-warning">
              历史事件待补齐；本组状态可能不完整。
            </p>
          )}
          <ul className="mt-2 space-y-1">
            {batch.runs.map((run) => {
              const agent = batch.turn.execution?.agents.find(
                (item) => item.id === run.agentId,
              );
              const color =
                run.status === "completed"
                  ? "text-success"
                  : run.status === "failed"
                    ? "text-destructive"
                    : run.status === "running"
                      ? "text-primary"
                      : "text-muted-foreground";
              const mark =
                run.status === "completed"
                  ? "✓"
                  : run.status === "failed"
                    ? "×"
                    : run.status === "running"
                      ? "•"
                      : run.status === "pending"
                        ? "…"
                        : run.status === "cancelled"
                          ? "—"
                          : "–";
              const executionId = batch.turn.execution?.id;
              const stopPending =
                (run.status === "pending" || run.status === "running") &&
                (stopping.has(`${executionId}:${run.id}`) ||
                  stopping.has(`${executionId}:*`));
              const label = stopPending
                ? "停止请求中"
                : runStatusLabel(run.status);
              const pendingDecision = run.escalations.find(
                (entry) => entry.status === "pending",
              );
              const toolWait =
                !batch.turn.isReplay && agent?.currentRunId === run.id
                  ? agent.toolExecutionLive
                  : null;
              const receivedActivity =
                run.status === "running"
                  ? pendingDecision
                    ? `等待${pendingDecision.awaiting === "ceo" ? "主管" : "用户"}决策：${pendingDecision.question}`
                    : run.phase === "waiting_children" ||
                        run.phase === "winding_down"
                      ? runPhaseLabel(run.phase, run.phaseTool)
                      : toolWait
                        ? `工具 ${toolWait.toolName} · ${toolPhaseText(toolWait.phase) ?? "阶段未回传"}`
                        : runPhaseLabel(run.phase, run.phaseTool)
                  : null;
              const detail =
                run.status === "pending" || run.status === "running"
                  ? (receivedActivity ?? "等待原因未回传")
                  : null;
              // A hydrated/detached graph alone does not prove a live receiving turn.
              const breathing =
                run.status === "running" &&
                !stopPending &&
                !batch.turn.isReplay &&
                batch.turn.historyComplete &&
                batch.turn.message.isStreaming &&
                connection === "online" &&
                !synchronization;
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenRun(
                        batch.turn.messageId,
                        run.id,
                        agent?.role ?? "任务",
                      )
                    }
                    className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    title={`${agent?.role ?? "任务"} · ${run.task} · ${label}${detail ? ` · ${detail}` : ""}`}
                  >
                    <span
                      className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs ${color} ${breathing ? "motion-safe:animate-pulse [animation-duration:2.4s] motion-reduce:animate-none" : ""}`}
                      aria-hidden
                    >
                      {mark}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs">
                      {agent?.role || "任务"}
                      <span className="ml-2 text-muted-foreground">
                        {run.task}
                      </span>
                      {detail && (
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {detail}
                        </span>
                      )}
                    </span>
                    <span className={`shrink-0 text-xs ${color}`}>{label}</span>
                  </button>
                  {run.error && (
                    <p className="ml-8 text-xs text-destructive">{run.error}</p>
                  )}
                  {run.escalations.length > 0 && (
                    <p className="ml-8 text-xs text-muted-foreground">
                      有升级记录，处理状态请看详情
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
});
