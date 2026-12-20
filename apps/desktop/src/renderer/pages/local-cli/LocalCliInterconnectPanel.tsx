import { Badge, Button, EmptyHint, Select, Textarea } from "@/components/ui";
import {
  automationErrorMessage,
  formatTimestamp,
  taskStatusLabel,
  taskStatusTone,
} from "@/lib/localCliAutomationView";
import { localCliWorkspaceName } from "@/lib/localCliView";
import {
  type LocalCliAutomationApi,
  type LocalCliTask,
  formatLocalCliSessionReference,
} from "@shared/local-cli-automation-contract";
import {
  LOCAL_CLI_AGENT_LABELS,
  type LocalCliSessionView,
} from "@shared/local-cli-contract";
import { Link2, Send } from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

function sortTasks(tasks: LocalCliTask[]): LocalCliTask[] {
  return tasks.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function upsertTask(tasks: LocalCliTask[], task: LocalCliTask): LocalCliTask[] {
  const exists = tasks.some((item) => item.id === task.id);
  const next = exists
    ? tasks.map((item) => (item.id === task.id ? task : item))
    : [task, ...tasks];
  return sortTasks(next);
}

export interface LocalCliInterconnectPanelProps {
  api: LocalCliAutomationApi | undefined;
  sessions: readonly LocalCliSessionView[];
  onOpenSession: (sessionId: string) => void;
  onSessionsChanged: () => void;
}

export function LocalCliInterconnectPanel({
  api,
  sessions,
  onOpenSession,
  onSessionsChanged,
}: LocalCliInterconnectPanelProps) {
  const [tasks, setTasks] = useState<LocalCliTask[]>([]);
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [deliverResult, setDeliverResult] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sessionTitle = useCallback(
    (id: string) => {
      const found = sessions.find((row) => row.session.id === id);
      return found?.session.title || "新会话";
    },
    [sessions],
  );

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    api
      .listTasks()
      .then((list) => {
        if (!cancelled) setTasks(sortTasks(list));
      })
      .catch((err) => {
        if (!cancelled) setError(automationErrorMessage(err));
      });
    const off =
      typeof api.onTask === "function"
        ? api.onTask((task) => setTasks((prev) => upsertTask(prev, task)))
        : null;
    return () => {
      cancelled = true;
      off?.();
    };
  }, [api]);

  useEffect(() => {
    const ids = sessions.map((row) => row.session.id);
    const nextFrom = fromId && ids.includes(fromId) ? fromId : (ids[0] ?? "");
    if (nextFrom !== fromId) setFromId(nextFrom);
    const nextTo =
      toId && ids.includes(toId) && toId !== nextFrom
        ? toId
        : (ids.find((id) => id !== nextFrom) ?? "");
    if (nextTo !== toId) setToId(nextTo);
  }, [fromId, sessions, toId]);

  const referenceHint = useMemo(
    () =>
      sessions.length === 0
        ? "还没有本地会话；先在「会话窗格」新建会话再派发任务。"
        : "",
    [sessions.length],
  );

  async function handleDispatch(event?: FormEvent) {
    event?.preventDefault();
    if (!api || submitting) return;
    if (!fromId || !toId) {
      setError("请选择来源会话和目标会话");
      return;
    }
    if (fromId === toId) {
      setError("来源会话和目标会话不能相同");
      return;
    }
    if (!prompt.trim()) {
      setError("任务内容不能为空");
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const task = await api.dispatchTask({
        fromSessionId: fromId,
        toSessionId: toId,
        prompt,
        deliverResult,
      });
      setTasks((prev) => upsertTask(prev, task));
      setPrompt("");
      setNotice(
        `已派发任务到「${sessionTitle(toId)}」；完成后${
          deliverResult ? "把结果回传到来源会话" : "不回传结果"
        }。`,
      );
      onSessionsChanged();
    } catch (err) {
      setError(automationErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function copyReference(sessionId: string) {
    const reference = formatLocalCliSessionReference(sessionId);
    try {
      await navigator.clipboard?.writeText(reference);
      setNotice(`已复制会话引用：${reference}`);
    } catch {
      setNotice(`会话引用：${reference}`);
    }
  }

  if (!api) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6">
        <EmptyHint
          title="会话互联仅在桌面端可用"
          hint="浏览器 / 手机端没有本机本地 CLI 会话与主进程任务派发。"
          icon={<Link2 size={20} className="text-muted-foreground" />}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="interconnect-panel"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      {error ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <output className="border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          {notice}
        </output>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="space-y-2">
            <h2 className="text-sm font-medium">派发任务到另一个会话</h2>
            <p className="text-xs text-muted-foreground">
              将任务发给目标本地会话；目标完成后默认把结果作为一轮消息回传到来源会话（真实调用本机
              CLI）。
            </p>
            <form
              data-testid="interconnect-form"
              onSubmit={handleDispatch}
              className="space-y-2 rounded-lg border border-border bg-card/60 p-3"
            >
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">来源会话</span>
                <Select
                  aria-label="来源会话"
                  data-testid="interconnect-from"
                  value={fromId}
                  onChange={(event) => setFromId(event.target.value)}
                >
                  <option value="">（选择来源会话）</option>
                  {sessions.map(({ session }) => (
                    <option key={session.id} value={session.id}>
                      {session.title || "新会话"} —{" "}
                      {LOCAL_CLI_AGENT_LABELS[session.agent]} —{" "}
                      {session.id.slice(0, 8)}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">目标会话</span>
                <Select
                  aria-label="目标会话"
                  data-testid="interconnect-to"
                  value={toId}
                  onChange={(event) => setToId(event.target.value)}
                >
                  <option value="">（选择目标会话）</option>
                  {sessions.map(({ session }) => (
                    <option key={session.id} value={session.id}>
                      {session.title || "新会话"} —{" "}
                      {LOCAL_CLI_AGENT_LABELS[session.agent]} —{" "}
                      {session.id.slice(0, 8)}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">任务内容</span>
                <Textarea
                  aria-label="任务内容"
                  data-testid="interconnect-prompt"
                  rows={3}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder="例如：检查当前仓库测试结果，只回复摘要。"
                />
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  aria-label="完成后回传结果"
                  data-testid="interconnect-deliver"
                  checked={deliverResult}
                  onChange={(event) => setDeliverResult(event.target.checked)}
                />
                <span>目标完成后把结果回传到来源会话</span>
              </label>
              <Button
                type="submit"
                data-testid="interconnect-submit"
                icon={<Send size={14} />}
                disabled={submitting || sessions.length < 2}
              >
                {submitting ? "派发中…" : "派发任务"}
              </Button>
              {referenceHint ? (
                <p className="text-xs text-muted-foreground">{referenceHint}</p>
              ) : null}
            </form>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-medium">会话清单与引用</h2>
            <p className="text-xs text-muted-foreground">
              点击会话可放入当前聚焦窗格；复制引用得到
              <code className="mx-1 rounded bg-muted px-1">
                local-cli://session/&lt;id&gt;
              </code>
              形式的稳定引用。
            </p>
            <div className="space-y-1.5">
              {sessions.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  还没有本地会话。
                </p>
              ) : (
                sessions.map(({ session, running }) => (
                  <div
                    key={session.id}
                    data-testid="interconnect-session"
                    data-session-id={session.id}
                    className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card/60 px-2.5 py-2 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {session.title || "新会话"}
                    </span>
                    <Badge tone={running ? "primary" : "muted"}>
                      {running
                        ? "运行中"
                        : LOCAL_CLI_AGENT_LABELS[session.agent]}
                    </Badge>
                    <span className="text-muted-foreground">
                      {localCliWorkspaceName(session.cwd)}
                    </span>
                    <span
                      className="text-muted-foreground"
                      title={formatLocalCliSessionReference(session.id)}
                    >
                      {session.id.slice(0, 8)}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="interconnect-session-open"
                      onClick={() => onOpenSession(session.id)}
                    >
                      打开
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="interconnect-session-copy"
                      onClick={() => void copyReference(session.id)}
                    >
                      复制引用
                    </Button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        <section className="mt-4 space-y-2">
          <h2 className="text-sm font-medium">任务记录 ({tasks.length})</h2>
          {tasks.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              还没有派发过的任务。
            </p>
          ) : (
            <div className="space-y-2">
              {tasks.map((task) => (
                <div
                  key={task.id}
                  data-testid="interconnect-task"
                  data-task-id={task.id}
                  data-status={task.status}
                  className="rounded-lg border border-border bg-card/60 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={taskStatusTone(task.status)}>
                      {taskStatusLabel(task.status)}
                    </Badge>
                    <span>
                      来源「{sessionTitle(task.fromSessionId)}」 → 目标「
                      {sessionTitle(task.toSessionId)}」
                    </span>
                    <span className="text-muted-foreground">
                      {formatTimestamp(task.createdAt)}
                    </span>
                    {task.deliverResult ? (
                      <Badge
                        tone={
                          task.delivered
                            ? "success"
                            : task.deliveryError
                              ? "destructive"
                              : "muted"
                        }
                      >
                        {task.delivered
                          ? "结果已回传"
                          : task.deliveryError
                            ? "回传失败"
                            : "等待回传"}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="mt-1 whitespace-pre-wrap break-words">
                    任务：{task.prompt}
                  </div>
                  {task.result ? (
                    <div className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                      结果：{task.result}
                    </div>
                  ) : null}
                  {task.error ? (
                    <div className="mt-1 text-destructive">
                      错误：{task.error}
                    </div>
                  ) : null}
                  {task.deliveryError ? (
                    <div className="mt-1 text-destructive">
                      回传错误：{task.deliveryError}
                    </div>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="interconnect-open-from"
                      onClick={() => onOpenSession(task.fromSessionId)}
                    >
                      打开来源会话
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="interconnect-open-to"
                      onClick={() => onOpenSession(task.toSessionId)}
                    >
                      打开目标会话
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
