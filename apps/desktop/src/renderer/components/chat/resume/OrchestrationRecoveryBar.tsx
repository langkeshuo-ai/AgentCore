import { Button } from "@/components/ui";
import { continueTurn, runRegenerate } from "@/services/turns";
import { getRuntime } from "@/stores/conversation";
import {
  type OrchestrationRecoveryAction,
  orchestrationRecoveryKey,
  useOrchestrationRecoveryStore,
} from "@/stores/orchestrationRecovery";
import { AlertTriangle, Loader2, Play, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

function remainingFrom(retryAfterSec: number | null | undefined): number {
  if (retryAfterSec == null || retryAfterSec <= 0) return 0;
  return Math.ceil(retryAfterSec);
}

/**
 * Recovery bar for a failed / partial team-graph turn.
 *
 * - 重试本轮 → existing regenerate path (`runRegenerate` from the preceding
 *   user message; truncates the failed reply and re-runs the turn).
 * - 新开一轮继续 → existing `continueTurn` path (adds a "继续" user turn so
 *   the model picks up from the transcript; no per-run retry API exists).
 *
 * Busy/error state lives in {@link useOrchestrationRecoveryStore} keyed by
 * conversation + user message, so double clicks are rejected and the failure
 * hint survives the regenerate's new assistant bubble.
 */
export function OrchestrationRecoveryBar({
  conversationId,
  messageId,
  userMessageId,
  retryAfterSec,
  variant,
}: {
  conversationId: string;
  messageId: string;
  userMessageId: string | null;
  retryAfterSec?: number | null;
  variant: "partial" | "error";
}) {
  const key = orchestrationRecoveryKey(
    conversationId,
    userMessageId ?? messageId,
  );
  const busy = useOrchestrationRecoveryStore((s) => s.byKey[key]?.busy ?? null);
  const error = useOrchestrationRecoveryStore(
    (s) => s.byKey[key]?.error ?? null,
  );

  const [remaining, setRemaining] = useState(() =>
    remainingFrom(retryAfterSec),
  );
  useEffect(() => {
    const start = remainingFrom(retryAfterSec);
    if (start <= 0) {
      setRemaining(0);
      return;
    }
    const end = Date.now() + start * 1000;
    const tick = () =>
      setRemaining(Math.max(0, Math.ceil((end - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [retryAfterSec]);

  const waiting = remaining > 0;
  const waitCopy = waiting ? `约 ${remaining} 秒后可重试` : null;

  const runAction = async (action: OrchestrationRecoveryAction) => {
    if (busy || waiting) return;
    if (action === "retry" && !userMessageId) return;
    const store = useOrchestrationRecoveryStore.getState();
    if (!store.begin(key, action)) return;
    try {
      if (getRuntime(conversationId).isGenerating) {
        store.finish(key, "当前回合仍在生成中，请稍后再试");
        return;
      }
      if (action === "retry") {
        await runRegenerate(userMessageId as string);
      } else {
        await continueTurn(conversationId);
      }
      store.finish(key, getRuntime(conversationId).error ?? null);
    } catch (err) {
      store.finish(
        key,
        err instanceof Error && err.message
          ? err.message
          : "恢复失败，请稍后重试",
      );
    }
  };

  return (
    <div
      className="mt-1.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-1.5"
      data-testid="orchestration-recovery-bar"
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
        <AlertTriangle
          size={13}
          className={
            variant === "error" ? "shrink-0 text-destructive" : "shrink-0"
          }
        />
        <span>
          {variant === "error"
            ? "编排失败，可重试本轮或新开一轮继续。"
            : "部分完成，可重试本轮或新开一轮继续。"}
        </span>
      </span>
      {waitCopy ? (
        <span
          className="shrink-0 text-xs text-muted-foreground"
          data-testid="orchestration-recovery-wait"
        >
          {waitCopy}
        </span>
      ) : null}
      <Button
        variant="outline"
        size="sm"
        disabled={busy != null || waiting}
        onClick={() => void runAction("continue")}
        data-testid="orchestration-recovery-continue"
        icon={
          busy === "continue" ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <Play size={13} />
          )
        }
      >
        {busy === "continue" ? "继续中…" : "新开一轮继续"}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={!userMessageId || busy != null || waiting}
        title={!userMessageId ? "找不到对应的用户消息" : undefined}
        onClick={() => void runAction("retry")}
        data-testid="orchestration-recovery-retry"
        icon={
          busy === "retry" ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <RotateCcw size={13} />
          )
        }
      >
        {busy === "retry" ? "重试中…" : "重试本轮"}
      </Button>
      {error ? (
        <p
          role="alert"
          className="w-full text-xs text-destructive"
          data-testid="orchestration-recovery-error"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
