import { Badge, Button, EmptyHint, Input, Select } from "@/components/ui";
import {
  LOCAL_CLI_MAX_PANES,
  type LocalCliPaneLayout,
  addPane,
  assignPaneSession,
  focusPane,
  loadPaneLayout,
  openSessionInFocusedPane,
  paneGridColumns,
  paneGridRows,
  removePane,
  savePaneLayout,
  syncRouteSession,
} from "@/lib/localCliPanes";
import { localCliWorkspaceName } from "@/lib/localCliView";
import { cn } from "@/lib/utils";
import type { FsRoot } from "@shared/ipc-contract";
import {
  LOCAL_CLI_AGENTS,
  LOCAL_CLI_AGENT_LABELS,
  type LocalCliAgent,
  type LocalCliCapabilityReport,
  type LocalCliSessionView,
  MAGPIE_MODEL_MESSAGES,
} from "@shared/local-cli-contract";
import {
  CalendarClock,
  LayoutGrid,
  Link2,
  Plus,
  Settings,
  Terminal,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { LocalCliAutomationPanel } from "./LocalCliAutomationPanel";
import { LocalCliInterconnectPanel } from "./LocalCliInterconnectPanel";
import { LocalCliPane } from "./LocalCliPane";
import { LocalCliSettingsPanel } from "./LocalCliSettingsPanel";
import {
  MagpieModelSelect,
  MagpieStatusCard,
  isCatalogReady,
  isStaleModel,
  magpieSelectionError,
  useMagpieCatalog,
} from "./MagpieModelPicker";

type LocalCliTab = "sessions" | "automation" | "interconnect" | "settings";

const LOCAL_CLI_TABS: readonly {
  id: LocalCliTab;
  label: string;
  icon: typeof Terminal;
}[] = [
  { id: "sessions", label: "会话窗格", icon: Terminal },
  { id: "automation", label: "自动化", icon: CalendarClock },
  { id: "interconnect", label: "会话互联", icon: Link2 },
  { id: "settings", label: "设置", icon: Settings },
];

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "本地 CLI 操作失败";
}

export function LocalCliPage() {
  const { sessionId } = useParams<{ sessionId?: string }>();
  const navigate = useNavigate();
  const api = typeof window !== "undefined" ? window.localCliApi : undefined;
  const fsApi = typeof window !== "undefined" ? window.fsApi : undefined;
  const automationApi =
    typeof window !== "undefined" ? window.localCliAutomationApi : undefined;

  const [tab, setTab] = useState<LocalCliTab>("sessions");
  const [sessions, setSessions] = useState<LocalCliSessionView[]>([]);
  const [capabilityReport, setCapabilityReport] =
    useState<LocalCliCapabilityReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layout, setLayout] = useState<LocalCliPaneLayout>(() =>
    loadPaneLayout(),
  );

  const [roots, setRoots] = useState<FsRoot[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [agent, setAgent] = useState<LocalCliAgent>("claude");
  const [cwd, setCwd] = useState("");
  const [model, setModel] = useState("");
  const [worktreeEnabled, setWorktreeEnabled] = useState(false);
  const [worktreeBranch, setWorktreeBranch] = useState("");
  const [creating, setCreating] = useState(false);
  const magpie = useMagpieCatalog(api);
  const catalogReady = isCatalogReady(magpie.catalog);
  const catalogModels = magpie.catalog?.models ?? [];

  const refreshSessions = useCallback(async () => {
    if (!api) return;
    try {
      const list = await api.listSessions();
      setSessions(list);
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
  }, [api, loadRoots, refreshSessions]);

  useEffect(() => {
    if (!cwd && roots.length > 0) setCwd(roots[0].absPath ?? "");
  }, [cwd, roots]);

  useEffect(() => {
    savePaneLayout(layout);
  }, [layout]);

  useEffect(() => {
    if (!sessionId) return;
    setLayout((prev) => {
      const next = syncRouteSession(prev, sessionId);
      return next === prev ? prev : next;
    });
  }, [sessionId]);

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
    const selectionError = magpieSelectionError(magpie.catalog, model);
    if (selectionError) {
      setError(selectionError);
      return;
    }
    setCreating(true);
    setError(null);
    const trimmedModel = model.trim();
    const trimmedBranch = worktreeBranch.trim();
    try {
      const created = await api.createSession({
        agent,
        cwd,
        model: trimmedModel,
        ...(worktreeEnabled
          ? {
              worktree: {
                enabled: true,
                ...(trimmedBranch ? { branch: trimmedBranch } : {}),
              },
            }
          : {}),
      });
      setShowCreate(false);
      setModel("");
      setWorktreeEnabled(false);
      setWorktreeBranch("");
      await refreshSessions();
      navigate(`/local-cli/${created.session.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  }

  const openSession = (id: string) => {
    setLayout((prev) => openSessionInFocusedPane(prev, id));
    navigate(`/local-cli/${id}`);
  };

  const focusPaneById = (paneId: string) => {
    const next = focusPane(layout, paneId);
    setLayout(next);
    const pane = next.panes.find((row) => row.id === paneId);
    navigate(pane?.sessionId ? `/local-cli/${pane.sessionId}` : "/local-cli");
  };

  const closePaneById = (paneId: string) => {
    const next = removePane(layout, paneId);
    if (next === layout) return;
    setLayout(next);
    const pane = next.panes.find((row) => row.id === next.focusedPaneId);
    navigate(pane?.sessionId ? `/local-cli/${pane.sessionId}` : "/local-cli");
  };

  const selectSessionInPane = (paneId: string, id: string) => {
    const next = assignPaneSession(layout, paneId, id);
    setLayout(next);
    if (next.focusedPaneId === paneId) navigate(`/local-cli/${id}`);
  };

  const handleAddPane = () => {
    const next = addPane(layout);
    if (next === layout) return;
    setLayout(next);
    const pane = next.panes.find((row) => row.id === next.focusedPaneId);
    navigate(pane?.sessionId ? `/local-cli/${pane.sessionId}` : "/local-cli");
  };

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

  const columns = paneGridColumns(layout.panes.length);
  const rows = paneGridRows(layout.panes.length);

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">本地 CLI 会话</h1>
          <p className="text-xs text-muted-foreground">
            直接驱动本机 Claude Code / Codex；多窗格并行、运行中消息进入队列。
          </p>
        </div>
        <div
          role="tablist"
          aria-label="本地 CLI 视图"
          className="flex items-center gap-1 rounded-lg border border-border bg-muted/40 p-0.5"
        >
          {LOCAL_CLI_TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`local-cli-tab-${item.id}`}
                onClick={() => setTab(item.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
                  active
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
          })}
        </div>
        {tab === "sessions" ? (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              icon={<LayoutGrid size={14} />}
              onClick={handleAddPane}
              disabled={layout.panes.length >= LOCAL_CLI_MAX_PANES}
              title={
                layout.panes.length >= LOCAL_CLI_MAX_PANES
                  ? `最多 ${LOCAL_CLI_MAX_PANES} 个窗格`
                  : "添加并行窗格"
              }
            >
              添加窗格
            </Button>
            <Button
              icon={<Plus size={14} />}
              onClick={() => setShowCreate((value) => !value)}
            >
              新建会话
            </Button>
          </div>
        ) : null}
      </header>

      {error ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      {tab === "automation" ? (
        <LocalCliAutomationPanel
          api={automationApi}
          roots={roots}
          sessions={sessions}
          onOpenSession={(id) => {
            setTab("sessions");
            openSession(id);
          }}
        />
      ) : tab === "interconnect" ? (
        <LocalCliInterconnectPanel
          api={automationApi}
          sessions={sessions}
          onOpenSession={(id) => {
            setTab("sessions");
            openSession(id);
          }}
          onSessionsChanged={() => void refreshSessions()}
        />
      ) : tab === "settings" ? (
        <LocalCliSettingsPanel api={api} />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside className="flex w-72 shrink-0 flex-col overflow-y-auto border-r border-border">
            {showCreate ? (
              <form
                onSubmit={handleCreate}
                className="space-y-2 border-b border-border p-3"
              >
                <MagpieStatusCard controller={magpie} />
                <div className="block space-y-1">
                  <span className="text-xs text-muted-foreground">
                    CLI 类型
                  </span>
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
                    聊天模型（Magpie 当前目录）
                  </span>
                  <MagpieModelSelect
                    ariaLabel="模型"
                    testId="local-cli-model"
                    models={catalogModels}
                    value={model}
                    disabled={!catalogReady}
                    onChange={setModel}
                  />
                  {catalogReady && isStaleModel(catalogModels, model) ? (
                    <p
                      data-testid="local-cli-model-stale"
                      className="text-xs text-destructive"
                    >
                      {MAGPIE_MODEL_MESSAGES.missing}
                    </p>
                  ) : null}
                </div>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    aria-label="在独立 worktree 中运行"
                    checked={worktreeEnabled}
                    onChange={(event) =>
                      setWorktreeEnabled(event.target.checked)
                    }
                  />
                  <span>在独立 worktree 中运行（git 工作区）</span>
                </label>
                {worktreeEnabled ? (
                  <div className="block space-y-1">
                    <span className="text-xs text-muted-foreground">
                      worktree 分支（可选）
                    </span>
                    <Input
                      aria-label="worktree 分支（可选）"
                      value={worktreeBranch}
                      onChange={(event) =>
                        setWorktreeBranch(event.target.value)
                      }
                      placeholder="留空自动生成 local-cli/…"
                    />
                  </div>
                ) : null}
                <Button
                  type="submit"
                  disabled={creating || !cwd || !catalogReady}
                >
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
                sessions.map(({ session, running, queuedCount }) => {
                  const active = session.id === sessionId;
                  const inPane = layout.panes.some(
                    (pane) => pane.sessionId === session.id,
                  );
                  return (
                    <button
                      key={session.id}
                      type="button"
                      onClick={() => openSession(session.id)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "w-full rounded-lg border px-2.5 py-2 text-left transition-colors",
                        active
                          ? "border-primary/40 bg-accent"
                          : inPane
                            ? "border-border bg-card/60 hover:bg-accent/60"
                            : "border-transparent hover:bg-accent/60",
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {session.title || "新会话"}
                        </span>
                        {queuedCount > 0 ? (
                          <Badge tone="primary">排队 {queuedCount}</Badge>
                        ) : null}
                        <Badge tone={running ? "primary" : "muted"}>
                          {running
                            ? "运行中"
                            : LOCAL_CLI_AGENT_LABELS[session.agent]}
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

          <div
            data-testid="local-cli-pane-grid"
            data-pane-count={layout.panes.length}
            className={cn(
              "grid min-h-0 min-w-0 flex-1 overflow-hidden",
              columns === 1 ? "grid-cols-1" : "grid-cols-2",
              rows === 1 ? "grid-rows-1" : "grid-rows-2",
            )}
          >
            {layout.panes.map((pane) => (
              <LocalCliPane
                key={pane.id}
                api={api}
                paneId={pane.id}
                sessionId={pane.sessionId}
                focused={pane.id === layout.focusedPaneId}
                sessions={sessions}
                capabilityReport={capabilityReport}
                onFocus={() => focusPaneById(pane.id)}
                onClose={() => closePaneById(pane.id)}
                onSelectSession={(id) => selectSessionInPane(pane.id, id)}
                onSessionsChanged={refreshSessions}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
