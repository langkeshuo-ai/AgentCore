import { SectionLabel } from "@/components/ui";
import { useConversations } from "@/hooks/useConversations";
import { useLlmModelProfiles } from "@/hooks/useLlmModelProfiles";
import { useModels } from "@/hooks/useModels";
import { useChatPaneId, useChatPaneSliceKey } from "@/lib/chatPane";
import { contextBudgetForConversation } from "@/lib/composerModelProfile";
import { effectiveContextWindow } from "@/lib/contextBudget";
import {
  WINDOW_FILL_WARN_RATIO,
  captainCompletedModel,
  catalogContextLength,
  sessionWindowPrompt,
  windowFill,
} from "@/lib/windowFill";
import {
  assistantProjectionId,
  runtimeOf,
  useConversationStore,
} from "@/stores/conversation";
import { useExecutionStore } from "@/stores/execution";
import type { ContextBlockWire } from "@/types/events";
import { useMemo } from "react";
import { type BarSegment, StackedBar } from "./activityVisuals";

function formatContextTokens(n: number): string {
  if (n >= 10_000) {
    return `${(n / 10_000).toFixed(1).replace(/\.0$/, "")} 万`;
  }
  return Math.round(n).toLocaleString("en-US");
}

const EMPTY_FRAMES: [] = [];
const CONTEXT_COLORS = [
  "bg-primary",
  "bg-success",
  "bg-warning",
  "bg-destructive",
  "bg-muted-foreground",
  "bg-primary/60",
  "bg-success/60",
  "bg-warning/60",
  "bg-destructive/60",
  "bg-muted-foreground/60",
];

const CHANNEL_LABELS: Record<string, string> = {
  system: "系统提示",
  tools: "工具",
  history: "消息",
  request: "请求",
  materials: "材料",
  team_position: "团队定位",
  dependency: "依赖上下文",
  workspace: "工作区",
  task: "任务",
  deliverable: "交付物",
  team_brief: "团队简报",
  gate_notes: "门禁记录",
  steer: "引导",
  team_result: "团队结果",
  round_focus: "回合焦点",
  opponent: "对手",
  challenge: "质询",
  cross_exam: "交叉质询",
  witness_exam: "证人询问",
  closing: "结案陈词",
  attack: "攻击",
  defense: "防御",
  rebuttal: "反驳",
  thread: "线程",
  crux: "关键点",
  interjection: "插话",
  continuation: "续写",
};

function lastAssistant(messages: ReturnType<typeof runtimeOf>["messages"]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") return messages[i];
  }
  return null;
}

const TOP_CONTEXT_GROUPS = 6;

function ContextGroupRow({
  label,
  chars,
  totalChars,
  color,
}: {
  label: string;
  chars: number;
  totalChars: number;
  color: string;
}) {
  return (
    <li className="flex items-center justify-between gap-2">
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={`size-1.5 shrink-0 rounded-full ${color}`}
        />
        <span className="truncate">{label}</span>
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {formatContextTokens(chars)} 字 ·{" "}
        {totalChars > 0 ? ((chars / totalChars) * 100).toFixed(1) : "0.0"}%
      </span>
    </li>
  );
}

export function ContextUsageBreakdown({
  blocks,
}: {
  blocks: readonly ContextBlockWire[];
}) {
  const conversationId = useChatPaneId();
  const paneKey = useChatPaneSliceKey();
  const messages = useConversationStore((s) => runtimeOf(s, paneKey).messages);
  const measured = useConversationStore(
    (s) => runtimeOf(s, paneKey).ceoWindowTokens,
  );
  const { data: catalog } = useModels();
  useLlmModelProfiles();
  useConversations();
  const contextBudget = conversationId
    ? contextBudgetForConversation(conversationId)
    : null;
  const message = lastAssistant(messages);
  const projectionId = message ? assistantProjectionId(message) : null;
  const frames = useExecutionStore((s) =>
    projectionId ? s.byId[projectionId]?.frames : undefined,
  );
  const used = sessionWindowPrompt(measured, messages);
  const catalogWindow = catalogContextLength(catalog?.models ?? [], {
    modelId: captainCompletedModel(frames ?? EMPTY_FRAMES),
  });
  const windowTokens = effectiveContextWindow(catalogWindow, contextBudget);
  const fill =
    used != null && windowTokens != null
      ? windowFill(used, windowTokens)
      : null;
  const warn = Boolean(fill && fill.ratio >= WINDOW_FILL_WARN_RATIO);

  const groups = useMemo(() => {
    const map = new Map<
      string,
      { label: string; chars: number; blocks: number }
    >();
    for (const block of blocks) {
      const label = CHANNEL_LABELS[block.channel] ?? block.channel;
      const current = map.get(label) ?? { label, chars: 0, blocks: 0 };
      current.chars += block.chars;
      current.blocks += 1;
      map.set(label, current);
    }
    return [...map.values()].sort((a, b) => b.chars - a.chars);
  }, [blocks]);
  const totalChars = groups.reduce((sum, group) => sum + group.chars, 0);
  const truncated = blocks.filter((block) => block.truncated).length;
  const topGroups = groups.slice(0, TOP_CONTEXT_GROUPS);
  const restGroups = groups.slice(TOP_CONTEXT_GROUPS);
  const otherChars = restGroups.reduce((sum, group) => sum + group.chars, 0);
  const segments: BarSegment[] = [
    ...topGroups.map((group, index) => ({
      label: group.label,
      value: group.chars,
      color: CONTEXT_COLORS[index % CONTEXT_COLORS.length],
      display: formatContextTokens(group.chars),
    })),
    ...(otherChars > 0
      ? [
          {
            label: "其他",
            value: otherChars,
            color: "bg-muted-foreground/40",
            display: formatContextTokens(otherChars),
          },
        ]
      : []),
  ];
  const windowSegments: BarSegment[] = fill
    ? [
        {
          label: "已使用",
          value: fill.used,
          color: warn ? "bg-warning" : "bg-primary",
          display: formatContextTokens(fill.used),
        },
        {
          label: "剩余",
          value: Math.max(0, fill.window - fill.used),
          color: "bg-muted-foreground/30",
          display: formatContextTokens(Math.max(0, fill.window - fill.used)),
        },
      ]
    : [];
  const windowAria = fill
    ? `上下文窗口：已使用 ${formatContextTokens(fill.used)}，剩余 ${formatContextTokens(Math.max(0, fill.window - fill.used))}；共 ${formatContextTokens(fill.window)}`
    : "";
  const blockAria = `上下文块构成：${segments
    .map((segment) => `${segment.label} ${segment.display ?? segment.value} 字`)
    .join("，")}；共 ${formatContextTokens(totalChars)} 字`;

  return (
    <section className="space-y-2" aria-label="上下文统计">
      <div className="flex items-baseline justify-between gap-2">
        <SectionLabel>上下文</SectionLabel>
        <span className="text-xs tabular-nums text-muted-foreground">
          {fill
            ? `已使用 ${Math.floor(fill.ratio * 100)}%`
            : used != null
              ? `已使用 ${formatContextTokens(used)}`
              : "窗口未回传"}
        </span>
      </div>
      {fill ? (
        <div className="space-y-1">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground">上下文窗口</span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokens(fill.used)} /{" "}
              {formatContextTokens(fill.window)}
            </span>
          </div>
          <StackedBar
            segments={windowSegments}
            total={fill.window}
            ariaLabel={windowAria}
          />
        </div>
      ) : used != null ? (
        <p className="text-xs text-muted-foreground">
          已使用 {formatContextTokens(used)} token；窗口大小未回传。
        </p>
      ) : null}
      {blocks.length > 0 ? (
        <div className="space-y-1">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground">上下文块构成</span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokens(totalChars)} 字
            </span>
          </div>
          <StackedBar
            segments={segments}
            total={totalChars}
            ariaLabel={blockAria}
            showLegend={false}
          />
          <ul className="space-y-0.5 text-xs">
            {topGroups.map((group, index) => (
              <ContextGroupRow
                key={group.label}
                label={group.label}
                chars={group.chars}
                totalChars={totalChars}
                color={CONTEXT_COLORS[index % CONTEXT_COLORS.length]}
              />
            ))}
            {restGroups.length > 0 ? (
              <ContextGroupRow
                key="其他"
                label="其他"
                chars={otherChars}
                totalChars={totalChars}
                color="bg-muted-foreground/40"
              />
            ) : null}
          </ul>
          {restGroups.length > 0 ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                其余 {restGroups.length} 类
              </summary>
              <ul className="mt-1 space-y-0.5">
                {restGroups.map((group, index) => (
                  <ContextGroupRow
                    key={group.label}
                    label={group.label}
                    chars={group.chars}
                    totalChars={totalChars}
                    color={
                      CONTEXT_COLORS[
                        (TOP_CONTEXT_GROUPS + index) % CONTEXT_COLORS.length
                      ]
                    }
                  />
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">上下文未回传</p>
      )}
      {blocks.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          上下文块：{blocks.length} · 字符：{formatContextTokens(totalChars)} ·
          截断：
          {truncated}
        </p>
      ) : null}
    </section>
  );
}
