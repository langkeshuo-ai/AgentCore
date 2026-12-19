import { Badge, Button, EmptyHint, Select, Textarea } from "@/components/ui";
import {
  foldLocalCliEvents,
  localCliQueueStatusLabel,
  localCliStatusLabel,
  localCliWorkspaceName,
} from "@/lib/localCliView";
import { cn } from "@/lib/utils";
import {
  LOCAL_CLI_AGENT_LABELS,
  LOCAL_CLI_INTERACT_FALLBACK,
  LOCAL_CLI_STEER_FALLBACK,
  type LocalCliApi,
  type LocalCliCapabilityReport,
  type LocalCliEventRecord,
  type LocalCliQueueEntry,
  type LocalCliSessionDetail,
  type LocalCliSessionView,
} from "@shared/local-cli-contract";
import { Crosshair, Send, Square, Wrench, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useState } from "react";

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "本地 CLI 操作失败";
}

function mergeEvents(
  existing: readonly LocalCliEventRecord[],
  incoming: readonly LocalCliEventRecord[],
  sessionId: string,
): LocalCliEventRecord[] {
  const map = new Map<number, LocalCliEventRecord>();
  for (const event of incoming) map.set(event.seq, event);
  for (const event of existing) {
    if (event.session_id === sessionId) map.set(event.seq, event);
  }
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}

function queueTone(
  status: LocalCliQueueEntry["status"],
): "muted" | "primary" | "success" | "destructive" {
  switch (status) {
    case "queued":
      return "muted";
    case "sending":
      return "primary";
    case "completed":
      return "success";
    case "failed":
      return "destructive";
    case "cancelled":
      return "muted";
  }
}

export interface LocalCliPaneProps {
  api: LocalCliApi;
  paneId: string;
  sessionId: string | null;
  focused: boolean;
  sessions: readonly LocalCliSessionView[];
  capabilityReport: LocalCliCapabilityReport | null;
  onFocus: () => void;
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
  onSessionsChanged: () => void;
}

export function LocalCliPane({
  api,
  paneId,
  sessionId,
  focused,
  sessions,
  capabilityReport,
  onFocus,
  onClose,
  onSelectSession,
  onSessionsChanged,
}: LocalCliPaneProps) {
  const [detail, setDetail] = useState<LocalCliSessionDetail | null>(null);
  const [events, setEvents] = useState<LocalCliEventRecord[]>([]);
  const [running, setRunning] = useState(false);
  const [queue, setQueue] = useState<LocalCliQueueEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionId) {
      setDetail(null);
      setEvents([]);
      setRunning(false);
      setQueue([]);
      setDraft("");
      setError(null);
      return;
    }
    let cancelled = false;
    setError(null);
    setDetail(null);
    setEvents([]);
    setRunning(false);
    setQueue([]);
    setDraft("");
    void api
      .getSession(sessionId)
      .then((loaded) => {
        if (cancelled) return;
        setDetail(loaded);
        setEvents((prev) => mergeEvents(prev, loaded.events, sessionId));
        setRunning(loaded.running);
        setQueue(loaded.queue ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [api, sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    const offEvent = api.onEvent((record) => {
      if (record.session_id !== sessionId) return;
      setEvents((prev) =>
        prev.some((event) => event.seq === record.seq)
          ? prev
          : [...prev, record],
      );
      if (record.type === "message_start") setRunning(true);
      if (record.type === "message_end") setRunning(false);
      if (record.type === "message_start" || record.type === "message_end") {
        onSessionsChanged();
      }
    });
    const offQueue =
      typeof api.onQueue === "function"
        ? api.onQueue((snapshot) => {
            if (snapshot.sessionId !== sessionId) return;
            setQueue(snapshot.entries);
            onSessionsChanged();
          })
        : null;
    return () => {
      offEvent();
      offQueue?.();
    };
  }, [api, sessionId, onSessionsChanged]);

  const turns = useMemo(() => foldLocalCliEvents(events), [events]);
  const sessionView = sessionId
    ? sessions.find((row) => row.session.id === sessionId)
    : undefined;
  const currentSession = sessionView?.session ?? detail?.session ?? null;
  const agentCapabilities = currentSession
    ? (capabilityReport?.agents[currentSession.agent] ??
      detail?.capabilities ??
      null)
    : null;
  const interactFallback =
    agentCapabilities && !agentCapabilities.interact
      ? (capabilityReport?.interaction.fallback ?? LOCAL_CLI_INTERACT_FALLBACK)
      : null;
  const steerFallback =
    agentCapabilities && !agentCapabilities.steer
      ? (capabilityReport?.steering?.fallback ?? LOCAL_CLI_STEER_FALLBACK)
      : null;

  async function handleSend() {
    if (!sessionId || !draft.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await api.sendTurn(sessionId, draft);
      setDraft("");
      if (!result?.queued) setRunning(true);
      onSessionsChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  async function handleStop() {
    if (!sessionId || stopping) return;
    setStopping(true);
    setError(null);
    try {
      const stopped = await api.stopTurn(sessionId);
      if (!stopped) setRunning(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setStopping(false);
    }
  }

  async function handleCancelQueued(
    entry: LocalCliQueueEntry,
    recall: boolean,
  ) {
    if (!sessionId) return;
    if (typeof api.cancelQueued !== "function") {
      setError("当前客户端不支持取消排队");
      return;
    }
    setError(null);
    try {
      const cancelled = await api.cancelQueued(sessionId, entry.id);
      if (!cancelled) {
        setError("该消息已开始发送，无法取消排队");
        return;
      }
      setQueue((prev) =>
        prev.map((item) => (item.id === cancelled.id ? cancelled : item)),
      );
      if (recall) setDraft(cancelled.prompt);
      onSessionsChanged();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function onDraftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void handleSend();
    }
  }

  return (
    <section
      data-testid="local-cli-pane"
      data-pane-id={paneId}
      data-session-id={sessionId ?? ""}
      data-focused={focused ? "true" : "false"}
      onMouseDown={() => {
        if (!focused) onFocus();
      }}
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden border-border bg-background",
        focused && "ring-1 ring-inset ring-primary/50",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
        {currentSession ? (
          <>
            <span
              className="min-w-0 max-w-[40%] truncate text-sm font-medium"
              data-testid="local-cli-pane-title"
            >
              {currentSession.title || "新会话"}
            </span>
            <Badge tone="muted">
              {LOCAL_CLI_AGENT_LABELS[currentSession.agent]}
            </Badge>
            <span
              className="truncate text-xs text-muted-foreground"
              title={currentSession.cwd}
            >
              {localCliWorkspaceName(currentSession.cwd)}
            </span>
            <span
              className="truncate text-xs text-muted-foreground"
              title={currentSession.cwd}
            >
              {currentSession.nativeSessionId
                ? `原生会话 ${currentSession.nativeSessionId.slice(0, 8)}…`
                : "尚未绑定原生会话"}
            </span>
            {currentSession.model ? (
              <Badge tone="muted">模型 {currentSession.model}</Badge>
            ) : null}
            {running ? <Badge tone="primary">运行中</Badge> : null}
            {focused ? <Badge tone="primary">聚焦</Badge> : null}
          </>
        ) : (
          <span className="text-sm font-medium text-muted-foreground">
            空窗格
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {sessionId ? (
            <Select
              aria-label="切换会话"
              value={sessionId}
              onChange={(event) => {
                if (event.target.value) onSelectSession(event.target.value);
              }}
              className="h-7 w-auto max-w-[11rem]"
            >
              {currentSession &&
              !sessions.some((row) => row.session.id === sessionId) ? (
                <option value={sessionId}>
                  {currentSession.title || "新会话"}
                </option>
              ) : null}
              {sessions.map(({ session }) => (
                <option key={session.id} value={session.id}>
                  {session.title || "新会话"} ·{" "}
                  {LOCAL_CLI_AGENT_LABELS[session.agent]}
                </option>
              ))}
            </Select>
          ) : null}
          {!focused ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<Crosshair size={12} />}
              onClick={onFocus}
            >
              聚焦
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            aria-label="关闭窗格"
            title="关闭窗格"
            icon={<X size={12} />}
            onClick={onClose}
          />
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      {currentSession ? (
        <>
          {interactFallback ? (
            <div
              role="note"
              data-testid="local-cli-interact-fallback"
              className="border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
            >
              {interactFallback}
            </div>
          ) : null}
          {steerFallback ? (
            <div
              role="note"
              data-testid="local-cli-steer-fallback"
              className="border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
            >
              {steerFallback}
            </div>
          ) : null}

          <div
            className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
            data-testid="local-cli-messages"
          >
            {turns.length === 0 ? (
              <EmptyHint
                inline
                title="发送第一条指令开始本地 CLI 会话"
                hint="事件会实时流式显示，并保存到本机 JSONL。"
              />
            ) : (
              turns.map((turn) => (
                <article
                  key={turn.turnId}
                  className="space-y-2"
                  data-testid="local-cli-turn"
                >
                  <div className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap rounded-xl bg-primary px-3 py-2 text-sm text-primary-foreground">
                      {turn.prompt}
                    </div>
                  </div>
                  <div className="max-w-[95%] space-y-1.5 rounded-xl border border-border bg-card px-3 py-2">
                    {turn.tools.map((tool) => (
                      <div
                        key={tool.toolCallId}
                        className="flex items-center gap-1.5 text-xs text-muted-foreground"
                        data-testid="local-cli-tool"
                      >
                        <Wrench size={12} />
                        <span>{tool.toolName}</span>
                        <Badge
                          tone={
                            tool.status === "success"
                              ? "success"
                              : tool.status === "error"
                                ? "destructive"
                                : "muted"
                          }
                        >
                          {tool.status === "running"
                            ? "运行中"
                            : tool.status === "success"
                              ? "完成"
                              : "失败"}
                        </Badge>
                      </div>
                    ))}
                    {turn.content ? (
                      <div
                        className="whitespace-pre-wrap text-sm text-foreground"
                        data-testid="local-cli-turn-content"
                      >
                        {turn.content}
                      </div>
                    ) : null}
                    {turn.status === "running" && !turn.content ? (
                      <span className="text-xs text-muted-foreground">
                        生成中…
                      </span>
                    ) : null}
                    {turn.error ? (
                      <p className="text-xs text-destructive">{turn.error}</p>
                    ) : null}
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span data-testid="local-cli-turn-status">
                        {localCliStatusLabel(turn.status)}
                      </span>
                      {turn.usage ? (
                        <span>
                          输入 {turn.usage.input_tokens} · 输出{" "}
                          {turn.usage.output_tokens}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </article>
              ))
            )}
          </div>

          {queue.length > 0 ? (
            <div
              data-testid="local-cli-queue"
              className="max-h-32 shrink-0 space-y-1 overflow-y-auto border-t border-border bg-muted/20 px-3 py-2"
            >
              <div className="text-xs font-medium text-muted-foreground">
                消息队列
              </div>
              {queue.map((entry) => (
                <div
                  key={entry.id}
                  data-testid="local-cli-queue-entry"
                  data-status={entry.status}
                  className="flex items-center gap-1.5 text-xs"
                >
                  <Badge tone={queueTone(entry.status)}>
                    {localCliQueueStatusLabel(entry.status)}
                  </Badge>
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={entry.prompt}
                  >
                    {entry.prompt}
                  </span>
                  {entry.status === "queued" ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleCancelQueued(entry, true)}
                      >
                        召回
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleCancelQueued(entry, false)}
                      >
                        取消排队
                      </Button>
                    </>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          <div className="shrink-0 border-t border-border p-2.5">
            <div className="flex items-end gap-2">
              <Textarea
                aria-label="消息"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onDraftKeyDown}
                rows={2}
                placeholder={
                  running
                    ? "运行中：Enter 将排队到下一条（steer 不支持）"
                    : "输入指令，Enter 发送，Shift+Enter 换行"
                }
                className="min-h-14 flex-1"
              />
              <div className="flex shrink-0 flex-col gap-1">
                <Button
                  icon={<Send size={14} />}
                  onClick={() => void handleSend()}
                  disabled={sending || !draft.trim()}
                >
                  发送
                </Button>
                {running ? (
                  <Button
                    variant="outline"
                    icon={<Square size={14} />}
                    onClick={() => void handleStop()}
                    disabled={stopping}
                  >
                    停止
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4">
          <EmptyHint
            inline
            title="空窗格"
            hint="从左侧列表选择会话，或新建会话后放入此窗格。"
          />
          {sessions.length > 0 ? (
            <Select
              aria-label="选择会话"
              value=""
              onChange={(event) => {
                if (event.target.value) onSelectSession(event.target.value);
              }}
              className="max-w-xs"
            >
              <option value="">选择已有会话…</option>
              {sessions.map(({ session }) => (
                <option key={session.id} value={session.id}>
                  {session.title || "新会话"} ·{" "}
                  {LOCAL_CLI_AGENT_LABELS[session.agent]}
                </option>
              ))}
            </Select>
          ) : null}
        </div>
      )}
    </section>
  );
}
