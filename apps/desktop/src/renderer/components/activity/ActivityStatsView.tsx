import { SectionLabel } from "@/components/ui";
import {
  formatCompact,
  formatCost,
  formatDuration,
  formatOutputSpeed,
  formatTtft,
} from "@/lib/format";
import type { ProcessStep } from "@/types/events";
import type { ActivityTurn } from "./activityProjection";

type ToolStep = Extract<ProcessStep, { kind: "tool" }>;

function outcomeText(turn: ActivityTurn): string {
  const outcome = turn.message.outcome ?? turn.message.status ?? null;
  switch (outcome) {
    case "ok":
    case "complete":
      return "完成";
    case "partial":
      return "部分完成";
    case "paused":
      return "已暂停";
    case "error":
    case "failed":
      return "失败";
    case "running":
      return "进行中";
    case "incomplete":
      return "未完成";
    default:
      return "未回传";
  }
}

function runStatusText(status: string): string {
  switch (status) {
    case "completed":
      return "完成";
    case "failed":
      return "失败";
    case "running":
      return "运行中";
    case "pending":
      return "排队";
    case "skipped":
      return "跳过";
    case "cancelled":
      return "取消";
    default:
      return status;
  }
}

export function ActivityStatsView({ turns }: { turns: ActivityTurn[] }) {
  const latest = turns.at(-1);
  const hasSettledUsage = latest?.message.usage != null;
  const usage = latest?.message.usage ?? latest?.message.accruedUsage ?? null;
  const tools = new Map<string, ToolStep>();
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
  const toolSuccess = toolCalls.filter(
    (step) => step.status === "success",
  ).length;
  const toolFailed = toolCalls.filter((step) => step.status === "error").length;
  const toolRunning = toolCalls.filter(
    (step) => step.status === "running",
  ).length;
  const toolRedirect = toolCalls.filter(
    (step) => step.status === "redirect",
  ).length;
  const toolByName = new Map<string, { total: number; success: number }>();
  for (const step of toolCalls) {
    const current = toolByName.get(step.tool_name) ?? {
      total: 0,
      success: 0,
    };
    current.total += 1;
    if (step.status === "success") current.success += 1;
    toolByName.set(step.tool_name, current);
  }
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

  const contextBlocks = [
    ...(latest.message.captainContext ?? []),
    ...(latest.execution?.runs.flatMap((run) => run.receivedContext) ?? []),
  ];
  const hasContextEvidence = contextBlocks.length > 0;
  const contextChars = contextBlocks.reduce(
    (sum, block) => sum + (block.chars ?? 0),
    0,
  );
  const contextTruncated = contextBlocks.filter(
    (block) => block.truncated,
  ).length;
  const durationText =
    latest.message.durationMs != null
      ? formatDuration(latest.message.durationMs)
      : "未回传";
  const ttftText =
    latest.message.ttftMs != null
      ? (formatTtft(latest.message.ttftMs) ?? "未回传")
      : "未回传";
  const speedText =
    usage && latest.message.generationMs != null
      ? (formatOutputSpeed(usage.output, latest.message.generationMs) ??
        "未回传")
      : "未回传";
  const roundsText =
    latest.message.rounds != null ? String(latest.message.rounds) : "未回传";
  const costText = latest.message.cost
    ? formatCost(latest.message.cost.total, latest.message.cost.currency)
    : "未回传";
  const sessionDurationTurns = turns.filter(
    (turn) => turn.message.durationMs != null,
  );
  const sessionDurationMs = sessionDurationTurns.reduce(
    (sum, turn) => sum + (turn.message.durationMs ?? 0),
    0,
  );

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
          <Metric label="推理 token" value={formatCompact(usage.reasoning)} />
          <Metric label="缓存命中" value={formatCompact(usage.cache_hit)} />
          <Metric label="缓存未命中" value={formatCompact(usage.cache_miss)} />
          <Metric
            label="合计 token"
            value={formatCompact(usage.input + usage.output)}
          />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Token 用量未回传</p>
      )}

      <div className="grid grid-cols-2 gap-2 text-xs">
        <Metric label="回合状态" value={outcomeText(latest)} />
        <Metric label="回合用时" value={durationText} />
        <Metric label="首字延迟" value={ttftText} />
        <Metric label="输出速度" value={speedText} />
        <Metric label="轮次" value={roundsText} />
        <Metric label="费用" value={costText} />
      </div>
      <p className="text-xs text-muted-foreground">
        用时、首字延迟与输出速度仅来自回执；缺失不推算。
      </p>

      <section className="space-y-1" aria-label="会话统计">
        <SectionLabel>会话</SectionLabel>
        <p className="text-xs">回合数：{turns.length}</p>
        <p className="text-xs">
          累计用时（已回传）：
          {sessionDurationTurns.length > 0
            ? formatDuration(sessionDurationMs)
            : "未回传"}
        </p>
      </section>

      <section className="space-y-1" aria-label="上下文统计">
        <SectionLabel>上下文</SectionLabel>
        {hasContextEvidence ? (
          <p className="text-xs">
            上下文块：{contextBlocks.length} · 字符：
            {formatCompact(contextChars)} · 截断：{contextTruncated}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">上下文未回传</p>
        )}
      </section>

      <div className="space-y-1 text-xs">
        <p className="text-muted-foreground">
          工具计数仅含已回传步骤，不代表完整调用总数。
        </p>
        <p>
          已回传工具步骤：{hasProcessEvidence ? toolCalls.length : "未回传"}
        </p>
        <p>
          已回传工具成功步骤：
          {hasProcessEvidence ? toolSuccess : "未回传"}
        </p>
        <p>
          已回传工具失败步骤：
          {hasProcessEvidence ? toolFailed : "未回传"}
        </p>
        <p>
          已回传工具运行中步骤：
          {hasProcessEvidence ? toolRunning : "未回传"}
        </p>
        <p>
          已回传工具重定向步骤：
          {hasProcessEvidence ? toolRedirect : "未回传"}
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
        {toolByName.size > 0 && (
          <div className="space-y-0.5">
            <p className="text-muted-foreground">按工具名称：</p>
            {[...toolByName.entries()]
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([name, counts]) => (
                <p key={name}>
                  {name}：{counts.total} 次，成功 {counts.success}
                </p>
              ))}
          </div>
        )}
        {!latest.historyComplete && (
          <p className="text-warning">
            历史过程记录不完整，计数仅代表已回传部分。
          </p>
        )}
      </div>

      {latest.execution?.runs.map((run) => {
        const role =
          latest.execution?.agents.find((agent) => agent.id === run.agentId)
            ?.role ?? "任务";
        return (
          <div key={run.id} className="space-y-0.5">
            <p className="text-xs text-muted-foreground">
              {role}：
              {run.usage
                ? `${formatCompact(run.usage.input + run.usage.output)} token`
                : "用量未回传"}
              （Run 明细）
            </p>
            <p className="text-xs text-muted-foreground">
              {role}：{runStatusText(run.status)} ·{" "}
              {run.durationMs != null
                ? formatDuration(run.durationMs)
                : "用时未回传"}{" "}
              · {run.model ?? "模型未回传"}
            </p>
          </div>
        );
      })}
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
