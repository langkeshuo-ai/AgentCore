import {
  Badge,
  Button,
  EmptyHint,
  Input,
  Select,
  Textarea,
} from "@/components/ui";
import {
  foldLocalCliEvents,
  localCliStatusLabel,
  localCliWorkspaceName,
} from "@/lib/localCliView";
import { cn } from "@/lib/utils";
import type { FsRoot } from "@shared/ipc-contract";
import {
  LOCAL_CLI_AGENTS,
  LOCAL_CLI_AGENT_LABELS,
  LOCAL_CLI_INTERACT_FALLBACK,
  type LocalCliAgent,
  type LocalCliCapabilityReport,
  type LocalCliEventRecord,
  type LocalCliSessionDetail,
  type LocalCliSessionView,
} from "@shared/local-cli-contract";
import { Plus, Send, Square, Terminal, Wrench } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate, useParams } from "react-router-dom";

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

export function LocalCliPage() {
  const { sessionId } = useParams<{ sessionId?: string }>();
  const navigate = useNavigate();
  const api = typeof window !== "undefined" ? window.localCliApi : undefined;
  const fsApi = typeof window !== "undefined" ? window.fsApi : undefined;

  const [sessions, setSessions] = useState<LocalCliSessionView[]>([]);
  const [capabilityReport, setCapabilityReport] =
    useState<LocalCliCapabilityReport | null>(null);
  const [detail, setDetail] = useState<LocalCliSessionDetail | null>(null);
  const [events, setEvents] = useState<LocalCliEventRecord[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [roots, setRoots] = useState<FsRoot[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [agent, setAgent] = useState<LocalCliAgent>("claude");
  const [cwd, setCwd] = useState("");
  const [model, setModel] = useState("");
  const [creating, setCreating] = useState(false);

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);

  const currentSessionIdRef = useRef<string | undefined>(sessionId);
  currentSessionIdRef.current = sessionId;

  const refreshSessions = useCallback(async () => {
    if (!api) return;
    try {
      const list = await api.listSessions();
      setSessions(list);
      setDetail((prev) => {
        if (!prev) return prev;
        const match = list.find((row) => row.session.id === prev.session.id);
        return match
          ? { ...prev, session: match.session, running: match.running }
          : prev;
      });
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api]);

  const loadRoots = useCallback(async () => {
    if (!fsApi?.listRoots) return;
    try {
      const list = await fsApi.listRoots();
      setRoots(list.filter((root) => Boolean(root.absPath) && !root.missing));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [fsApi]);

  useEffect(() => {
    if (!api) {
      setError("本地 CLI 会话仅在桌面端可用。");
      return;
    }
    void refreshSessions();
    void loadRoots();
    void api
      .capabilities()
      .then(setCapabilityReport)
      .catch((err) => setError(errorMessage(err)));
    const off = api.onEvent((record) => {
      if (record.session_id === currentSessionIdRef.current) {
        setEvents((prev) =>
          prev.some((event) => event.seq === record.seq)
            ? prev
            : [...prev, record],
        );
        if (record.type === "message_start") setRunning(true);
        if (record.type === "message_end") setRunning(false);
      }
      if (record.type === "message_end" || record.type === "message_start") {
        void refreshSessions();
      }
    });
    return off;
  }, [api, loadRoots, refreshSessions]);

  useEffect(() => {
    if (!cwd && roots.length > 0) setCwd(roots[0].absPath ?? "");
  }, [cwd, roots]);

  useEffect(() => {
    if (!api) return;
    if (!sessionId) {
      setDetail(null);
      setEvents([]);
      setRunning(false);
      return;
    }
    let cancelled = false;
    setError(null);
    void api
      .getSession(sessionId)
      .then((loaded) => {
        if (cancelled) return;
        setDetail(loaded);
        setEvents((prev) => mergeEvents(prev, loaded.events, sessionId));
        setRunning(loaded.running);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetail(null);
        setEvents([]);
        setRunning(false);
        setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [api, sessionId]);

  const turns = useMemo(() => foldLocalCliEvents(events), [events]);
  const currentSession = detail?.session ?? null;
  const agentCapabilities = currentSession
    ? (capabilityReport?.agents[currentSession.agent] ??
      detail?.capabilities ??
      null)
    : null;
  const interactFallback =
    agentCapabilities && !agentCapabilities.interact
      ? (capabilityReport?.interaction.fallback ?? LOCAL_CLI_INTERACT_FALLBACK)
      : null;

  async function handlePickFolder() {
    if (!fsApi?.addRoot) return;
    setError(null);
    try {
      const result = await fsApi.addRoot();
      if (!result.ok) {
        if (result.reason !== "cancelled") {
          setError(result.message ?? result.reason ?? "选择文件夹失败");
        }
        return;
      }
      await loadRoots();
      const list = fsApi.listRoots ? await fsApi.listRoots() : [];
      const picked = list.find((root) => root.id === result.root.id);
      if (picked?.absPath) setCwd(picked.absPath);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleCreate(event?: FormEvent) {
    event?.preventDefault();
    if (!api || creating) return;
    if (!cwd) {
      setError("请先选择工作区文件夹");
      return;
    }
    setCreating(true);
    setError(null);
    const trimmedModel = model.trim();
    try {
      const created = await api.createSession({
        agent,
        cwd,
        ...(trimmedModel ? { model: trimmedModel } : {}),
      });
      setShowCreate(false);
      setModel("");
      await refreshSessions();
      navigate(`/local-cli/${created.session.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  }

  async function handleSend() {
    if (!api || !sessionId || !draft.trim() || running || sending) return;
    setSending(true);
    setError(null);
    try {
      await api.sendTurn(sessionId, draft);
      setDraft("");
      setRunning(true);
      void refreshSessions();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  async function handleStop() {
    if (!api || !sessionId || stopping) return;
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

  if (!api) {
    return (
      <div className="flex h-full w-full flex-col">
        <EmptyHint
          title="本地 CLI 会话仅在桌面端可用"
          hint="浏览器 / 手机端没有本机 Claude Code 或 Codex 进程。"
          icon={<Terminal size={20} className="text-muted-foreground" />}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">本地 CLI 会话</h1>
          <p className="text-xs text-muted-foreground">
            直接驱动本机 Claude Code / Codex；每轮事件落本机
            JSONL，可回看与续聊。
          </p>
        </div>
        <Button
          className="ml-auto shrink-0"
          icon={<Plus size={14} />}
          onClick={() => setShowCreate((value) => !value)}
        >
          新建会话
        </Button>
      </header>

      {error ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-72 shrink-0 flex-col overflow-y-auto border-r border-border">
          {showCreate ? (
            <form
              onSubmit={handleCreate}
              className="space-y-2 border-b border-border p-3"
            >
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">CLI 类型</span>
                <Select
                  aria-label="CLI 类型"
                  value={agent}
                  onChange={(event) =>
                    setAgent(event.target.value as LocalCliAgent)
                  }
                >
                  {LOCAL_CLI_AGENTS.map((value) => (
                    <option key={value} value={value}>
                      {LOCAL_CLI_AGENT_LABELS[value]}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">工作区</span>
                <Select
                  aria-label="工作区"
                  value={cwd}
                  onChange={(event) => setCwd(event.target.value)}
                >
                  {roots.length === 0 ? (
                    <option value="">（暂无已授权工作区）</option>
                  ) : null}
                  {roots.map((root) => (
                    <option key={root.id} value={root.absPath ?? ""}>
                      {root.name} — {root.absPath}
                    </option>
                  ))}
                </Select>
              </div>
              {fsApi?.addRoot ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handlePickFolder()}
                >
                  选择文件夹…
                </Button>
              ) : null}
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">
                  模型（可选）
                </span>
                <Input
                  aria-label="模型（可选）"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder="留空使用原生配置"
                />
              </div>
              <Button type="submit" disabled={creating || !cwd}>
                {creating ? "创建中…" : "创建会话"}
              </Button>
            </form>
          ) : null}

          <div className="space-y-1 p-2">
            {sessions.length === 0 ? (
              <p className="px-2 py-4 text-xs text-muted-foreground">
                还没有本地 CLI 会话，点击「新建会话」开始。
              </p>
            ) : (
              sessions.map(({ session, running: sessionRunning }) => {
                const active = session.id === sessionId;
                return (
                  <button
                    key={session.id}
                    type="button"
                    onClick={() => navigate(`/local-cli/${session.id}`)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "w-full rounded-lg border px-2.5 py-2 text-left transition-colors",
                      active
                        ? "border-primary/40 bg-accent"
                        : "border-transparent hover:bg-accent/60",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {session.title || "新会话"}
                      </span>
                      <Badge tone={sessionRunning ? "primary" : "muted"}>
                        {LOCAL_CLI_AGENT_LABELS[session.agent]}
                      </Badge>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="min-w-0 flex-1 truncate">
                        {localCliWorkspaceName(session.cwd)}
                      </span>
                      <span>{session.turnCount} 轮</span>
                      {session.lastStatus ? (
                        <span>
                          {session.lastStatus === "completed"
                            ? "已完成"
                            : session.lastStatus === "stopped"
                              ? "已停止"
                              : "失败"}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {currentSession && sessionId ? (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
                <span className="text-sm font-medium">
                  {currentSession.title || "新会话"}
                </span>
                <Badge tone="muted">
                  {LOCAL_CLI_AGENT_LABELS[currentSession.agent]}
                </Badge>
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={currentSession.cwd}
                >
                  {currentSession.cwd}
                </span>
                <span className="text-xs text-muted-foreground">
                  {currentSession.nativeSessionId
                    ? `原生会话 ${currentSession.nativeSessionId.slice(0, 8)}…`
                    : "尚未绑定原生会话"}
                </span>
                {currentSession.model ? (
                  <Badge tone="muted">模型 {currentSession.model}</Badge>
                ) : null}
                {running ? <Badge tone="primary">运行中</Badge> : null}
              </div>

              {interactFallback ? (
                <div
                  role="note"
                  data-testid="local-cli-interact-fallback"
                  className="border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground"
                >
                  {interactFallback}
                </div>
              ) : null}

              <div
                className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4"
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
                      <div className="max-w-[90%] space-y-1.5 rounded-xl border border-border bg-card px-3 py-2">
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
                          <p className="text-xs text-destructive">
                            {turn.error}
                          </p>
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

              <div className="border-t border-border p-3">
                <div className="flex items-end gap-2">
                  <Textarea
                    aria-label="消息"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={onDraftKeyDown}
                    rows={2}
                    placeholder={
                      running
                        ? "当前轮次运行中…"
                        : "输入指令，Enter 发送，Shift+Enter 换行"
                    }
                    className="min-h-16 flex-1"
                  />
                  {running ? (
                    <Button
                      variant="outline"
                      icon={<Square size={14} />}
                      onClick={() => void handleStop()}
                      disabled={stopping}
                    >
                      停止
                    </Button>
                  ) : (
                    <Button
                      icon={<Send size={14} />}
                      onClick={() => void handleSend()}
                      disabled={sending || !draft.trim()}
                    >
                      发送
                    </Button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <EmptyHint
              title="选择一个本地 CLI 会话，或新建会话"
              hint="Claude Code 与 Codex 在所选工作区运行，续聊由原生会话 UUID 绑定。"
              icon={<Terminal size={20} className="text-muted-foreground" />}
            />
          )}
        </section>
      </div>
    </div>
  );
}
