import { SimpleTooltip } from "@/components/ui/tooltip";
import {
  patchConversationCache,
  useConversations,
} from "@/hooks/useConversations";
import { useChatPaneId } from "@/lib/chatPane";
import {
  getComposerDraftDelegateMode,
  rememberDelegateSelection,
  setComposerDraftDelegateMode,
  subscribeComposerDraftDelegateMode,
} from "@/lib/composerDelegateMode";
import { notifyError } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { setConversationDelegateMode } from "@/services/conversations";
import { getAuthGeneration } from "@/stores/auth";
import { Workflow } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useComposerPlusHost } from "./ComposerPlusMenu";

/**
 * Composer「优先委派」统一放在「更多」里；外部只显示有效开启状态。
 * 开 = 工具执行优先交给子 Agent；关 = 默认判断。写在这场；新对话跟上次选用。正在生成的这一轮不换。
 * 极简或能力方案禁用委派时灰掉；已保存偏好不被清除。
 * 世界行幽灵芯片；关着写「· 关」，开着字变实色、词后一颗绿点，不铺底。
 */
export function ComposerDelegateMode({
  disabled,
  chatOnly = false,
  delegateAvailable = true,
  statusOnly = false,
}: {
  disabled?: boolean;
  /** 极简：这场只聊天，不能优先派。 */
  chatOnly?: boolean;
  /** The selected capability recipe may withhold the delegate tool. */
  delegateAvailable?: boolean;
  /** Compact read-only indicator outside More. */
  statusOnly?: boolean;
}) {
  const conversationId = useChatPaneId();
  const plusHost = useComposerPlusHost();
  const blocked = Boolean(disabled || chatOnly || !delegateAvailable);
  const conversations = useConversations();
  const draft = useSyncExternalStore(
    subscribeComposerDraftDelegateMode,
    getComposerDraftDelegateMode,
    getComposerDraftDelegateMode,
  );
  const [pending, setPending] = useState(false);
  const fromCache = conversationId
    ? Boolean(
        conversations.find((row) => row.id === conversationId)?.delegateMode,
      )
    : draft;
  const on = fromCache;

  const apply = async () => {
    if (pending || blocked) return;
    const next = !on;
    if (!conversationId) {
      setComposerDraftDelegateMode(next);
      return;
    }
    setPending(true);
    const generation = getAuthGeneration();
    patchConversationCache(conversationId, { delegateMode: next });
    try {
      await setConversationDelegateMode(conversationId, next);
      if (generation === getAuthGeneration()) rememberDelegateSelection(next);
    } catch (err) {
      if (generation === getAuthGeneration()) {
        patchConversationCache(conversationId, { delegateMode: on });
        notifyError(err, "切换优先委派失败");
      }
    } finally {
      setPending(false);
    }
  };

  const pressed = on && !chatOnly && delegateAvailable;
  if (statusOnly) {
    return pressed ? (
      <output
        aria-label="优先委派已开启"
        title="优先委派已开启；在更多中调整"
        className="inline-flex size-8 shrink-0 items-center justify-center text-success"
      >
        <Workflow size={14} aria-hidden />
      </output>
    ) : null;
  }
  if (plusHost && plusHost.panel !== "list") return null;
  const tip = chatOnly
    ? "这场只聊天，不能优先委派。"
    : !delegateAvailable
      ? "这份能力方案未允许委派；已保存的优先委派偏好会保留，换回可用方案后生效。"
      : "开启后，需要工具执行的工作优先交给子 Agent，不能拆分时也可委派一名；直接答复仍由主 Agent 处理。关闭后默认判断，不禁止委派。";

  return (
    <>
      <SimpleTooltip label={tip}>
        <button
          type="button"
          role="switch"
          disabled={blocked || pending}
          aria-checked={pressed}
          aria-label="优先委派"
          title={tip}
          onClick={() => void apply()}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-sm hover:bg-accent/60",
            plusHost ? "w-full max-w-none justify-start" : "",
            pressed
              ? "text-foreground"
              : "text-muted-foreground hover:text-foreground",
            blocked || pending ? "cursor-not-allowed opacity-60" : "",
          )}
        >
          <Workflow size={14} className="shrink-0" />
          优先委派
          {pressed ? (
            <span
              className="inline-block size-1.5 shrink-0 rounded-full bg-success"
              aria-hidden
            />
          ) : chatOnly || !delegateAvailable ? null : (
            <span aria-hidden>· 关</span>
          )}
        </button>
      </SimpleTooltip>
      {plusHost && (chatOnly || !delegateAvailable) ? (
        <p className="max-w-64 px-2 text-xs text-muted-foreground">{tip}</p>
      ) : null}
    </>
  );
}
