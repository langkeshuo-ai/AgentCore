import {
  Badge,
  Button,
  EmptyHint,
  Input,
  Select,
  Textarea,
} from "@/components/ui";
import {
  automationErrorMessage,
  formatDuration,
  formatTimestamp,
  scheduleRunStatusLabel,
  scheduleRunStatusTone,
  scheduleStateLabel,
} from "@/lib/localCliAutomationView";
import { cn } from "@/lib/utils";
import type { FsRoot } from "@shared/ipc-contract";
import {
  LOCAL_CLI_AUTOMATION_NOTE,
  type LocalCliAutomationApi,
  type LocalCliSchedule,
  type LocalCliScheduleCreateInput,
  type LocalCliScheduleKind,
  type LocalCliSchedulePatch,
  type LocalCliScheduleReuseMode,
} from "@shared/local-cli-automation-contract";
import {
  LOCAL_CLI_AGENTS,
  LOCAL_CLI_AGENT_LABELS,
  MAGPIE_MODEL_MESSAGES,
  type LocalCliAgent,
  type LocalCliSessionView,
} from "@shared/local-cli-contract";
import { CalendarClock, Pencil, Play, Plus, Trash2 } from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  MagpieModelSelect,
  MagpieStatusCard,
  isCatalogReady,
  isStaleModel,
  magpieEffortOptions,
  magpieSelectionError,
  useMagpieCatalog,
} from "./MagpieModelPicker";

interface ScheduleFormState {
  name: string;
  title: string;
  kind: LocalCliScheduleKind;
  cron: string;
  cwd: string;
  prompt: string;
  command: string;
  agent: LocalCliAgent;
  model: string;
  effort: string;
  fallback: string;
  once: boolean;
  reuseSession: LocalCliScheduleReuseMode;
  sessionKey: string;
  enabled: boolean;
}

const EMPTY_FORM: ScheduleFormState = {
  name: "",
  title: "",
  kind: "prompt",
  cron: "0 9 * * 1-5",
  cwd: "",
  prompt: "",
  command: "",
  agent: "claude",
  model: "",
  effort: "",
  fallback: "",
  once: false,
  reuseSession: "fresh",
  sessionKey: "",
  enabled: true,
};

function formFromSchedule(schedule: LocalCliSchedule): ScheduleFormState {
  return {
    name: schedule.name,
    title: schedule.title,
    kind: schedule.kind,
    cron: schedule.cron,
    cwd: schedule.cwd ?? "",
    prompt: schedule.prompt ?? "",
    command: schedule.command ?? "",
    agent: schedule.agent ?? "claude",
    model: schedule.model ?? "",
    effort: schedule.effort ?? "",
    fallback: (schedule.fallback ?? []).join(", "),
    once: schedule.once,
    reuseSession: schedule.reuseSession,
    sessionKey: schedule.sessionKey ?? "",
    enabled: schedule.enabled,
  };
}

function splitFallback(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function createInputFromForm(
  form: ScheduleFormState,
): LocalCliScheduleCreateInput {
  const base: LocalCliScheduleCreateInput = {
    name: form.name.trim(),
    cron: form.cron.trim(),
    kind: form.kind,
    once: form.once,
    enabled: form.enabled,
    ...(form.title.trim() ? { title: form.title.trim() } : {}),
    ...(form.cwd.trim() ? { cwd: form.cwd.trim() } : {}),
  };
  if (form.kind === "command") {
    return { ...base, command: form.command };
  }
  const fallback = splitFallback(form.fallback);
  return {
    ...base,
    prompt: form.prompt,
    agent: form.agent,
    reuseSession: form.reuseSession,
    model: form.model.trim(),
    ...(form.effort.trim() ? { effort: form.effort.trim() } : {}),
    ...(fallback.length > 0 ? { fallback } : {}),
    ...(form.reuseSession === "pinned" && form.sessionKey
      ? { sessionKey: form.sessionKey }
      : {}),
  };
}

function patchFromForm(form: ScheduleFormState): LocalCliSchedulePatch {
  const base: LocalCliSchedulePatch = {
    name: form.name.trim(),
    title: form.title.trim(),
    kind: form.kind,
    cron: form.cron.trim(),
    cwd: form.cwd.trim() ? form.cwd.trim() : null,
    once: form.once,
    enabled: form.enabled,
  };
  if (form.kind === "command") {
    return { ...base, command: form.command };
  }
  const fallback = splitFallback(form.fallback);
  return {
    ...base,
    prompt: form.prompt,
    agent: form.agent,
    reuseSession: form.reuseSession,
    model: form.model.trim() ? form.model.trim() : null,
    effort: form.effort.trim() ? form.effort.trim() : null,
    fallback: fallback.length > 0 ? fallback : null,
    sessionKey:
      form.reuseSession === "pinned" && form.sessionKey
        ? form.sessionKey
        : null,
  };
}

export interface LocalCliAutomationPanelProps {
  api: LocalCliAutomationApi | undefined;
  roots: readonly FsRoot[];
  sessions: readonly LocalCliSessionView[];
  onOpenSession: (sessionId: string) => void;
}

export function LocalCliAutomationPanel({
  api,
  roots,
  sessions,
  onOpenSession,
}: LocalCliAutomationPanelProps) {
  const [schedules, setSchedules] = useState<LocalCliSchedule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ScheduleFormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const localCliApi =
    typeof window !== "undefined" ? window.localCliApi : undefined;
  const magpie = useMagpieCatalog(localCliApi);
  const catalogReady = isCatalogReady(magpie.catalog);
  const catalogModels = magpie.catalog?.models ?? [];
  const effortOptions = magpieEffortOptions(
    form.agent,
    catalogModels,
    form.model,
  );

  function changeAgent(agent: LocalCliAgent) {
    setForm((prev) => {
      const allowed = magpieEffortOptions(agent, catalogModels, prev.model);
      return {
        ...prev,
        agent,
        sessionKey: "",
        effort: allowed.includes(prev.effort) ? prev.effort : "",
      };
    });
  }

  function changeModel(model: string) {
    setForm((prev) => {
      const allowed = magpieEffortOptions(prev.agent, catalogModels, model);
      return {
        ...prev,
        model,
        effort: allowed.includes(prev.effort) ? prev.effort : "",
      };
    });
  }

  const load = useCallback(async () => {
    if (!api) return;
    try {
      setSchedules(await api.listSchedules());
    } catch (err) {
      setError(automationErrorMessage(err));
    }
  }, [api]);

  useEffect(() => {
    if (!api) return;
    void load();
    const off =
      typeof api.onSchedule === "function"
        ? api.onSchedule((list) => setSchedules(list))
        : null;
    return () => {
      off?.();
    };
  }, [api, load]);

  useEffect(() => {
    if (!form.cwd && roots.length > 0 && roots[0].absPath) {
      setForm((prev) =>
        prev.cwd ? prev : { ...prev, cwd: roots[0].absPath ?? "" },
      );
    }
  }, [form.cwd, roots]);

  const activeSchedules = useMemo(
    () => schedules.filter((item) => !item.archived),
    [schedules],
  );
  const archivedSchedules = useMemo(
    () => schedules.filter((item) => item.archived),
    [schedules],
  );
  const promptSessions = useMemo(
    () => sessions.filter((row) => row.session.agent === form.agent),
    [sessions, form.agent],
  );

  function resetForm() {
    setForm(
      roots[0]?.absPath ? { ...EMPTY_FORM, cwd: roots[0].absPath } : EMPTY_FORM,
    );
    setEditingId(null);
    setShowForm(false);
  }

  function openCreate() {
    setError(null);
    setNotice(null);
    setEditingId(null);
    setForm(
      roots[0]?.absPath ? { ...EMPTY_FORM, cwd: roots[0].absPath } : EMPTY_FORM,
    );
    setShowForm(true);
  }

  function openEdit(schedule: LocalCliSchedule) {
    setError(null);
    setNotice(null);
    setEditingId(schedule.id);
    setForm(formFromSchedule(schedule));
    setShowForm(true);
  }

  function upsertSchedule(saved: LocalCliSchedule) {
    setSchedules((prev) => {
      const exists = prev.some((item) => item.id === saved.id);
      return exists
        ? prev.map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...prev];
    });
  }

  async function handleSubmit(event?: FormEvent) {
    event?.preventDefault();
    if (!api || submitting) return;
    if (form.kind === "prompt") {
      if (!form.cwd.trim()) {
        setError("请先选择工作区文件夹");
        return;
      }
      const selectionError = magpieSelectionError(magpie.catalog, form.model);
      if (selectionError) {
        setError(selectionError);
        return;
      }
    }
    setSubmitting(true);
    setError(null);
    try {
      const saved = editingId
        ? await api.updateSchedule(editingId, patchFromForm(form))
        : await api.createSchedule(createInputFromForm(form));
      upsertSchedule(saved);
      setNotice(
        editingId
          ? `已更新自动化「${saved.title}」`
          : `已创建自动化「${saved.title}」`,
      );
      resetForm();
    } catch (err) {
      setError(automationErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunNow(schedule: LocalCliSchedule) {
    if (!api) return;
    const key = `run:${schedule.id}`;
    if (busyAction) return;
    setBusyAction(key);
    setError(null);
    setNotice(null);
    try {
      const run = await api.runScheduleNow(schedule.id);
      setNotice(
        `已运行自动化「${schedule.title}」：${scheduleRunStatusLabel(run.status)}${
          run.error ? `（${run.error}）` : ""
        }`,
      );
      setExpanded((prev) => new Set(prev).add(schedule.id));
      await load();
    } catch (err) {
      setError(automationErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleState(
    schedule: LocalCliSchedule,
    patch: { enabled?: boolean; archived?: boolean },
  ) {
    if (!api || busyAction) return;
    setBusyAction(`state:${schedule.id}`);
    setError(null);
    setNotice(null);
    try {
      const saved = await api.setScheduleState(schedule.id, patch);
      upsertSchedule(saved);
      setNotice(
        patch.archived === true
          ? `已归档「${saved.title}」`
          : patch.archived === false
            ? `已取消归档「${saved.title}」（默认停用）`
            : saved.enabled
              ? `已启用「${saved.title}」`
              : `已停用「${saved.title}」`,
      );
    } catch (err) {
      setError(automationErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDelete(schedule: LocalCliSchedule) {
    if (!api || busyAction) return;
    if (confirmDeleteId !== schedule.id) {
      setConfirmDeleteId(schedule.id);
      return;
    }
    setBusyAction(`delete:${schedule.id}`);
    setError(null);
    setNotice(null);
    try {
      await api.deleteSchedule(schedule.id);
      setSchedules((prev) => prev.filter((item) => item.id !== schedule.id));
      setConfirmDeleteId(null);
      setNotice(`已删除自动化「${schedule.title}」`);
    } catch (err) {
      setError(automationErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }

  function toggleExpanded(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (!api) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6">
        <EmptyHint
          title="自动化仅在桌面端可用"
          hint="浏览器 / 手机端没有本机 Claude Code、Codex 与桌面主进程调度器。"
          icon={<CalendarClock size={20} className="text-muted-foreground" />}
        />
      </div>
    );
  }

  function renderForm() {
    return (
      <form
        data-testid="automation-form"
        onSubmit={handleSubmit}
        className="space-y-2 rounded-lg border border-border bg-card/60 p-3"
      >
        <div className="text-sm font-medium">
          {editingId ? "编辑自动化" : "新建自动化"}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="block space-y-1">
            <span className="text-xs text-muted-foreground">名称（唯一）</span>
            <Input
              aria-label="自动化名称"
              data-testid="automation-name"
              value={form.name}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, name: event.target.value }))
              }
              placeholder="daily-triage"
            />
          </div>
          <div className="block space-y-1">
            <span className="text-xs text-muted-foreground">标题（可选）</span>
            <Input
              aria-label="自动化标题"
              data-testid="automation-title"
              value={form.title}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, title: event.target.value }))
              }
              placeholder="每日巡检"
            />
          </div>
          <div className="block space-y-1">
            <span className="text-xs text-muted-foreground">类型</span>
            <Select
              aria-label="自动化类型"
              data-testid="automation-kind"
              value={form.kind}
              onChange={(event) =>
                setForm((prev) => ({
                  ...prev,
                  kind: event.target.value as LocalCliScheduleKind,
                }))
              }
            >
              <option value="prompt">提示词（本地 CLI 会话）</option>
              <option value="command">命令（shell）</option>
            </Select>
          </div>
          <div className="block space-y-1">
            <span className="text-xs text-muted-foreground">
              cron（分 时 日 月 周）
            </span>
            <Input
              aria-label="cron 表达式"
              data-testid="automation-cron"
              value={form.cron}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, cron: event.target.value }))
              }
              placeholder="0 9 * * 1-5"
            />
          </div>
          <div className="block space-y-1 sm:col-span-2">
            <span className="text-xs text-muted-foreground">
              工作区{form.kind === "command" ? "（可选）" : ""}
            </span>
            <Select
              aria-label="自动化工作区"
              data-testid="automation-cwd"
              value={form.cwd}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, cwd: event.target.value }))
              }
            >
              <option value="">（无 / 主目录）</option>
              {roots.map((root) => (
                <option key={root.id} value={root.absPath ?? ""}>
                  {root.name} — {root.absPath}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {form.kind === "prompt" ? (
          <>
            <div className="block space-y-1">
              <span className="text-xs text-muted-foreground">提示词</span>
              <Textarea
                aria-label="自动化提示词"
                data-testid="automation-prompt"
                rows={3}
                value={form.prompt}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, prompt: event.target.value }))
                }
                placeholder="每次触发时发给本地 CLI 的提示词"
              />
            </div>
            <MagpieStatusCard controller={magpie} />
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">CLI 类型</span>
                <Select
                  aria-label="自动化 CLI 类型"
                  data-testid="automation-agent"
                  value={form.agent}
                  onChange={(event) =>
                    changeAgent(event.target.value as LocalCliAgent)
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
                <span className="text-xs text-muted-foreground">
                  模型（Magpie 当前目录）
                </span>
                <MagpieModelSelect
                  ariaLabel="自动化模型"
                  testId="automation-model"
                  models={catalogModels}
                  value={form.model}
                  disabled={!catalogReady}
                  onChange={changeModel}
                />
                {catalogReady && isStaleModel(catalogModels, form.model) ? (
                  <p
                    data-testid="automation-model-stale"
                    className="text-destructive"
                  >
                    {MAGPIE_MODEL_MESSAGES.missing}
                  </p>
                ) : null}
              </div>
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">
                  推理强度（可选）
                </span>
                <Select
                  aria-label="自动化推理强度"
                  data-testid="automation-effort"
                  value={form.effort}
                  disabled={!catalogReady || effortOptions.length === 0}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, effort: event.target.value }))
                  }
                >
                  <option value="">使用模型默认</option>
                  {effortOptions.map((effort) => (
                    <option key={effort} value={effort}>
                      {effort}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="block space-y-1 sm:col-span-3">
                <span className="text-xs text-muted-foreground">
                  fallback（可选，逗号分隔：agent:&lt;完整模型ID&gt;[@effort]）
                </span>
                <Input
                  aria-label="自动化 fallback"
                  data-testid="automation-fallback"
                  value={form.fallback}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      fallback: event.target.value,
                    }))
                  }
                  placeholder="codex:<完整模型ID>@high, claude:<完整模型ID>"
                />
              </div>
              <div className="block space-y-1">
                <span className="text-xs text-muted-foreground">会话策略</span>
                <Select
                  aria-label="自动化会话策略"
                  data-testid="automation-reuse"
                  value={form.reuseSession}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      reuseSession: event.target
                        .value as LocalCliScheduleReuseMode,
                    }))
                  }
                >
                  <option value="fresh">每次新建会话</option>
                  <option value="shared">复用同一会话（首次创建）</option>
                  <option value="pinned">固定到已有会话</option>
                </Select>
              </div>
              {form.reuseSession === "pinned" ? (
                <div className="block space-y-1 sm:col-span-2">
                  <span className="text-xs text-muted-foreground">
                    固定会话（引用）
                  </span>
                  <Select
                    aria-label="固定会话"
                    data-testid="automation-session-key"
                    value={form.sessionKey}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        sessionKey: event.target.value,
                      }))
                    }
                  >
                    <option value="">（选择会话）</option>
                    {promptSessions.map(({ session }) => (
                      <option key={session.id} value={session.id}>
                        {session.title || "新会话"} — {session.id.slice(0, 8)}
                      </option>
                    ))}
                  </Select>
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <div className="block space-y-1">
            <span className="text-xs text-muted-foreground">shell 命令</span>
            <Textarea
              aria-label="自动化命令"
              data-testid="automation-command"
              rows={2}
              value={form.command}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, command: event.target.value }))
              }
              placeholder="echo hello 或 ./scripts/check.sh"
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="仅触发一次"
              data-testid="automation-once"
              checked={form.once}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, once: event.target.checked }))
              }
            />
            <span>仅触发一次（触发后停用）</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="创建后启用"
              data-testid="automation-enabled"
              checked={form.enabled}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, enabled: event.target.checked }))
              }
            />
            <span>启用（按 cron 自动触发）</span>
          </label>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="submit"
            data-testid="automation-submit"
            disabled={submitting || (form.kind === "prompt" && !catalogReady)}
          >
            {submitting ? "保存中…" : editingId ? "保存修改" : "创建自动化"}
          </Button>
          <Button
            variant="outline"
            type="button"
            data-testid="automation-cancel"
            onClick={resetForm}
            disabled={submitting}
          >
            取消
          </Button>
        </div>
      </form>
    );
  }

  function renderSchedule(schedule: LocalCliSchedule) {
    const isRunning = busyAction === `run:${schedule.id}`;
    const runsOpen = expanded.has(schedule.id);
    const lastRun = schedule.runs[0];
    return (
      <div
        key={schedule.id}
        data-testid="automation-row"
        data-schedule-id={schedule.id}
        data-state={scheduleStateLabel(schedule)}
        className="rounded-lg border border-border bg-card/60 p-3"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="min-w-0 truncate text-sm font-medium">
            {schedule.title}
          </span>
          <span className="text-xs text-muted-foreground">
            ({schedule.name})
          </span>
          <Badge tone="muted">
            {schedule.kind === "command" ? "命令" : "提示词"}
          </Badge>
          <Badge
            tone={
              schedule.archived
                ? "muted"
                : schedule.enabled
                  ? "success"
                  : "muted"
            }
          >
            {scheduleStateLabel(schedule)}
          </Badge>
          {schedule.once ? <Badge tone="muted">一次性</Badge> : null}
          {lastRun ? (
            <Badge tone={scheduleRunStatusTone(lastRun.status)}>
              最近：{scheduleRunStatusLabel(lastRun.status)}
            </Badge>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
            {schedule.cron}
          </code>
          <span>
            下次触发：{formatTimestamp(schedule.nextRunAt ?? undefined)}
          </span>
          <span>
            {schedule.kind === "prompt"
              ? `${
                  LOCAL_CLI_AGENT_LABELS[schedule.agent ?? "claude"]
                } · ${schedule.reuseSession === "fresh" ? "每次新建会话" : schedule.reuseSession === "shared" ? "复用同一会话" : `固定会话 ${schedule.sessionKey?.slice(0, 8) ?? ""}`}`
              : "shell 命令"}
          </span>
          {schedule.cwd ? (
            <span title={schedule.cwd}>{schedule.cwd}</span>
          ) : null}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            data-testid="automation-run"
            icon={<Play size={12} />}
            disabled={isRunning || Boolean(busyAction) || schedule.archived}
            title={
              schedule.archived ? "已归档的自动化需先取消归档" : "立即运行一次"
            }
            onClick={() => void handleRunNow(schedule)}
          >
            {isRunning ? "运行中…" : "立即运行"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="automation-edit"
            icon={<Pencil size={12} />}
            disabled={Boolean(busyAction)}
            onClick={() => openEdit(schedule)}
          >
            编辑
          </Button>
          {!schedule.archived ? (
            <Button
              size="sm"
              variant="outline"
              data-testid="automation-toggle"
              disabled={Boolean(busyAction)}
              onClick={() =>
                void handleState(schedule, { enabled: !schedule.enabled })
              }
            >
              {schedule.enabled ? "停用" : "启用"}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            data-testid="automation-archive"
            disabled={Boolean(busyAction)}
            onClick={() =>
              void handleState(schedule, { archived: !schedule.archived })
            }
          >
            {schedule.archived ? "取消归档" : "归档"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="automation-delete"
            icon={<Trash2 size={12} />}
            disabled={Boolean(busyAction)}
            onClick={() => void handleDelete(schedule)}
          >
            {confirmDeleteId === schedule.id ? "确认删除" : "删除"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            data-testid="automation-runs-toggle"
            onClick={() => toggleExpanded(schedule.id)}
          >
            运行记录 ({schedule.runs.length})
          </Button>
        </div>
        {runsOpen ? (
          <div
            data-testid="automation-runs"
            className="mt-2 space-y-1.5 border-t border-border pt-2"
          >
            {schedule.runs.length === 0 ? (
              <p className="text-xs text-muted-foreground">还没有运行记录。</p>
            ) : (
              schedule.runs.map((run) => (
                <div
                  key={run.id}
                  data-testid="schedule-run"
                  data-status={run.status}
                  className={cn(
                    "rounded border border-border/70 px-2 py-1.5 text-xs",
                    run.status === "failed" && "border-destructive/40",
                  )}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>{formatTimestamp(run.at)}</span>
                    <Badge tone="muted">
                      {run.trigger === "manual" ? "手动" : "定时"}
                    </Badge>
                    <Badge tone={scheduleRunStatusTone(run.status)}>
                      {scheduleRunStatusLabel(run.status)}
                    </Badge>
                    <span className="text-muted-foreground">
                      耗时 {formatDuration(run.durationMs)}
                    </span>
                    {typeof run.exitCode === "number" ? (
                      <span className="text-muted-foreground">
                        退出码 {run.exitCode}
                      </span>
                    ) : null}
                    {run.note ? (
                      <span className="text-muted-foreground">
                        原因：{run.note}
                      </span>
                    ) : null}
                    {run.sessionId ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid="schedule-run-open-session"
                        onClick={() => onOpenSession(run.sessionId ?? "")}
                      >
                        打开会话
                      </Button>
                    ) : null}
                  </div>
                  {run.result ? (
                    <div className="mt-1 whitespace-pre-wrap break-words">
                      结果：{run.result}
                    </div>
                  ) : null}
                  {run.output ? (
                    <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 px-1.5 py-1 text-xs">
                      {run.output}
                    </pre>
                  ) : null}
                  {run.error ? (
                    <div className="mt-1 text-destructive">
                      错误：{run.error}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-testid="automation-panel"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">
            {LOCAL_CLI_AUTOMATION_NOTE}
          </p>
        </div>
        <Button
          icon={<Plus size={14} />}
          data-testid="automation-new"
          onClick={openCreate}
        >
          新建自动化
        </Button>
      </div>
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
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {showForm ? renderForm() : null}
        {activeSchedules.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            还没有自动化。点击「新建自动化」创建定时提示词或命令任务。
          </p>
        ) : (
          <div className="space-y-2">
            {activeSchedules.map((schedule) => renderSchedule(schedule))}
          </div>
        )}
        {archivedSchedules.length > 0 ? (
          <div className="space-y-2 border-t border-border pt-3">
            <Button
              variant="ghost"
              size="sm"
              data-testid="automation-archived-toggle"
              onClick={() => setArchivedOpen((value) => !value)}
            >
              {archivedOpen ? "收起" : "展开"}已归档 ({archivedSchedules.length}
              )
            </Button>
            {archivedOpen ? (
              <div className="space-y-2">
                {archivedSchedules.map((schedule) => renderSchedule(schedule))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
