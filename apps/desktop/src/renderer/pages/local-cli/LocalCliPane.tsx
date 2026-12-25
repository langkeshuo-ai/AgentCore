import { Badge, Button, EmptyHint, Select, Textarea } from "@/components/ui";
import { errorMessage } from "@/lib/errMsg";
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
  type LocalCliRewindScope,
  type LocalCliSendMode,
  type LocalCliSessionDetail,
  type LocalCliSessionView,
} from "@shared/local-cli-contract";
import { Crosshair, Send, Square, Wrench, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useState } from "react";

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
  const [queuePaused, setQueuePaused] = useState(false);
  const [queuePauseReason, setQueuePauseReason] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [rewindTurnId, setRewindTurnId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteWorktreeToo, setDeleteWorktreeToo] = useState(false);

  useEffect(() => {
    if (!sessionId) {
      setDetail(null);
      setEvents([]);
      setRunning(false);
      setQueue([]);
      setQueuePaused(false);
      setQueuePauseReason(null);
      setDraft("");
      setError(null);
      return;
    }
    let cancelled = false;
    setError(null);
    setNotice(null);
    setBusyAction(null);
    setRewindTurnId(null);
    setConfirmDelete(false);
    setDeleteWorktreeToo(false);
    setDetail(null);
    setEvents([]);
    setRunning(false);
    setQueue([]);
    setQueuePaused(false);
    setQueuePauseReason(null);
    setDraft("");
    void api
      .getSession(sessionId)
      .then((loaded) => {
        if (cancelled) return;
        setDetail(loaded);
        setEvents((prev) => mergeEvents(prev, loaded.events, sessionId));
        setRunning(loaded.running);
        setQueue(loaded.queue ?? []);
        setQueuePaused(Boolean(loaded.queuePaused));
        setQueuePauseReason(loaded.queuePauseReason ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(errorMessage(err, "本地 CLI 操作失败"));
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
            setQueuePaused(Boolean(snapshot.paused));
            setQueuePauseReason(snapshot.pauseReason ?? null);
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

  async function handleSend(mode: LocalCliSendMode = "send") {
    if (!sessionId || !draft.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      const result =
        mode === "send"
          ? await api.sendTurn(sessionId, draft)
          : await api.sendTurn(sessionId, draft, mode);
      setDraft("");
      if (!result?.queued) setRunning(true);
      onSessionsChanged();
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
    } finally {
      setSending(false);
    }
  }

  async function handlePauseQueue() {
    if (!sessionId) return;
    if (typeof api.pauseQueue !== "function") {
      setError("当前客户端不支持暂停队列");
      return;
    }
    setError(null);
    try {
      const snapshot = await api.pauseQueue(sessionId);
      setQueue(snapshot.entries);
      setQueuePaused(Boolean(snapshot.paused));
      setQueuePauseReason(snapshot.pauseReason ?? null);
      onSessionsChanged();
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
    }
  }

  async function handleResumeQueue() {
    if (!sessionId) return;
    if (typeof api.resumeQueue !== "function") {
      setError("当前客户端不支持恢复队列");
      return;
    }
    setError(null);
    try {
      const snapshot = await api.resumeQueue(sessionId);
      setQueue(snapshot.entries);
      setQueuePaused(Boolean(snapshot.paused));
      setQueuePauseReason(snapshot.pauseReason ?? null);
      onSessionsChanged();
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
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
      setError(errorMessage(err, "本地 CLI 操作失败"));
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
      setError(errorMessage(err, "本地 CLI 操作失败"));
    }
  }

  async function refreshDetail(): Promise<void> {
    if (!sessionId) return;
    const loaded = await api.getSession(sessionId);
    setDetail(loaded);
    setEvents(loaded.events);
    setRunning(loaded.running);
    setQueue(loaded.queue ?? []);
    setQueuePaused(Boolean(loaded.queuePaused));
    setQueuePauseReason(loaded.queuePauseReason ?? null);
  }

  async function handleFork(turnId: string) {
    if (!sessionId) return;
    setBusyAction(`fork:${turnId}`);
    setError(null);
    setNotice(null);
    try {
      const result = await api.forkSession(sessionId, turnId);
      onSessionsChanged();
      onSelectSession(result.session.session.id);
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRerun(turnId: string) {
    if (!sessionId) return;
    setBusyAction(`rerun:${turnId}`);
    setError(null);
    setNotice(null);
    try {
      const result = await api.rerunTurn(sessionId, turnId);
      onSessionsChanged();
      onSelectSession(result.session.session.id);
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRewind(turnId: string, scope: LocalCliRewindScope) {
    if (!sessionId) return;
    setBusyAction(`rewind:${turnId}:${scope}`);
    setError(null);
    setNotice(null);
    try {
      const result = await api.rewindSession(sessionId, turnId, scope);
      setRewindTurnId(null);
      setNotice(result.note);
      await refreshDetail();
      onSessionsChanged();
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteWorktree() {
    if (!sessionId) return;
    setBusyAction("delete-worktree");
    setError(null);
    setNotice(null);
    try {
      const result = await api.deleteWorktree(sessionId);
      setNotice(result.note);
      await refreshDetail();
      onSessionsChanged();
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteSession() {
    if (!sessionId) return;
    setBusyAction("delete-session");
    setError(null);
    try {
      await api.deleteSession(sessionId, {
        ...(deleteWorktreeToo ? { deleteWorktree: true } : {}),
      });
      onSessionsChanged();
      onClose();
    } catch (err) {
      setError(errorMessage(err, "本地 CLI 操作失败"));
    } finally {
      setBusyAction(null);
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
            {currentSession.worktree ? (
              <span
                className="flex items-center gap-1"
                data-testid="local-cli-worktree"
                title={`${currentSession.worktree.branch} @ ${currentSession.worktree.path}`}
              >
                <Badge tone="muted">
                  worktree {currentSession.worktree.branch}
                </Badge>
                <span
                  className="max-w-[14rem] truncate text-xs text-muted-foreground"
                  data-testid="local-cli-worktree-path"
                >
                  {currentSession.worktree.path}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={running || busyAction === "delete-worktree"}
                  title={
                    running
                      ? "会话运行中，请先停止再删除 worktree"
                      : "删除该受管 worktree（有未提交改动时会拒绝）"
                  }
                  onClick={() => void handleDeleteWorktree()}
                >
                  删除 worktree
                </Button>
              </span>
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
          {sessionId ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={running || busyAction === "delete-session"}
              title={
                running
                  ? "会话运行中，请先停止再删除会话"
                  : "删除会话（可选同时删除受管 worktree）"
              }
              onClick={() => setConfirmDelete((value) => !value)}
            >
              删除会话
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

      {confirmDelete && sessionId ? (
        <div
          data-testid="local-cli-delete-confirm"
          className="flex flex-wrap items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs"
        >
          <span>确认删除该会话？</span>
          {currentSession?.worktree ? (
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                aria-label="同时删除 worktree"
                checked={deleteWorktreeToo}
                onChange={(event) => setDeleteWorktreeToo(event.target.checked)}
              />
              <span>同时删除 worktree</span>
            </label>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            disabled={busyAction === "delete-session"}
            onClick={() => void handleDeleteSession()}
          >
            确认删除
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirmDelete(false)}
          >
            取消删除
          </Button>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      {notice ? (
        <output
          data-testid="local-cli-notice"
          className="block border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
        >
          {notice}
        </output>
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
                  <div
                    className="flex flex-wrap items-center gap-1"
                    data-testid="local-cli-turn-actions"
                  >
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid="local-cli-fork-turn"
                      disabled={
                        running ||
                        busyAction !== null ||
                        turn.finishReason === null
                      }
                      title={
                        running
                          ? "会话运行中，请先停止后再分叉"
                          : turn.finishReason === null
                            ? "只能从已完成的回复处分叉"
                            : "从该回复分叉出新会话（继承到此为止的历史）"
                      }
                      onClick={() => void handleFork(turn.turnId)}
                    >
                      分叉
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid="local-cli-rerun-turn"
                      disabled={
                        running || busyAction !== null || !turn.prompt.trim()
                      }
                      title={
                        running
                          ? "会话运行中，请先停止后再重跑"
                          : !turn.prompt.trim()
                            ? "该轮次没有可重跑的提示词"
                            : "按原 agent / model / effort 在新会话中重跑该轮"
                      }
                      onClick={() => void handleRerun(turn.turnId)}
                    >
                      重跑
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid="local-cli-rewind-turn"
                      disabled={
                        running ||
                        busyAction !== null ||
                        turn.finishReason === null
                      }
                      title={
                        running
                          ? "会话运行中，请先停止后再回退"
                          : turn.finishReason === null
                            ? "只能回退到已完成的回复"
                            : "回退到该回复：可选择只恢复对话 / 只恢复代码 / 两者"
                      }
                      onClick={() =>
                        setRewindTurnId((current) =>
                          current === turn.turnId ? null : turn.turnId,
                        )
                      }
                    >
                      回退
                    </Button>
                    {rewindTurnId === turn.turnId ? (
                      <span
                        className="flex flex-wrap items-center gap-1"
                        data-testid="local-cli-rewind-menu"
                      >
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid="local-cli-rewind-conversation"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void handleRewind(turn.turnId, "conversation")
                          }
                        >
                          仅对话
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid="local-cli-rewind-code"
                          disabled={
                            busyAction !== null ||
                            !currentSession?.worktree ||
                            !currentSession?.snapshots?.some(
                              (item) => item.turnId === turn.turnId,
                            )
                          }
                          title={
                            !currentSession?.worktree
                              ? "当前会话没有受管 worktree，无法只恢复代码"
                              : !currentSession?.snapshots?.some(
                                    (item) => item.turnId === turn.turnId,
                                  )
                                ? "该轮次没有代码快照，无法只恢复代码"
                                : "恢复受管 worktree 到该轮次后的代码快照（先备份当前改动）"
                          }
                          onClick={() => void handleRewind(turn.turnId, "code")}
                        >
                          仅代码
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid="local-cli-rewind-both"
                          disabled={
                            busyAction !== null ||
                            !currentSession?.worktree ||
                            !currentSession?.snapshots?.some(
                              (item) => item.turnId === turn.turnId,
                            )
                          }
                          title={
                            !currentSession?.worktree
                              ? "当前会话没有受管 worktree，无法恢复代码"
                              : !currentSession?.snapshots?.some(
                                    (item) => item.turnId === turn.turnId,
                                  )
                                ? "该轮次没有代码快照，无法恢复代码"
                                : "同时截断对话记录并恢复该轮次代码快照"
                          }
                          onClick={() => void handleRewind(turn.turnId, "both")}
                        >
                          两者
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setRewindTurnId(null)}
                        >
                          取消
                        </Button>
                      </span>
                    ) : null}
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
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <span>消息队列</span>
                  {queuePaused ? <Badge tone="muted">已暂停</Badge> : null}
                </div>
                {queuePaused ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleResumeQueue()}
                  >
                    恢复队列
                  </Button>
                ) : queue.some((entry) => entry.status === "queued") ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handlePauseQueue()}
                  >
                    暂停队列
                  </Button>
                ) : null}
              </div>
              {queuePaused && queuePauseReason ? (
                <div className="text-xs text-muted-foreground">
                  {queuePauseReason}
                </div>
              ) : null}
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
                  {entry.mode === "jump" ? (
                    <Badge tone="primary">插队</Badge>
                  ) : entry.mode === "steer" ? (
                    <Badge tone="muted">引导</Badge>
                  ) : null}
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
                    icon={<Crosshair size={14} />}
                    onClick={() => void handleSend("jump")}
                    disabled={sending || !draft.trim()}
                    title="打断当前轮，立即执行这条指令"
                  >
                    插队
                  </Button>
                ) : null}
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
