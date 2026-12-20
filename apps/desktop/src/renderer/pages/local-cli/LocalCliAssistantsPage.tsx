import {
  Badge,
  Button,
  EmptyHint,
  Input,
  Select,
  Textarea,
} from "@/components/ui";
import {
  assistantName,
  dispatchScopeSummary,
  formatWorkTime,
} from "@/lib/localWorkView";
import { cn } from "@/lib/utils";
import type { FsRoot } from "@shared/ipc-contract";
import {
  LOCAL_CLI_AGENTS,
  LOCAL_CLI_AGENT_LABELS,
  MAGPIE_MODEL_MESSAGES,
  type LocalCliAgent,
} from "@shared/local-cli-contract";
import type { LocalWorkAssistant } from "@shared/local-work-contract";
import { Plus, Users } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { LocalCliTabs } from "./LocalCliTabs";
import {
  MagpieModelSelect,
  MagpieStatusCard,
  isCatalogReady,
  isStaleModel,
  magpieEffortOptions,
  magpieSelectionError,
  useMagpieCatalog,
} from "./MagpieModelPicker";

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "助手操作失败";
}

interface AssistantFormState {
  id: string;
  name: string;
  job: string;
  agent: LocalCliAgent;
  model: string;
  effort: string;
  workdir: string;
  enabled: boolean;
  dispatchTo: string[];
}

function emptyForm(
  assistants: readonly LocalWorkAssistant[],
): AssistantFormState {
  const used = new Set(assistants.map((assistant) => assistant.id));
  let index = assistants.length + 1;
  while (used.has(`assistant-${index}`)) index += 1;
  return {
    id: `assistant-${index}`,
    name: "",
    job: "",
    agent: "claude",
    model: "",
    effort: "",
    workdir: "",
    enabled: true,
    dispatchTo: [],
  };
}

function formFrom(assistant: LocalWorkAssistant): AssistantFormState {
  return {
    id: assistant.id,
    name: assistant.name,
    job: assistant.job,
    agent: assistant.agent,
    model: assistant.model ?? "",
    effort: assistant.effort ?? "",
    workdir: assistant.workdir ?? "",
    enabled: assistant.enabled,
    dispatchTo: [...assistant.dispatchTo],
  };
}

export function LocalCliAssistantsPage() {
  const api = typeof window !== "undefined" ? window.localWorkApi : undefined;
  const localCliApi =
    typeof window !== "undefined" ? window.localCliApi : undefined;
  const fsApi = typeof window !== "undefined" ? window.fsApi : undefined;
  const magpie = useMagpieCatalog(localCliApi);
  const catalogReady = isCatalogReady(magpie.catalog);
  const catalogModels = magpie.catalog?.models ?? [];

  const [assistants, setAssistants] = useState<LocalWorkAssistant[]>([]);
  const [roots, setRoots] = useState<FsRoot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<AssistantFormState>(() => emptyForm([]));
  const [saving, setSaving] = useState(false);

  const loadAssistants = useCallback(async () => {
    if (!api) {
      setError("助手配置仅在桌面端可用。");
      return;
    }
    try {
      setAssistants(await api.listAssistants());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api]);

  useEffect(() => {
    void loadAssistants();
  }, [loadAssistants]);

  useEffect(() => {
    if (!api) return;
    return api.onChanged(() => void loadAssistants());
  }, [api, loadAssistants]);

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

  function startCreate() {
    setEditingId("__new__");
    setForm(emptyForm(assistants));
    setFormError(null);
    setNotice(null);
  }

  function startEdit(assistant: LocalWorkAssistant) {
    setEditingId(assistant.id);
    setForm(formFrom(assistant));
    setFormError(null);
    setNotice(null);
  }

  function updateForm<K extends keyof AssistantFormState>(
    key: K,
    value: AssistantFormState[K],
  ) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function changeAgent(agent: LocalCliAgent) {
    setForm((prev) => {
      const allowed = magpieEffortOptions(agent, catalogModels, prev.model);
      return {
        ...prev,
        agent,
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

  function toggleDispatchTarget(targetId: string, checked: boolean) {
    setForm((prev) => {
      const next = new Set(prev.dispatchTo);
      if (checked) next.add(targetId);
      else next.delete(targetId);
      return { ...prev, dispatchTo: [...next] };
    });
  }

  async function handleSave(event?: FormEvent) {
    event?.preventDefault();
    if (!api || saving) return;
    setFormError(null);
    setNotice(null);
    if (!form.id.trim() || !form.name.trim() || !form.job.trim()) {
      setFormError("请填写助手 ID、名称与职责");
      return;
    }
    const selectionError = magpieSelectionError(magpie.catalog, form.model);
    if (selectionError) {
      setFormError(selectionError);
      return;
    }
    setSaving(true);
    try {
      const saved = await api.saveAssistant({
        id: form.id.trim(),
        name: form.name.trim(),
        job: form.job.trim(),
        agent: form.agent,
        model: form.model.trim(),
        effort: form.effort || undefined,
        workdir: form.workdir,
        enabled: form.enabled,
        dispatchTo: form.dispatchTo,
      });
      setNotice(`已保存助手「${saved.name}」（${saved.id}）`);
      setEditingId(saved.id);
      setForm(formFrom(saved));
      void loadAssistants();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(assistant: LocalWorkAssistant) {
    if (!api) return;
    setError(null);
    try {
      await api.removeAssistant(assistant.id);
      if (editingId === assistant.id) {
        setEditingId(null);
        setForm(emptyForm(assistants));
      }
      setNotice(`已删除助手「${assistant.name}」`);
      void loadAssistants();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const dispatchTargets = assistants.filter(
    (assistant) => assistant.id !== form.id,
  );
  const effortOptions = magpieEffortOptions(
    form.agent,
    catalogModels,
    form.model,
  );

  if (!api) {
    return (
      <div className="flex h-full w-full flex-col">
        <EmptyHint
          title="助手配置仅在桌面端可用"
          hint="浏览器 / 手机端没有本地 CLI 工作区。"
          icon={<Users size={20} className="text-muted-foreground" />}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="local-cli-assistants-page"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">助手</h1>
          <p className="text-xs text-muted-foreground">
            可配置助手的职责、CLI / 模型 / 推理强度、默认工作区与可派发范围。
          </p>
        </div>
        <LocalCliTabs />
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            icon={<Plus size={14} />}
            onClick={startCreate}
            data-testid="assistant-new"
          >
            新建助手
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
      {notice ? (
        <output className="block border-b border-border bg-accent/50 px-4 py-2 text-xs text-muted-foreground">
          {notice}
        </output>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <section className="flex min-w-0 flex-1 flex-col overflow-y-auto p-4">
          {assistants.length === 0 ? (
            <EmptyHint
              title="还没有助手"
              hint="点击「新建助手」配置职责与可派发范围，然后就能在事项页派活。"
              icon={<Users size={18} className="text-muted-foreground" />}
            />
          ) : (
            <div className="space-y-2">
              {assistants.map((assistant) => (
                <div
                  key={assistant.id}
                  data-testid={`assistant-row-${assistant.id}`}
                  className={cn(
                    "rounded-xl border p-3",
                    editingId === assistant.id
                      ? "border-primary/40 bg-accent/60"
                      : "border-border bg-card",
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium">
                      {assistant.name}
                    </span>
                    <Badge tone="muted">{assistant.id}</Badge>
                    <Badge tone={assistant.enabled ? "success" : "muted"}>
                      {assistant.enabled ? "启用" : "停用"}
                    </Badge>
                    <div className="ml-auto flex items-center gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => startEdit(assistant)}
                        data-testid={`assistant-edit-${assistant.id}`}
                      >
                        编辑
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => void handleDelete(assistant)}
                        data-testid={`assistant-delete-${assistant.id}`}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                    {assistant.job}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{LOCAL_CLI_AGENT_LABELS[assistant.agent]}</span>
                    {assistant.model ? (
                      <span>模型：{assistant.model}</span>
                    ) : null}
                    {assistant.effort ? (
                      <span>推理强度：{assistant.effort}</span>
                    ) : null}
                    <span>工作区：{assistant.workdir ?? "未指定"}</span>
                    <span>{dispatchScopeSummary(assistants, assistant)}</span>
                    <span>更新于 {formatWorkTime(assistant.updatedAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <aside className="flex w-[26rem] shrink-0 flex-col overflow-y-auto border-l border-border p-4">
          {editingId ? (
            <form
              onSubmit={handleSave}
              data-testid="assistant-form"
              className="space-y-3"
            >
              <div className="text-sm font-medium">
                {editingId === "__new__" ? "新建助手" : "编辑助手"}
              </div>
              <MagpieStatusCard controller={magpie} />
              <div className="block space-y-1 text-xs text-muted-foreground">
                <span>助手 ID（小写字母、数字、-、_）</span>
                <Input
                  aria-label="助手 ID"
                  value={form.id}
                  disabled={editingId !== "__new__"}
                  onChange={(event) => updateForm("id", event.target.value)}
                  placeholder="assistant-1"
                />
              </div>
              <div className="block space-y-1 text-xs text-muted-foreground">
                <span>名称</span>
                <Input
                  aria-label="助手名称"
                  value={form.name}
                  onChange={(event) => updateForm("name", event.target.value)}
                  placeholder="例如：产品研发"
                />
              </div>
              <div className="block space-y-1 text-xs text-muted-foreground">
                <span>职责</span>
                <Textarea
                  aria-label="助手职责"
                  rows={3}
                  value={form.job}
                  onChange={(event) => updateForm("job", event.target.value)}
                  placeholder="这个助手负责什么、什么时候派给它"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="block space-y-1 text-xs text-muted-foreground">
                  <span>CLI 类型</span>
                  <Select
                    aria-label="CLI 类型"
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
                <div className="block space-y-1 text-xs text-muted-foreground">
                  <span>推理强度（可选）</span>
                  <Select
                    aria-label="推理强度（可选）"
                    data-testid="assistant-effort"
                    value={form.effort}
                    disabled={!catalogReady || effortOptions.length === 0}
                    onChange={(event) =>
                      updateForm("effort", event.target.value)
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
              </div>
              <div className="block space-y-1 text-xs text-muted-foreground">
                <span>模型（Magpie 当前目录）</span>
                <MagpieModelSelect
                  ariaLabel="模型"
                  testId="assistant-model"
                  models={catalogModels}
                  value={form.model}
                  disabled={!catalogReady}
                  onChange={changeModel}
                />
                {catalogReady && isStaleModel(catalogModels, form.model) ? (
                  <p
                    data-testid="assistant-model-stale"
                    className="text-destructive"
                  >
                    {MAGPIE_MODEL_MESSAGES.missing}
                  </p>
                ) : null}
              </div>
              <div className="block space-y-1 text-xs text-muted-foreground">
                <span>默认工作区</span>
                <Select
                  aria-label="默认工作区"
                  value={form.workdir}
                  onChange={(event) =>
                    updateForm("workdir", event.target.value)
                  }
                >
                  <option value="">未指定（派活时必须选择）</option>
                  {roots.map((root) => (
                    <option key={root.id} value={root.absPath ?? ""}>
                      {root.name} — {root.absPath}
                    </option>
                  ))}
                </Select>
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  aria-label="启用助手"
                  checked={form.enabled}
                  onChange={(event) =>
                    updateForm("enabled", event.target.checked)
                  }
                />
                <span>启用（停用后不能被派活或作为协调者）</span>
              </label>
              <fieldset className="space-y-1.5 rounded-xl border border-border bg-card p-3">
                <legend className="px-1 text-xs font-medium">可派发范围</legend>
                <p className="text-xs text-muted-foreground">
                  作为协调者时，可以把工作派给下面勾选的助手。
                </p>
                {dispatchTargets.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    还没有其他助手可选。
                  </p>
                ) : (
                  dispatchTargets.map((assistant) => (
                    <label
                      key={assistant.id}
                      className="flex items-center gap-2 text-xs"
                    >
                      <input
                        type="checkbox"
                        aria-label={`可派发给 ${assistant.name}`}
                        data-testid={`assistant-dispatch-to-${assistant.id}`}
                        checked={form.dispatchTo.includes(assistant.id)}
                        onChange={(event) =>
                          toggleDispatchTarget(
                            assistant.id,
                            event.target.checked,
                          )
                        }
                      />
                      <span>
                        {assistantName(assistants, assistant.id)}
                        {assistant.enabled ? "" : "（已停用）"}
                      </span>
                    </label>
                  ))
                )}
              </fieldset>
              {formError ? (
                <div
                  role="alert"
                  data-testid="assistant-error"
                  className="text-xs text-destructive"
                >
                  {formError}
                </div>
              ) : null}
              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  disabled={saving || !catalogReady}
                  data-testid="assistant-save"
                >
                  {saving ? "保存中…" : "保存助手"}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setEditingId(null);
                    setFormError(null);
                  }}
                >
                  取消
                </Button>
              </div>
            </form>
          ) : (
            <EmptyHint
              title="配置助手"
              hint="选择左侧助手编辑，或点击「新建助手」配置职责与可派发范围。"
              icon={<Users size={18} className="text-muted-foreground" />}
            />
          )}
        </aside>
      </div>
    </div>
  );
}
