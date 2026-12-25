import { ReceivedContextSection } from "@/components/chat/ReceivedContext";
import type { ReactNode } from "react";
import type { ActivityTurn } from "./activityProjection";

function EmptyState() {
  return (
    <p className="py-8 text-center text-sm text-muted-foreground">
      此会话还没有已记录的编排活动。
    </p>
  );
}

export function ActivityContextView({
  turns,
  emptyState,
}: {
  turns: ActivityTurn[];
  emptyState?: ReactNode;
}) {
  const entries = turns.filter(
    (turn) =>
      turn.execution ||
      turn.message.captainContext?.length ||
      turn.message.process?.length,
  );
  if (!entries.length) return <>{emptyState ?? <EmptyState />}</>;
  return (
    <div className="space-y-4">
      {entries.map((turn) => (
        <section
          key={turn.messageId}
          className="space-y-2 border-b border-border pb-3"
        >
          <h2 className="text-xs font-semibold">
            {turn.execution?.taskSummary || "回合上下文"}
          </h2>
          {turn.message.captainContext?.length ||
          turn.message.process?.length ? (
            <ReceivedContextSection
              blocks={turn.message.captainContext ?? []}
              process={turn.message.process}
            />
          ) : null}
          {!turn.message.captainContext?.length && (
            <p className="text-xs text-muted-foreground">主管上下文未回传</p>
          )}
          {turn.execution?.runs.map((run) => {
            const role =
              turn.execution?.agents.find((agent) => agent.id === run.agentId)
                ?.role ?? "任务";
            return (
              <div
                key={run.id}
                className="flex items-center justify-between gap-2 text-xs"
              >
                <span className="truncate">{role}</span>
                <div className="flex items-center gap-2">
                  <ReceivedContextSection
                    blocks={run.receivedContext}
                    process={run.process}
                  />
                  {!run.receivedContext.length && (
                    <span className="text-muted-foreground">
                      队员上下文未回传
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {!turn.historyComplete && (
            <p className="text-xs text-warning">
              历史事件仍在补齐，当前上下文可能不完整。
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
