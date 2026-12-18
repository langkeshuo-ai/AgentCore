import { formatCompact } from "@/lib/format";
import type { ProcessStep } from "@/types/events";
import type { ActivityTurn } from "./activityProjection";

export function ActivityStatsView({ turns }: { turns: ActivityTurn[] }) {
  const latest = turns.at(-1);
  const hasSettledUsage = latest?.message.usage != null;
  const usage = latest?.message.usage ?? latest?.message.accruedUsage ?? null;
  const tools = new Map<string, Extract<ProcessStep, { kind: "tool" }>>();
  for (const step of latest?.message.process ?? []) {
    if (step.kind === "tool") tools.set(`captain:${step.id}`, step);
  }
  for (const run of latest?.execution?.runs ?? []) {
    for (const step of run.process) {
      if (step.kind === "tool") tools.set(`run:${run.id}:${step.id}`, step);
    }
  }
  const toolCalls = [...tools.values()];
  // Empty/synthesized process lanes do not attest that no tools were called.
  const hasProcessEvidence = toolCalls.length > 0;
  const skillCalls = toolCalls.filter(
    (step) => step.tool_name === "consult_skill",
  ).length;
  const consultCalls = toolCalls.filter(
    (step) => step.tool_name === "consult",
  ).length;
  const mcpCalls = toolCalls.filter((step) =>
    step.tool_name.startsWith("mcp_"),
  ).length;
  if (!latest) return <EmptyState />;
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-semibold">
        {latest.execution?.taskSummary || "最近回合"}
      </h3>
      <p className="text-xs text-muted-foreground">
        {hasSettledUsage
          ? "回合回执合计，不与 Run 明细重复相加。"
          : latest.message.accruedUsage
            ? "主管已回传用量，非团队合计。"
            : "回合用量未回传。"}
      </p>
      {usage !== null && usage !== undefined ? (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <Metric label="输入 token" value={formatCompact(usage.input)} />
          <Metric label="输出 token" value={formatCompact(usage.output)} />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Token 用量未回传</p>
      )}
      <div className="space-y-1 text-xs">
        <p className="text-muted-foreground">
          工具计数仅含已回传步骤，不代表完整调用总数。
        </p>
        <p>
          已回传工具步骤：{hasProcessEvidence ? toolCalls.length : "未回传"}
        </p>
        <p>
          已回传工具成功步骤：
          {hasProcessEvidence
            ? toolCalls.filter((step) => step.status === "success").length
            : "未回传"}
        </p>
        <p className="text-muted-foreground">
          已配置、已挂载、收到上下文不等于实际调用或成功；成功仅按 success
          回执计数。编排工具以团队标记呈现，不计入工具步骤。
        </p>
        <p>
          明确 Skill 调用：
          {skillCalls > 0
            ? skillCalls
            : consultCalls > 0
              ? "归属未知"
              : "未回传"}
        </p>
        {skillCalls > 0 && (
          <p className="text-muted-foreground">
            consult_skill 仅表示查阅调用，不证明 Skill 已执行。
          </p>
        )}
        {consultCalls > 0 && (
          <p className="text-muted-foreground">
            统一 consult：{consultCalls} 次，Skill/规则/记忆归属未标注
          </p>
        )}
        <p>
          MCP 工具名调用：{mcpCalls > 0 ? mcpCalls : "未回传"}（Connector
          来源未完整标注）
        </p>
        {!latest.historyComplete && (
          <p className="text-warning">
            历史过程记录不完整，计数仅代表已回传部分。
          </p>
        )}
      </div>
      {latest.execution?.runs.map((run) => (
        <p key={run.id} className="text-xs text-muted-foreground">
          {latest.execution?.agents.find((agent) => agent.id === run.agentId)
            ?.role ?? "任务"}
          ：
          {run.usage
            ? `${formatCompact(run.usage.input + run.usage.output)} token`
            : "用量未回传"}
          （Run 明细）
        </p>
      ))}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-l-2 border-primary/50 pl-2">
      <p className="text-muted-foreground">{label}</p>
      <p className="font-medium tabular-nums">{value}</p>
    </div>
  );
}

function EmptyState() {
  return (
    <p className="py-8 text-center text-sm text-muted-foreground">
      此会话还没有已记录的编排活动。
    </p>
  );
}
