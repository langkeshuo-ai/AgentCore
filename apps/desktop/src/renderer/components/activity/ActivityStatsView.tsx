import { SectionLabel } from "@/components/ui";
import {
  formatCompact,
  formatCost,
  formatDuration,
  formatOutputSpeed,
  formatTtft,
} from "@/lib/format";
import type { ProcessStep } from "@/types/events";
import { ContextUsageBreakdown } from "./ContextUsageBreakdown";
import type { ActivityTurn } from "./activityProjection";
import {
  Metric,
  turnOutcomeText,
  turnUsage,
  usageCacheRatio,
} from "./activityVisuals";

type ToolStep = Extract<ProcessStep, { kind: "tool" }>;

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
  const usage = latest ? turnUsage(latest) : null;
  const cacheRatio = usageCacheRatio(usage);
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
  const toolCounts = { success: 0, error: 0, running: 0, redirect: 0 };
  const toolByName = new Map<string, { total: number; success: number }>();
  let skillCalls = 0;
  let consultCalls = 0;
  let mcpCalls = 0;
  for (const step of toolCalls) {
    if (step.status === "success") toolCounts.success += 1;
    else if (step.status === "error") toolCounts.error += 1;
    else if (step.status === "running") toolCounts.running += 1;
    else if (step.status === "redirect") toolCounts.redirect += 1;
    const current = toolByName.get(step.tool_name) ?? {
      total: 0,
      success: 0,
    };
    current.total += 1;
    if (step.status === "success") current.success += 1;
    toolByName.set(step.tool_name, current);
    if (step.tool_name === "consult_skill") skillCalls += 1;
    if (step.tool_name === "consult") consultCalls += 1;
    if (step.tool_name.startsWith("mcp_")) mcpCalls += 1;
  }
  if (!latest) return <EmptyState />;

  const contextBlocks = [
    ...(latest.message.captainContext ?? []),
    ...(latest.execution?.runs.flatMap((run) => run.receivedContext) ?? []),
  ];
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
      <section className="space-y-1" aria-label="回合概览">
        <SectionLabel>回合概览</SectionLabel>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <Metric label="回合状态" value={turnOutcomeText(latest)} />
          <Metric label="回合用时" value={durationText} />
          <Metric label="费用" value={costText} />
        </div>
      </section>

      <section className="space-y-2" aria-label="Token 用量">
        <SectionLabel>Token 用量</SectionLabel>
        {usage !== null && usage !== undefined ? (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2 text-xs">
              <Metric label="输入 token" value={formatCompact(usage.input)} />
              <Metric label="输出 token" value={formatCompact(usage.output)} />
              <Metric
                label="合计 token"
                value={formatCompact(usage.input + usage.output)}
              />
              <Metric
                label="推理 token"
                value={formatCompact(usage.reasoning)}
              />
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <Metric label="缓存命中" value={formatCompact(usage.cache_hit)} />
              <Metric
                label="缓存未命中"
                value={formatCompact(usage.cache_miss)}
              />
            </div>
            {cacheRatio !== null ? (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
                  <span>输入缓存</span>
                  <span className="tabular-nums">
                    命中 {formatCompact(usage.cache_hit)} · 未命中{" "}
                    {formatCompact(usage.cache_miss)}
                  </span>
                </div>
                <div
                  role="img"
                  aria-label={`输入缓存：命中 ${formatCompact(usage.cache_hit)}，未命中 ${formatCompact(usage.cache_miss)}`}
                  className="flex h-2 overflow-hidden rounded-full bg-muted"
                >
                  {usage.cache_hit > 0 ? (
                    <span
                      className="bg-primary"
                      style={{ width: `${cacheRatio * 100}%` }}
                    />
                  ) : null}
                  {usage.cache_miss > 0 ? (
                    <span
                      className="bg-muted-foreground/40"
                      style={{ width: `${(1 - cacheRatio) * 100}%` }}
                    />
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                缓存比例未回传或与输入不匹配，不推算。
              </p>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Token 用量未回传</p>
        )}
      </section>

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">
          更多回合指标（首字延迟 / 输出速度 / 轮次）
        </summary>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Metric label="首字延迟" value={ttftText} />
          <Metric label="输出速度" value={speedText} />
          <Metric label="轮次" value={roundsText} />
        </div>
        <p className="mt-2 text-muted-foreground">
          用时、首字延迟与输出速度仅来自回执；缺失不推算。
        </p>
      </details>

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

      <ContextUsageBreakdown blocks={contextBlocks} />

      <div className="space-y-1 text-xs">
        <p className="text-muted-foreground">
          工具计数仅含已回传步骤，不代表完整调用总数。
        </p>
        <p>
          已回传工具步骤：{hasProcessEvidence ? toolCalls.length : "未回传"}
        </p>
        <p>
          已回传工具成功步骤：
          {hasProcessEvidence ? toolCounts.success : "未回传"}
        </p>
        <p>
          已回传工具失败步骤：
          {hasProcessEvidence ? toolCounts.error : "未回传"}
        </p>
        <p>
          已回传工具运行中步骤：
          {hasProcessEvidence ? toolCounts.running : "未回传"}
        </p>
        <p>
          已回传工具重定向步骤：
          {hasProcessEvidence ? toolCounts.redirect : "未回传"}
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
          <details className="space-y-0.5">
            <summary className="cursor-pointer text-muted-foreground">
              按工具名称 · {toolByName.size} 项
            </summary>
            {[...toolByName.entries()]
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([name, counts]) => (
                <p key={name}>
                  {name}：{counts.total} 次，成功 {counts.success}
                </p>
              ))}
          </details>
        )}
        {!latest.historyComplete && (
          <p className="text-warning">
            历史过程记录不完整，计数仅代表已回传部分。
          </p>
        )}
      </div>

      {latest.execution?.runs.length ? (
        <details className="space-y-1">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Run 明细 · {latest.execution.runs.length} 项
          </summary>
          {latest.execution.runs.map((run) => {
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
        </details>
      ) : null}
    </section>
  );
}

function EmptyState() {
  return (
    <p className="py-8 text-center text-sm text-muted-foreground">
      此会话还没有已记录的编排活动。
    </p>
  );
}
