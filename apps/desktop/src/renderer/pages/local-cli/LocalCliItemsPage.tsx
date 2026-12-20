import {
  Badge,
  Button,
  EmptyHint,
  Input,
  Select,
  Textarea,
} from "@/components/ui";
import {
  LOCAL_WORK_ARCHIVE_REASON_LABELS,
  LOCAL_WORK_ITEM_STATUS_LABELS,
  LOCAL_WORK_ITEM_VIEWS,
  LOCAL_WORK_TASK_STATUS_LABELS,
  type LocalWorkItemViewKey,
  assistantName,
  filterItemsByView,
  formatWorkTime,
  groupItemsByStatus,
  progressSummary,
} from "@/lib/localWorkView";
import { cn } from "@/lib/utils";
import type { FsRoot } from "@shared/ipc-contract";
import {
  LOCAL_WORK_ARCHIVE_REASONS,
  type LocalWorkArchiveReason,
  type LocalWorkAssistant,
  type LocalWorkItemDetail,
  type LocalWorkItemStatus,
  type LocalWorkItemView,
} from "@shared/local-work-contract";
import { ListTodo, Plus } from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { LocalCliTabs } from "./LocalCliTabs";

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "事项操作失败";
}

const COLUMNS: Array<{ status: LocalWorkItemStatus; label: string }> = [
  { status: "open", label: LOCAL_WORK_ITEM_STATUS_LABELS.open },
  { status: "in_progress", label: LOCAL_WORK_ITEM_STATUS_LABELS.in_progress },
  { status: "archived", label: LOCAL_WORK_ITEM_STATUS_LABELS.archived },
];

export function LocalCliItemsPage() {
  const api = typeof window !== "undefined" ? window.localWorkApi : undefined;
  const fsApi = typeof window !== "undefined" ? window.fsApi : undefined;
  const navigate = useNavigate();

  const [items, setItems] = useState<LocalWorkItemView[]>([]);
  const [assistants, setAssistants] = useState<LocalWorkAssistant[]>([]);
  const [roots, setRoots] = useState<FsRoot[]>([]);
  const [view, setView] = useState<LocalWorkItemViewKey>("all");
  const [layout, setLayout] = useState<"board" | "list">("board");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LocalWorkItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [newOwner, setNewOwner] = useState("我");
  const [creating, setCreating] = useState(false);

  const [editTitle, setEditTitle] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [savingItem, setSavingItem] = useState(false);
  const [archiveReason, setArchiveReason] =
    useState<LocalWorkArchiveReason>("done");
  const [archiveNote, setArchiveNote] = useState("");

  const [coordinatorId, setCoordinatorId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [workdir, setWorkdir] = useState("");
  const [brief, setBrief] = useState("");
  const [dispatching, setDispatching] = useState(false);

  const loadItems = useCallback(async () => {
    if (!api) {
      setError("事项与调度仅在桌面端可用。");
      return;
    }
    try {
      const [itemList, assistantList] = await Promise.all([
        api.listItems(),
        api.listAssistants(),
      ]);
      setItems(itemList);
      setAssistants(assistantList);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api]);

  const loadDetail = useCallback(async () => {
    if (!api || !selectedId) {
      setDetail(null);
      return;
    }
    try {
      const loaded = await api.getItem(selectedId);
      setDetail(loaded);
      setEditTitle(loaded.item.title);
      setEditNotes(loaded.item.notes);
    } catch (err) {
      setDetail(null);
      setDetailError(errorMessage(err));
    }
  }, [api, selectedId]);

  const refresh = useCallback(() => {
    void loadItems();
    void loadDetail();
  }, [loadItems, loadDetail]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (!api) return;
    return api.onChanged(() => refresh());
  }, [api, refresh]);

  useEffect(() => {
    if (!fsApi?.listRoots) return;
    let cancelled = false;
    void fsApi
      .listRoots()
      .then((list) => {
        if (!cancelled) {
          setRoots(
            list.filter((root) => Boolean(root.absPath) && !root.missing),
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [fsApi]);

  const visibleItems = useMemo(
    () => filterItemsByView(items, view),
    [items, view],
  );
  const grouped = useMemo(
    () => groupItemsByStatus(visibleItems),
    [visibleItems],
  );

  const activeAssistants = useMemo(
    () => assistants.filter((assistant) => assistant.enabled),
    [assistants],
  );
  const coordinator = useMemo(
    () => assistants.find((assistant) => assistant.id === coordinatorId),
    [assistants, coordinatorId],
  );
  const dispatchTargets = useMemo(() => {
    if (coordinator) {
      return activeAssistants.filter((assistant) =>
        coordinator.dispatchTo.includes(assistant.id),
      );
    }
    return activeAssistants;
  }, [activeAssistants, coordinator]);

  const ownerOptions = useMemo(() => {
    const options = new Set<string>(["我"]);
    for (const assistant of assistants) options.add(assistant.name);
    if (detail?.item.owner) options.add(detail.item.owner);
    return [...options];
  }, [assistants, detail?.item.owner]);

  async function handleCreateItem(event?: FormEvent) {
    event?.preventDefault();
    if (!api || creating) return;
    if (!newTitle.trim()) {
      setError("请填写事项标题");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const created = await api.createItem({
        title: newTitle.trim(),
        notes: newNotes.trim(),
        owner: newOwner || null,
      });
      setNewTitle("");
      setNewNotes("");
      setNewOwner("我");
      setShowCreate(false);
      setSelectedId(created.item.id);
      refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  }

  async function handleSaveItem() {
    if (!api || !detail || savingItem) return;
    setSavingItem(true);
    setDetailError(null);
    try {
      await api.updateItem(detail.item.id, {
        title: editTitle.trim(),
        notes: editNotes.trim(),
      });
      refresh();
    } catch (err) {
      setDetailError(errorMessage(err));
    } finally {
      setSavingItem(false);
    }
  }

  async function handleOwnerChange(owner: string) {
    if (!api || !detail) return;
    setDetailError(null);
    try {
      await api.updateItem(detail.item.id, {
        owner: owner === "" ? null : owner,
      });
      refresh();
    } catch (err) {
      setDetailError(errorMessage(err));
    }
  }

  async function handleArchive() {
    if (!api || !detail) return;
    setDetailError(null);
    try {
      await api.archiveItem(
        detail.item.id,
        archiveReason,
        archiveNote.trim() || undefined,
      );
      setArchiveNote("");
      refresh();
    } catch (err) {
      setDetailError(errorMessage(err));
    }
  }

  async function handleReopen() {
    if (!api || !detail) return;
    setDetailError(null);
    try {
      await api.reopenItem(detail.item.id);
      refresh();
    } catch (err) {
      setDetailError(errorMessage(err));
    }
  }

  function handleCoordinatorChange(value: string) {
    setCoordinatorId(value);
    setTargetId("");
    if (value) {
      const nextCoordinator = assistants.find(
        (assistant) => assistant.id === value,
      );
      const first = assistants.find(
        (assistant) =>
          assistant.enabled &&
          nextCoordinator?.dispatchTo.includes(assistant.id),
      );
      if (first) {
        setTargetId(first.id);
        setWorkdir(first.workdir ?? roots[0]?.absPath ?? "");
      }
    }
  }

  function handleTargetChange(value: string) {
    setTargetId(value);
    const assistant = assistants.find((entry) => entry.id === value);
    setWorkdir(assistant?.workdir ?? roots[0]?.absPath ?? "");
  }

  async function handleDispatch(event?: FormEvent) {
    event?.preventDefault();
    if (!api || !detail || dispatching) return;
    setDetailError(null);
    setDispatchNotice(null);
    if (!targetId) {
      setDetailError("请选择要派活的助手");
      return;
    }
    if (!brief.trim()) {
      setDetailError("请填写派活说明");
      return;
    }
    setDispatching(true);
    try {
      const result = await api.dispatch({
        itemId: detail.item.id,
        title: detail.item.title,
        brief: brief.trim(),
        assistantId: targetId,
        ...(coordinatorId ? { coordinatorId } : {}),
        ...(workdir ? { workdir } : {}),
      });
      setBrief("");
      setDispatchNotice(
        `已派给 ${assistantName(assistants, targetId)}，会话 ${result.sessionId}（${LOCAL_WORK_TASK_STATUS_LABELS[result.task.status]}）`,
      );
      refresh();
    } catch (err) {
      setDetailError(errorMessage(err));
    } finally {
      setDispatching(false);
    }
  }

  function renderCard(entry: LocalWorkItemView) {
    const active = entry.item.id === selectedId;
    return (
      <button
        key={entry.item.id}
        type="button"
        data-testid={`item-card-${entry.item.id}`}
        onClick={() => {
          setSelectedId(entry.item.id);
          setDetailError(null);
          setDispatchNotice(null);
        }}
        className={cn(
          "w-full rounded-lg border p-2.5 text-left transition-colors",
          active
            ? "border-primary/40 bg-accent"
            : "border-border bg-card hover:bg-accent/60",
        )}
      >
        <div className="flex items-center gap-1.5">
          <Badge tone="muted">{entry.item.id}</Badge>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {entry.item.title}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>
            {entry.item.owner ? `负责人：${entry.item.owner}` : "未认领"}
          </span>
          <span>·</span>
          <span>{progressSummary(entry.progress)}</span>
        </div>
        {entry.item.status === "archived" && entry.item.archiveReason ? (
          <div className="mt-1 text-xs text-muted-foreground">
            归档原因：
            {LOCAL_WORK_ARCHIVE_REASON_LABELS[entry.item.archiveReason]}
            {entry.item.archiveNote ? ` — ${entry.item.archiveNote}` : ""}
          </div>
        ) : null}
      </button>
    );
  }

  if (!api) {
    return (
      <div className="flex h-full w-full flex-col">
        <EmptyHint
          title="事项与调度仅在桌面端可用"
          hint="浏览器 / 手机端没有本地 CLI 工作区。"
          icon={<ListTodo size={20} className="text-muted-foreground" />}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="local-cli-items-page"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">事项</h1>
          <p className="text-xs text-muted-foreground">
            可独立验收的成果事项：支持状态流转、负责人、列表 /
            看板与任务进度汇总。
          </p>
        </div>
        <LocalCliTabs />
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            icon={<Plus size={14} />}
            onClick={() => setShowCreate((value) => !value)}
            data-testid="item-new-toggle"
          >
            新建事项
          </Button>
        </div>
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
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
            <div
              role="tablist"
              aria-label="事项视图"
              className="flex items-center gap-1"
            >
              {LOCAL_WORK_ITEM_VIEWS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={view === entry.id}
                  data-testid={`item-view-${entry.id}`}
                  onClick={() => setView(entry.id)}
                  className={cn(
                    "h-7 rounded-lg border px-2.5 text-xs transition-colors",
                    view === entry.id
                      ? "border-primary/40 bg-accent text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent/60",
                  )}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1">
              <Button
                variant={layout === "board" ? "outline" : "ghost"}
                size="sm"
                data-testid="item-layout-board"
                onClick={() => setLayout("board")}
              >
                看板
              </Button>
              <Button
                variant={layout === "list" ? "outline" : "ghost"}
                size="sm"
                data-testid="item-layout-list"
                onClick={() => setLayout("list")}
              >
                列表
              </Button>
            </div>
          </div>

          {showCreate ? (
            <form
              onSubmit={handleCreateItem}
              data-testid="item-create-form"
              className="space-y-2 border-b border-border px-4 py-3"
            >
              <div className="flex flex-wrap gap-2">
                <Input
                  aria-label="事项标题"
                  placeholder="要交付的成果（一句标题）"
                  value={newTitle}
                  onChange={(event) => setNewTitle(event.target.value)}
                  className="min-w-60 flex-1"
                />
                <Select
                  aria-label="事项负责人"
                  value={newOwner}
                  onChange={(event) => setNewOwner(event.target.value)}
                  className="w-36"
                >
                  <option value="我">我</option>
                  {assistants.map((assistant) => (
                    <option key={assistant.id} value={assistant.name}>
                      {assistant.name}
                    </option>
                  ))}
                </Select>
                <Button type="submit" disabled={creating}>
                  {creating ? "创建中…" : "创建事项"}
                </Button>
              </div>
              <Textarea
                aria-label="事项说明"
                placeholder="说明 / 验收标准（可选）"
                rows={2}
                value={newNotes}
                onChange={(event) => setNewNotes(event.target.value)}
              />
            </form>
          ) : null}

          <div className="min-h-0 flex-1 overflow-auto p-4">
            {visibleItems.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                当前视图没有事项；点击「新建事项」开始。
              </p>
            ) : layout === "board" ? (
              <div
                data-testid="item-board"
                className="grid gap-3 md:grid-cols-3"
              >
                {COLUMNS.map((column) => (
                  <div
                    key={column.status}
                    data-testid={`item-board-column-${column.status}`}
                    className="flex min-h-32 flex-col gap-2 rounded-xl border border-border bg-background/60 p-2"
                  >
                    <div className="flex items-center justify-between px-1 py-1 text-xs font-medium text-muted-foreground">
                      <span>{column.label}</span>
                      <Badge tone="muted">
                        {grouped[column.status].length}
                      </Badge>
                    </div>
                    {grouped[column.status].map(renderCard)}
                  </div>
                ))}
              </div>
            ) : (
              <ul data-testid="item-list" className="space-y-2">
                {visibleItems.map((entry) => (
                  <li key={entry.item.id}>{renderCard(entry)}</li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <aside className="flex w-[26rem] shrink-0 flex-col overflow-y-auto border-l border-border p-4">
          {selectedId && detail ? (
            <div data-testid="item-detail" className="space-y-4">
              <div className="flex items-center gap-2">
                <Badge tone="muted">{detail.item.id}</Badge>
                <Badge
                  tone={
                    detail.item.status === "in_progress" ? "primary" : "muted"
                  }
                >
                  {LOCAL_WORK_ITEM_STATUS_LABELS[detail.item.status]}
                </Badge>
                <span className="ml-auto text-xs text-muted-foreground">
                  更新于 {formatWorkTime(detail.item.updatedAt)}
                </span>
              </div>

              <div className="space-y-2 rounded-xl border border-border bg-card p-3">
                <span className="text-xs text-muted-foreground">
                  标题与说明
                </span>
                <Input
                  aria-label="编辑事项标题"
                  value={editTitle}
                  onChange={(event) => setEditTitle(event.target.value)}
                />
                <Textarea
                  aria-label="编辑事项说明"
                  rows={3}
                  value={editNotes}
                  onChange={(event) => setEditNotes(event.target.value)}
                  placeholder="说明 / 验收标准"
                />
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    onClick={() => void handleSaveItem()}
                    disabled={savingItem}
                    data-testid="item-save"
                  >
                    {savingItem ? "保存中…" : "保存"}
                  </Button>
                  <span className="text-xs text-muted-foreground">负责人</span>
                  <Select
                    aria-label="事项负责人"
                    value={detail.item.owner ?? ""}
                    onChange={(event) =>
                      void handleOwnerChange(event.target.value)
                    }
                    className="w-40"
                  >
                    <option value="">未认领</option>
                    {ownerOptions.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div className="rounded-xl border border-border bg-card p-3">
                <div className="mb-1 text-xs font-medium">进度汇总</div>
                <div className="text-xs text-muted-foreground">
                  {progressSummary(detail.progress)}
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${detail.progress.percent}%` }}
                  />
                </div>
              </div>

              {detail.item.status === "archived" ? (
                <div className="space-y-2 rounded-xl border border-border bg-card p-3">
                  <div className="text-xs font-medium">已归档</div>
                  <div className="text-xs text-muted-foreground">
                    原因：
                    {detail.item.archiveReason
                      ? LOCAL_WORK_ARCHIVE_REASON_LABELS[
                          detail.item.archiveReason
                        ]
                      : "—"}
                    {detail.item.archiveNote
                      ? ` — ${detail.item.archiveNote}`
                      : ""}
                  </div>
                  <Button
                    variant="outline"
                    onClick={() => void handleReopen()}
                    data-testid="item-reopen"
                  >
                    重新打开
                  </Button>
                </div>
              ) : (
                <div className="space-y-2 rounded-xl border border-border bg-card p-3">
                  <div className="text-xs font-medium">归档事项</div>
                  <div className="flex items-center gap-2">
                    <Select
                      aria-label="归档原因"
                      value={archiveReason}
                      onChange={(event) =>
                        setArchiveReason(
                          event.target.value as LocalWorkArchiveReason,
                        )
                      }
                      className="w-36"
                    >
                      {LOCAL_WORK_ARCHIVE_REASONS.map((reason) => (
                        <option key={reason} value={reason}>
                          {LOCAL_WORK_ARCHIVE_REASON_LABELS[reason]}
                        </option>
                      ))}
                    </Select>
                    <Input
                      aria-label="归档备注"
                      placeholder="备注（skip 必填）"
                      value={archiveNote}
                      onChange={(event) => setArchiveNote(event.target.value)}
                    />
                    <Button
                      variant="danger"
                      onClick={() => void handleArchive()}
                      data-testid="item-archive"
                    >
                      归档
                    </Button>
                  </div>
                </div>
              )}

              {detail.item.status !== "archived" ? (
                <form
                  onSubmit={handleDispatch}
                  data-testid="item-dispatch-form"
                  className="space-y-2 rounded-xl border border-border bg-card p-3"
                >
                  <div className="text-xs font-medium">派活</div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="block space-y-1 text-xs text-muted-foreground">
                      <span>协调者（可选）</span>
                      <Select
                        aria-label="协调者"
                        value={coordinatorId}
                        onChange={(event) =>
                          handleCoordinatorChange(event.target.value)
                        }
                      >
                        <option value="">直接派活（不指定协调者）</option>
                        {assistants.map((assistant) => (
                          <option key={assistant.id} value={assistant.id}>
                            {assistant.name}（{assistant.id}）
                            {assistant.enabled ? "" : " · 已停用"}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="block space-y-1 text-xs text-muted-foreground">
                      <span>目标助手</span>
                      <Select
                        aria-label="目标助手"
                        value={targetId}
                        onChange={(event) =>
                          handleTargetChange(event.target.value)
                        }
                      >
                        <option value="">请选择助手</option>
                        {dispatchTargets.map((assistant) => (
                          <option key={assistant.id} value={assistant.id}>
                            {assistant.name}（{assistant.id}）
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                  {coordinator && coordinator.dispatchTo.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      「{coordinator.name}
                      」的可派发范围为空，请先在「助手」页配置。
                    </p>
                  ) : null}
                  <div className="block space-y-1 text-xs text-muted-foreground">
                    <span>工作区</span>
                    <Select
                      aria-label="派活工作区"
                      value={workdir}
                      onChange={(event) => setWorkdir(event.target.value)}
                    >
                      <option value="">
                        {targetId ? "使用助手默认工作区" : "先选择助手或工作区"}
                      </option>
                      {roots.map((root) => (
                        <option key={root.id} value={root.absPath ?? ""}>
                          {root.name} — {root.absPath}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="block space-y-1 text-xs text-muted-foreground">
                    <span>派活说明（将作为会话首轮提示）</span>
                    <Textarea
                      aria-label="派活说明"
                      rows={3}
                      placeholder="要把什么做完、验收标准是什么"
                      value={brief}
                      onChange={(event) => setBrief(event.target.value)}
                    />
                  </div>
                  {detailError ? (
                    <div
                      role="alert"
                      data-testid="item-detail-error"
                      className="text-xs text-destructive"
                    >
                      {detailError}
                    </div>
                  ) : null}
                  {dispatchNotice ? (
                    <output
                      data-testid="item-dispatch-notice"
                      className="block text-xs text-muted-foreground"
                    >
                      {dispatchNotice}
                    </output>
                  ) : null}
                  <Button
                    type="submit"
                    disabled={dispatching}
                    data-testid="item-dispatch-submit"
                  >
                    {dispatching ? "派活中…" : "派活"}
                  </Button>
                </form>
              ) : null}

              <div className="space-y-2">
                <div className="text-xs font-medium">
                  任务（{detail.tasks.length}）
                </div>
                {detail.tasks.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    还没有派活记录。
                  </p>
                ) : (
                  detail.tasks.map((task) => (
                    <div
                      key={task.id}
                      data-testid={`item-task-${task.id}`}
                      className="rounded-lg border border-border bg-card p-2.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-xs font-medium">
                          {task.title}
                        </span>
                        <Badge
                          tone={
                            task.status === "completed"
                              ? "success"
                              : task.status === "failed"
                                ? "destructive"
                                : task.status === "running"
                                  ? "primary"
                                  : "muted"
                          }
                        >
                          {LOCAL_WORK_TASK_STATUS_LABELS[task.status]}
                        </Badge>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        助手：{assistantName(assistants, task.assistantId)}
                        {task.coordinatorId
                          ? ` · 协调者：${assistantName(assistants, task.coordinatorId)}`
                          : ""}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        会话：{task.sessionId}
                      </div>
                      {task.error ? (
                        <div className="mt-1 text-xs text-destructive">
                          {task.error}
                        </div>
                      ) : null}
                      <div className="mt-1.5 flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            navigate(`/local-cli/${task.sessionId}`)
                          }
                        >
                          打开会话
                        </Button>
                        <span className="text-xs text-muted-foreground">
                          {formatWorkTime(task.updatedAt)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : selectedId ? (
            <p className="text-xs text-muted-foreground">正在加载事项…</p>
          ) : (
            <EmptyHint
              title="选择一个事项"
              hint="查看详情、修改负责人、归档，或派活给助手执行。"
              icon={<ListTodo size={18} className="text-muted-foreground" />}
            />
          )}
        </aside>
      </div>
    </div>
  );
}
