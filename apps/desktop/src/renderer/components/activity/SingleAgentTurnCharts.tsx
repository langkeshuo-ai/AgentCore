import { formatCompact, formatDuration } from "@/lib/format";
import type { ProcessStep } from "@/types/events";
import type { ReactNode } from "react";
import type { ActivityTurn } from "./activityProjection";
import { type BarSegment, StackedBar, turnUsage } from "./activityVisuals";

type ToolStep = Extract<ProcessStep, { kind: "tool" }>;

function toolSteps(turn: ActivityTurn): ToolStep[] {
  return (turn.message.process ?? []).filter(
    (step): step is ToolStep => step.kind === "tool",
  );
}

function legendText(segments: readonly BarSegment[]): string {
  return segments
    .filter((segment) => segment.value > 0)
    .map((segment) => `${segment.label} ${segment.display ?? segment.value}`)
    .join("，");
}

function ChartCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-md border border-border bg-muted/20 p-2">
      <h3 className="mb-1 text-xs font-medium">{title}</h3>
      {children}
    </section>
  );
}

export function SingleAgentTurnCharts({ turn }: { turn: ActivityTurn }) {
  const usage = turnUsage(turn);
  const tools = toolSteps(turn);

  const input = usage?.input ?? 0;
  const output = usage?.output ?? 0;
  const cacheHit = usage?.cache_hit ?? 0;
  const cacheMiss = usage?.cache_miss ?? 0;
  const reasoning = usage?.reasoning ?? 0;
  const cacheSplitValid = input > 0 && cacheHit + cacheMiss === input;
  const inputSegments: BarSegment[] =
    input > 0
      ? cacheSplitValid
        ? [
            {
              label: "缓存命中",
              value: cacheHit,
              color: "bg-primary",
              display: formatCompact(cacheHit),
            },
            {
              label: "缓存未命中",
              value: cacheMiss,
              color: "bg-muted-foreground/40",
              display: formatCompact(cacheMiss),
            },
          ]
        : [
            {
              label: "输入",
              value: input,
              color: "bg-primary",
              display: formatCompact(input),
            },
          ]
      : [];

  const reasoningInOutput =
    output > 0 && reasoning > 0 && reasoning <= output ? reasoning : 0;
  const outputSegments: BarSegment[] =
    output > 0
      ? reasoningInOutput > 0
        ? [
            {
              label: "推理",
              value: reasoningInOutput,
              color: "bg-warning",
              display: formatCompact(reasoningInOutput),
            },
            {
              label: "正文",
              value: output - reasoningInOutput,
              color: "bg-success",
              display: formatCompact(output - reasoningInOutput),
            },
          ]
        : [
            {
              label: "输出",
              value: output,
              color: "bg-success",
              display: formatCompact(output),
            },
          ]
      : [];

  const durationMs = turn.message.durationMs;
  const ttftMs = turn.message.ttftMs;
  const generationMs = turn.message.generationMs;
  const hasDuration = durationMs != null && durationMs > 0;
  const hasTimingBreakdown =
    hasDuration &&
    ttftMs != null &&
    generationMs != null &&
    ttftMs + generationMs <= durationMs;
  const timingSegments: BarSegment[] = hasDuration
    ? hasTimingBreakdown
      ? [
          {
            label: "首字",
            value: ttftMs,
            color: "bg-primary",
            display: formatDuration(ttftMs),
          },
          {
            label: "生成",
            value: generationMs,
            color: "bg-success",
            display: formatDuration(generationMs),
          },
          ...(durationMs - ttftMs - generationMs > 0
            ? [
                {
                  label: "其他",
                  value: durationMs - ttftMs - generationMs,
                  color: "bg-muted-foreground/40",
                  display: formatDuration(durationMs - ttftMs - generationMs),
                },
              ]
            : []),
        ]
      : [
          {
            label: "总用时",
            value: durationMs,
            color: "bg-primary",
            display: formatDuration(durationMs),
          },
        ]
    : [];

  const toolSegments: BarSegment[] = [
    {
      label: "成功",
      value: tools.filter((step) => step.status === "success").length,
      color: "bg-success",
    },
    {
      label: "失败",
      value: tools.filter((step) => step.status === "error").length,
      color: "bg-destructive",
    },
    {
      label: "进行中",
      value: tools.filter((step) => step.status === "running").length,
      color: "bg-primary",
    },
    {
      label: "重定向",
      value: tools.filter((step) => step.status === "redirect").length,
      color: "bg-warning",
    },
  ]
    .filter((segment) => segment.value > 0)
    .map((segment) => ({ ...segment, display: String(segment.value) }));

  const inputLabel = `输入 token 构成：${legendText(inputSegments)}；共 ${formatCompact(input)}`;
  const outputLabel = `输出 token 构成：${legendText(outputSegments)}；共 ${formatCompact(output)}`;
  const timingLabel = `时延分段：${legendText(timingSegments)}；共 ${formatDuration(durationMs ?? 0)}`;
  const toolLabel = `工具活动：${legendText(toolSegments)}；共 ${tools.length} 项`;

  return (
    <div className="mt-2 grid gap-2" aria-label="单代理回合可视化">
      <ChartCard title="Token 构成">
        {usage && (input > 0 || output > 0) ? (
          <div className="space-y-2">
            {input > 0 ? (
              <StackedBar
                segments={inputSegments}
                total={input}
                ariaLabel={inputLabel}
              />
            ) : null}
            {input > 0 && !cacheSplitValid ? (
              <p className="text-xs text-muted-foreground">
                缓存拆分未回传或不匹配，不推算。
              </p>
            ) : null}
            {output > 0 ? (
              <StackedBar
                segments={outputSegments}
                total={output}
                ariaLabel={outputLabel}
              />
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Token 用量未回传</p>
        )}
      </ChartCard>

      <ChartCard title="时延分段">
        {hasDuration ? (
          <>
            <StackedBar
              segments={timingSegments}
              total={durationMs}
              ariaLabel={timingLabel}
            />
            {!hasTimingBreakdown ? (
              <p className="text-xs text-muted-foreground">
                首字/生成明细未回传或不一致，仅显示总用时。
              </p>
            ) : null}
          </>
        ) : (
          <p className="text-xs text-muted-foreground">回合用时未回传</p>
        )}
      </ChartCard>

      <ChartCard title="工具活动">
        {tools.length > 0 ? (
          <StackedBar
            segments={toolSegments}
            total={tools.length}
            ariaLabel={toolLabel}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            本回合无工具调用或步骤未回传
          </p>
        )}
      </ChartCard>
    </div>
  );
}
