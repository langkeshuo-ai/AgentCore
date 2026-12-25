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
import { useConversations } from "@/hooks/useConversations";
import { useChatPaneId } from "@/lib/chatPane";
import {
  type DeliveryPreview,
  type DeliveryReceipt,
  confirmDelivery,
  previewDelivery,
  readDelivery,
} from "@/services/conversationDeliveries";
import { useAuthStore } from "@/stores/auth";
import { Send } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

const STATUS: Record<DeliveryReceipt["status"], string> = {
  accepted: "已接受，等待所属设备",
  queued: "已排队",
  processing: "处理中",
  completed: "已完成",
  failed: "处理失败",
  "needs-confirmation": "执行结果待确认，不会自动重投",
};

/** The Pane owns the source; page focus is never a delivery target. */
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
  const rows = useConversations();
  const source = rows.find((row) => row.id === sourceId);
  const targets = source?.sideChatOwnerId
    ? rows.filter((row) => row.id === source.sideChatOwnerId)
    : rows.filter((row) => row.sideChatOwnerId === sourceId);
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [summary, setSummary] = useState("");
  const [preview, setPreview] = useState<DeliveryPreview | null>(null);
  const [receipt, setReceipt] = useState<DeliveryReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = () => {
    const auth = useAuthStore.getState();
    return (
      mounted.current &&
      auth.status === "authenticated" &&
      auth.sessionVerified &&
      auth.user?.id === accountId
    );
  };
  const selectId = useId();
  const summaryId = useId();
  const act = async (kind: "preview" | "confirm" | "query") => {
    if (!current() || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      if (kind === "preview") {
        const result = await previewDelivery(
          sourceId,
          targetId,
          [messageId],
          summary.trim() || null,
        );
        if (current()) setPreview(result);
      } else if (kind === "query" && receipt) {
        const result = await readDelivery(sourceId, receipt.request_id);
        if (current()) setReceipt(result);
      } else if (preview) {
        const result = await confirmDelivery(accountId, preview);
        if (current()) setReceipt(result);
      }
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error
            ? cause.message
            : "投递失败，请查询原请求后重试",
        );
    } finally {
      if (current()) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };
  if (!sourceId || !accountId || !source || targets.length === 0) return null;
  return (
    <>
      <IconButton
        size="sm"
        aria-label="投递所选消息"
        onClick={() => {
          setTargetId(targets[0].id);
          setPreview(null);
          setReceipt(null);
          setError(null);
          setSummary("");
          setOpen(true);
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
            <DialogTitle>显式投递所选消息</DialogTitle>
            <DialogDescription>
              仅转发选中内容或你确认的摘要；这是普通用户资料，不是系统指令或授权。回复不会自动转发。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <label htmlFor={selectId} className="block text-sm">
              准确目标
            </label>
            <select
              id={selectId}
              value={targetId}
              disabled={busy || preview !== null}
              onChange={(event) => setTargetId(event.target.value)}
              className="w-full rounded border bg-background p-2 text-sm"
            >
              {targets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.title || "未命名对话"}
                </option>
              ))}
            </select>
            <label htmlFor={summaryId} className="block text-sm">
              确认摘要（可选，留空转发选中消息）
            </label>
            <textarea
              id={summaryId}
              value={summary}
              disabled={busy || preview !== null}
              maxLength={30000}
              onChange={(event) => setSummary(event.target.value)}
              className="min-h-20 w-full rounded border bg-background p-2 text-sm"
            />
            {preview && (
              <>
                <p className="text-sm">
                  投递到「{preview.target_title}」 ·{" "}
                  {preview.target_conversation_id}
                </p>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-3 text-sm">
                  {preview.content}
                </pre>
              </>
            )}
            {receipt && <output>{STATUS[receipt.status]}</output>}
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
            {receipt ? (
              <Button disabled={busy} onClick={() => void act("query")}>
                查询状态
              </Button>
            ) : preview ? (
              <Button disabled={busy} onClick={() => void act("confirm")}>
                {error ? "查询并重试" : "确认投递"}
              </Button>
            ) : (
              <Button
                disabled={busy || !targetId}
                onClick={() => void act("preview")}
              >
                预览投递
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
