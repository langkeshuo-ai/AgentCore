import { Button, IconButton } from "@/components/ui";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useChatPaneId } from "@/lib/chatPane";
import { deliveryKeys } from "@/lib/queryKeys";
import {
  type DeliveryReceipt,
  type DeliveryTarget,
  listDeliveryTargets,
  readDelivery,
  sendDelivery,
} from "@/services/conversationDeliveries";
import { useAuthStore } from "@/stores/auth";
import { useQuery } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const STATUS: Record<DeliveryReceipt["status"], string> = {
  accepted: "已接受，等待所属设备",
  queued: "已排队",
  processing: "处理中",
  completed: "已完成",
  failed: "处理失败",
  "needs-confirmation": "执行结果待确认，不会自动重投",
};

/**
 * 发送到其他主会话：客户只选目标对话，内容组装、准入与回执都在后端。
 * The Pane owns the source; page focus is never a delivery target.
 */
export function DeliveryMessageAction({ messageId }: { messageId: string }) {
  const sourceId = useChatPaneId();
  const accountId = useAuthStore((state) =>
    state.status === "authenticated" && state.sessionVerified
      ? state.user?.id
      : undefined,
  );
  if (!sourceId || !accountId) return null;
  return (
    <DeliveryAction
      key={JSON.stringify([accountId, sourceId, messageId])}
      accountId={accountId}
      sourceId={sourceId}
      messageId={messageId}
    />
  );
}

function DeliveryAction({
  accountId,
  sourceId,
  messageId,
}: {
  accountId: string;
  sourceId: string;
  messageId: string;
}) {
  const targets = useQuery({
    queryKey: deliveryKeys.targets(sourceId),
    queryFn: () => listDeliveryTargets(sourceId),
    staleTime: 30_000,
  });
  const [open, setOpen] = useState(false);
  const [receipt, setReceipt] = useState<DeliveryReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const receiptRequestId = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = useCallback(() => {
    const auth = useAuthStore.getState();
    return (
      mounted.current &&
      auth.status === "authenticated" &&
      auth.sessionVerified &&
      auth.user?.id === accountId
    );
  }, [accountId]);
  useEffect(() => {
    if (
      !receipt ||
      ["completed", "failed", "needs-confirmation"].includes(receipt.status)
    )
      return;
    const timer = window.setTimeout(() => {
      void readDelivery(sourceId, receipt.request_id)
        .then((next) => {
          if (current() && receiptRequestId.current === receipt.request_id)
            setReceipt(next);
        })
        .catch((cause) => {
          if (current() && receiptRequestId.current === receipt.request_id) {
            setReceipt(null);
            setError(
              cause instanceof Error ? cause.message : "查询回执失败，请重试",
            );
          }
        });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [current, receipt, sourceId]);
  const send = async (target: DeliveryTarget) => {
    if (!current() || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setReceipt(null);
    receiptRequestId.current = null;
    try {
      const result = await sendDelivery(accountId, sourceId, target.id, [
        messageId,
      ]);
      if (current()) {
        receiptRequestId.current = result.request_id;
        setReceipt(result);
      }
    } catch (cause) {
      if (current())
        setError(cause instanceof Error ? cause.message : "发送失败，请重试");
    } finally {
      if (current()) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };
  const rows = targets.data ?? [];
  if (!sourceId || !accountId || rows.length === 0) return null;
  return (
    <>
      <IconButton
        size="sm"
        aria-label="发送到其他对话"
        onClick={() => {
          setReceipt(null);
          receiptRequestId.current = null;
          setError(null);
          setOpen(true);
          void targets.refetch();
        }}
      >
        <Send size={14} />
      </IconButton>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!inFlight.current) setOpen(value);
        }}
      >
        <DialogContent size="md" showClose={!busy}>
          <DialogHeader>
            <DialogTitle>发送到其他对话</DialogTitle>
            <DialogDescription>
              选择同一工作区的其他主会话。跨工作区请手动复制。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-2">
            {rows.map((target) => (
              <Button
                key={target.id}
                variant="outline"
                className="w-full justify-start"
                disabled={busy}
                onClick={() => void send(target)}
              >
                {target.title || "未命名对话"}
              </Button>
            ))}
            {receipt && !error && (
              <output>
                已发送到「{receipt.target_title}」 · {STATUS[receipt.status]}
              </output>
            )}
            {receipt?.detail && (
              <p className="text-sm text-muted-foreground">{receipt.detail}</p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
