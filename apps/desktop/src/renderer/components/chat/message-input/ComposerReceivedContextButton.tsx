import { ReceivedContextDialog } from "@/components/chat/ReceivedContext";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useModels } from "@/hooks/useModels";
import { useChatPaneId, useChatPaneSliceKey } from "@/lib/chatPane";
import { useComposerActiveProfile } from "@/lib/composerModelProfile";
import { effectiveContextWindow } from "@/lib/contextBudget";
import { cn } from "@/lib/utils";
import {
  WINDOW_FILL_WARN_RATIO,
  captainCompletedModel,
  catalogContextLength,
  sessionWindowPrompt,
  windowFill,
  windowFillLabel,
} from "@/lib/windowFill";
import {
  type Message,
  assistantProjectionId,
  runtimeOf,
  useConversationStore,
} from "@/stores/conversation";
import { useExecutionStore } from "@/stores/execution";
import type { ContextBlockWire, ProcessStep } from "@/types/events";
import { useEffect, useState } from "react";

const EMPTY_BLOCKS: ContextBlockWire[] = [];
const EMPTY_PROCESS: ProcessStep[] = [];
const EMPTY_FRAMES: [] = [];

function lastAssistant(messages: Message[]): Message | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") return messages[i];
  }
  return null;
}

/**
 * 输入框下方的上下文胶囊进度条：当前这场 CEO「收到的上下文」占有效窗口的比例。
 * 气泡底栏仍留当时快照，这里不替代。第一帧 `run_context` 写进最后一条助手泡就亮，不等停笔；
 * 弹窗开着跟 blocks / process 变长。每次 CEO 请求 usage 返回就改写水位（实时变化）。
 * 条宽 = 本场水位 / 有效窗口（装配上调低的那一档，否则目录窗口）；本场还没有观测时，
 * 用最近一条已落盘的水位。点击打开收到的上下文弹窗。
 */
export function ComposerReceivedContextButton() {
  const conversationId = useChatPaneId();
  const paneKey = useChatPaneSliceKey();
  const messages = useConversationStore((s) => runtimeOf(s, paneKey).messages);
  const measured = useConversationStore(
    (s) => runtimeOf(s, paneKey).ceoWindowTokens,
  );
  const message = lastAssistant(messages);
  const projectionId = message ? assistantProjectionId(message) : null;
  const frames = useExecutionStore((s) =>
    projectionId ? s.byId[projectionId]?.frames : undefined,
  );
  const { data: catalog } = useModels();
  const profile = useComposerActiveProfile();
  const [open, setOpen] = useState(false);
  const blocks = message?.captainContext ?? EMPTY_BLOCKS;
  const process = message?.process ?? EMPTY_PROCESS;
  const used = sessionWindowPrompt(measured, messages);
  const catalogWindow = catalogContextLength(catalog?.models ?? [], {
    modelId: captainCompletedModel(frames ?? EMPTY_FRAMES),
    slot: profile?.main ?? null,
  });
  const windowTokens = effectiveContextWindow(
    catalogWindow,
    profile?.context_budget,
  );
  const fill =
    used != null && windowTokens != null
      ? windowFill(used, windowTokens)
      : null;
  const label = windowFillLabel(fill, used);

  // biome-ignore lint/correctness/useExhaustiveDependencies: conversationId is the reset key — close the dialog when the chat changes.
  useEffect(() => {
    setOpen(false);
  }, [conversationId]);

  if (blocks.length === 0) return null;

  const percent = fill ? Math.max(0, Math.min(100, fill.percent)) : 0;
  const warn = Boolean(fill && fill.ratio >= WINDOW_FILL_WARN_RATIO);
  return (
    <>
      <SimpleTooltip label={label}>
        <button
          type="button"
          aria-label="收到的上下文"
          data-testid="composer-received-context"
          data-window-percent={fill ? String(fill.percent) : undefined}
          onClick={() => setOpen(true)}
          className="block h-1.5 w-full overflow-hidden rounded-full bg-muted/70"
        >
          <span
            className={cn(
              "block h-full rounded-full transition-[width] duration-300",
              warn ? "bg-warning" : "bg-primary/70",
            )}
            style={{ width: `${percent}%` }}
          />
        </button>
      </SimpleTooltip>
      <ReceivedContextDialog
        blocks={blocks}
        process={process}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
