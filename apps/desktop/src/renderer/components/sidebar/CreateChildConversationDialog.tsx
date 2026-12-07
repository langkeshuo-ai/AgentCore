import { Button, Input } from "@/components/ui";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { upsertConversationFront } from "@/hooks/useConversations";
import { createEmptyConversation } from "@/services/conversations";
import type { Conversation } from "@/stores/conversation";
import { useId, useRef, useState } from "react";

/** One create intent owns one key and one accepted payload, including retries. */
export function CreateChildConversationDialog({
  parent,
  onClose,
  onCreated,
}: {
  parent: Conversation;
  onClose: () => void;
  onCreated: (conversation: Conversation) => void;
}) {
  const titleId = useId();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const request = useRef<Parameters<typeof createEmptyConversation>[0] | null>(
    null,
  );
  const submit = async () => {
    if (inFlight.current || !title.trim()) return;
    request.current ??= {
      title: title.trim(),
      parentConversationId: parent.id,
      clientRequestId: crypto.randomUUID(),
    };
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const child = await createEmptyConversation(request.current);
      upsertConversationFront(child);
      onCreated(child);
    } catch {
      // The server may have accepted it before the receipt was lost. Do not
      // change its key or title; the ordinary create endpoint returns that row.
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <DialogContent size="md" showClose={!busy}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>新建子会话</DialogTitle>
            <DialogDescription>
              归属「{parent.title}」，使用独立输入与历史，不复制主会话内容。
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <label htmlFor={titleId} className="flex flex-col gap-2 text-sm">
              会话名称
              <Input
                id={titleId}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                disabled={busy || request.current !== null}
              />
            </label>
            {failed && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                创建失败，请重试。会以同一请求确认结果，不重复新建。
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" disabled={busy || !title.trim()}>
              {busy ? "创建中…" : failed ? "重试创建" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
