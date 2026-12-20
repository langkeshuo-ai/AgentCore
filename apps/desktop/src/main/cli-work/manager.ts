/**
 * 本地 CLI 工作层内核（桌面主进程）：事项、助手角色与调度。
 *
 * - 事项：`T-n` 递增编号，状态 `open -> in_progress -> archived`，负责人可改，
 *   归档必须带原因；进度由名下任务的终态汇总。
 * - 助手：可配置的职责、CLI 类型/模型/推理强度、默认工作区、启用状态与可派发范围
 *   （`dispatchTo`：作为协调者时允许派活的助手 id 列表）。
 * - 调度：派活先创建本地 CLI 会话，再记录任务并发送 brief；订阅会话事件流，
 *   按 `message_start` / `message_end` 更新任务状态（queued -> running ->
 *   completed / failed / stopped），广播变更供界面刷新。
 */
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  LOCAL_CLI_AGENTS,
  type LocalCliAgent,
  type LocalCliCreateSessionInput,
  type LocalCliEventRecord,
  type LocalCliSendTurnResult,
  type LocalCliSessionView,
} from "@shared/local-cli-contract";
import {
  LOCAL_WORK_ARCHIVE_REASONS,
  type LocalWorkArchiveReason,
  type LocalWorkAssistant,
  type LocalWorkChange,
  type LocalWorkCreateItemInput,
  type LocalWorkDispatchInput,
  type LocalWorkDispatchResult,
  type LocalWorkEffort,
  type LocalWorkItem,
  type LocalWorkItemDetail,
  type LocalWorkItemProgress,
  type LocalWorkItemView,
  type LocalWorkSaveAssistantInput,
  type LocalWorkTask,
  type LocalWorkTaskStatus,
  type LocalWorkUpdateItemInput,
} from "@shared/local-work-contract";
import { MagpieError, isValidModelId } from "../magpie-discovery";
import {
  type LocalWorkState,
  LocalWorkStore,
  isSafeAssistantId,
  isSafeWorkItemId,
} from "./store";

export interface WorkSessionAdapter {
  create(input: LocalCliCreateSessionInput): Promise<LocalCliSessionView>;
  send(sessionId: string, prompt: string): Promise<LocalCliSendTurnResult>;
  /** 按 Magpie 当前目录校验助手的模型/档位；缺省时跳过（仅测试替身）。 */
  validateSelection?(
    agent: LocalCliAgent,
    model?: string | null,
    effort?: string | null,
  ): Promise<unknown> | unknown;
}

export interface WorkEventSource {
  subscribe(listener: (record: LocalCliEventRecord) => void): () => void;
}

export interface CliWorkManagerOptions {
  /** `<userData>/cli-sessions` 之类根目录；storePath 默认 `<rootDir>/work.json`。 */
  rootDir: string;
  storePath?: string;
  sessions: WorkSessionAdapter;
  events: WorkEventSource;
  now?: () => Date;
  validateWorkspace?: (cwd: string) => Promise<void> | void;
}

const MAX_TITLE_CHARS = 120;
const MAX_NOTES_CHARS = 4000;
const MAX_OWNER_CHARS = 80;
const MAX_BRIEF_CHARS = 32_000;
const MAX_JOB_CHARS = 2000;
const effortSyntax = /^[a-z][a-z0-9_-]{0,31}$/;
const ARCHIVE_REASONS: readonly LocalWorkArchiveReason[] =
  LOCAL_WORK_ARCHIVE_REASONS;

function trimString(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${name} must not be empty`);
  if (trimmed.length > max) throw new Error(`${name} is too long`);
  return trimmed;
}

function optionalText(value: unknown, name: string, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new Error(`${name} is too long`);
  return trimmed;
}

function optionalOwner(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("Invalid owner");
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_OWNER_CHARS) throw new Error("owner is too long");
  return trimmed;
}

function validateModel(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    throw new MagpieError("model_required");
  }
  if (typeof value !== "string" || !isValidModelId(value)) {
    throw new Error("Invalid model");
  }
  return value;
}

function validateEffort(value: unknown): LocalWorkEffort | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !effortSyntax.test(value)) {
    throw new Error("Invalid effort");
  }
  return value;
}

function itemNumber(id: string): number {
  return Number(id.slice(2));
}

async function defaultValidateWorkspace(cwd: string): Promise<void> {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) {
    throw new Error("工作区必须是绝对路径");
  }
  const resolved = resolve(cwd);
  if (dirname(resolved) === resolved) {
    throw new Error("工作区不能是磁盘根目录");
  }
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new Error("工作区必须是目录");
}

export function progressOf(
  tasks: readonly LocalWorkTask[],
  items: readonly LocalWorkItem[] = [],
  itemId?: string,
): LocalWorkItemProgress {
  const relevant = itemId
    ? tasks.filter((task) => task.itemId === itemId)
    : tasks;
  const activeTasks = relevant.filter(
    (task) => task.status === "queued" || task.status === "running",
  ).length;
  const completedTasks = relevant.filter(
    (task) => task.status === "completed",
  ).length;
  const failedTasks = relevant.filter(
    (task) => task.status === "failed",
  ).length;
  const stoppedTasks = relevant.filter(
    (task) => task.status === "stopped",
  ).length;
  const totalTasks = relevant.length;
  const latestActivityAt =
    relevant
      .map((task) => task.updatedAt)
      .sort()
      .at(-1) ??
    (itemId
      ? (items.find((item) => item.id === itemId)?.updatedAt ?? null)
      : null);
  return {
    totalTasks,
    activeTasks,
    completedTasks,
    failedTasks,
    stoppedTasks,
    percent:
      totalTasks === 0 ? 0 : Math.round((completedTasks / totalTasks) * 100),
    latestActivityAt,
  };
}

function viewOf(state: LocalWorkState, item: LocalWorkItem): LocalWorkItemView {
  return {
    item: { ...item },
    progress: progressOf(state.tasks, state.items, item.id),
  };
}

function sortItems(items: readonly LocalWorkItem[]): LocalWorkItem[] {
  return items.slice().sort((a, b) => itemNumber(b.id) - itemNumber(a.id));
}

function copyTask(task: LocalWorkTask): LocalWorkTask {
  return { ...task };
}

function copyAssistant(assistant: LocalWorkAssistant): LocalWorkAssistant {
  return { ...assistant, dispatchTo: [...assistant.dispatchTo] };
}

function taskStatusFromFinishReason(reason: string): LocalWorkTaskStatus {
  if (reason === "end_turn") return "completed";
  if (reason === "cancelled" || reason === "interrupted") return "stopped";
  return "failed";
}

export class CliWorkManager {
  readonly store: LocalWorkStore;
  private readonly now: () => Date;
  private readonly validateWorkspace: (cwd: string) => Promise<void> | void;
  private readonly changeListeners = new Set<
    (change: LocalWorkChange) => void
  >();
  private readonly unsubscribeEvents: () => void;
  private eventChain: Promise<void> = Promise.resolve();

  constructor(private readonly options: CliWorkManagerOptions) {
    this.store = new LocalWorkStore(
      options.storePath ?? join(options.rootDir, "work.json"),
    );
    this.now = options.now ?? (() => new Date());
    this.validateWorkspace =
      options.validateWorkspace ?? defaultValidateWorkspace;
    this.unsubscribeEvents = options.events.subscribe((record) => {
      if (
        record.type !== "message_start" &&
        record.type !== "message_end" &&
        record.type !== "error"
      ) {
        return;
      }
      this.eventChain = this.eventChain
        .then(() => this.applySessionEvent(record))
        .catch((err) => {
          console.error("[local-work] failed to apply session event", err);
        });
    });
  }

  /** 等待已收到的事件全部写入存储（测试与验证脚本使用）。 */
  async settle(): Promise<void> {
    await this.eventChain;
  }

  subscribe(listener: (change: LocalWorkChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  dispose(): void {
    this.unsubscribeEvents();
  }

  private emit(change: LocalWorkChange): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener(change);
      } catch (err) {
        console.error("[local-work] change listener failed", err);
      }
    }
  }

  // ---------------------------------------------------------------- 事项

  async listItems(): Promise<LocalWorkItemView[]> {
    return this.store.read((state) =>
      sortItems(state.items).map((item) => viewOf(state, item)),
    );
  }

  async createItem(
    input: LocalWorkCreateItemInput,
  ): Promise<LocalWorkItemView> {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid item input");
    }
    const title = trimString(input.title, "title", MAX_TITLE_CHARS);
    const notes = optionalText(input.notes, "notes", MAX_NOTES_CHARS);
    const owner = optionalOwner(input.owner);
    const timestamp = this.now().toISOString();
    const view = await this.store.mutateState((state) => {
      const id = `T-${state.nextItemNumber}`;
      state.nextItemNumber += 1;
      const item: LocalWorkItem = {
        id,
        title,
        notes,
        status: "open",
        owner,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      state.items.push(item);
      return viewOf(state, item);
    });
    this.emit({ kind: "items", itemId: view.item.id });
    return view;
  }

  async getItem(itemId: string): Promise<LocalWorkItemDetail> {
    if (!isSafeWorkItemId(itemId)) throw new Error("Invalid itemId");
    const detail = await this.store.read((state) => {
      const item = state.items.find((entry) => entry.id === itemId);
      if (!item) throw new Error("事项不存在");
      const tasks = state.tasks
        .filter((task) => task.itemId === itemId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(copyTask);
      return { ...viewOf(state, item), tasks };
    });
    return detail;
  }

  async updateItem(
    itemId: string,
    patch: LocalWorkUpdateItemInput,
  ): Promise<LocalWorkItemView> {
    if (!isSafeWorkItemId(itemId)) throw new Error("Invalid itemId");
    if (!patch || typeof patch !== "object") {
      throw new Error("Invalid item patch");
    }
    const nextTitle =
      patch.title === undefined
        ? undefined
        : trimString(patch.title, "title", MAX_TITLE_CHARS);
    const nextNotes =
      patch.notes === undefined
        ? undefined
        : optionalText(patch.notes, "notes", MAX_NOTES_CHARS);
    const hasOwner = Object.prototype.hasOwnProperty.call(patch, "owner");
    const nextOwner = hasOwner ? optionalOwner(patch.owner) : undefined;
    const timestamp = this.now().toISOString();
    const view = await this.store.mutateState((state) => {
      const item = state.items.find((entry) => entry.id === itemId);
      if (!item) throw new Error("事项不存在");
      if (nextTitle !== undefined) item.title = nextTitle;
      if (nextNotes !== undefined) item.notes = nextNotes;
      if (hasOwner) item.owner = nextOwner ?? null;
      item.updatedAt = timestamp;
      return viewOf(state, item);
    });
    this.emit({ kind: "items", itemId });
    return view;
  }

  async archiveItem(
    itemId: string,
    reason: LocalWorkArchiveReason,
    note?: string,
  ): Promise<LocalWorkItemView> {
    if (!isSafeWorkItemId(itemId)) throw new Error("Invalid itemId");
    if (
      typeof reason !== "string" ||
      !ARCHIVE_REASONS.includes(reason as LocalWorkArchiveReason)
    ) {
      throw new Error("Invalid archive reason");
    }
    const archiveReason = reason as LocalWorkArchiveReason;
    const archiveNote = optionalText(note, "note", MAX_NOTES_CHARS);
    if (archiveReason === "skip" && !archiveNote) {
      throw new Error("skip 归档必须填写原因");
    }
    const timestamp = this.now().toISOString();
    const view = await this.store.mutateState((state) => {
      const item = state.items.find((entry) => entry.id === itemId);
      if (!item) throw new Error("事项不存在");
      if (item.status === "archived") throw new Error("事项已归档");
      item.status = "archived";
      item.archiveReason = archiveReason;
      if (archiveNote) item.archiveNote = archiveNote;
      else item.archiveNote = undefined;
      item.archivedAt = timestamp;
      item.updatedAt = timestamp;
      return viewOf(state, item);
    });
    this.emit({ kind: "items", itemId });
    return view;
  }

  async reopenItem(itemId: string): Promise<LocalWorkItemView> {
    if (!isSafeWorkItemId(itemId)) throw new Error("Invalid itemId");
    const timestamp = this.now().toISOString();
    const view = await this.store.mutateState((state) => {
      const item = state.items.find((entry) => entry.id === itemId);
      if (!item) throw new Error("事项不存在");
      if (item.status !== "archived") throw new Error("事项尚未归档");
      const active = state.tasks.some(
        (task) =>
          task.itemId === itemId &&
          (task.status === "queued" || task.status === "running"),
      );
      item.status = active ? "in_progress" : "open";
      item.archiveReason = undefined;
      item.archiveNote = undefined;
      item.archivedAt = undefined;
      item.updatedAt = timestamp;
      return viewOf(state, item);
    });
    this.emit({ kind: "items", itemId });
    return view;
  }

  // ---------------------------------------------------------------- 助手

  async listAssistants(): Promise<LocalWorkAssistant[]> {
    return this.store.read((state) =>
      state.assistants
        .slice()
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(copyAssistant),
    );
  }

  async saveAssistant(
    input: LocalWorkSaveAssistantInput,
  ): Promise<LocalWorkAssistant> {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid assistant input");
    }
    const id = input.id;
    if (!isSafeAssistantId(id)) {
      throw new Error(
        "助手 id 只能由小写字母、数字、- 和 _ 组成（1–40 位，字母或数字开头）",
      );
    }
    const name = trimString(input.name, "name", 80);
    const job = trimString(input.job, "job", MAX_JOB_CHARS);
    if (
      typeof input.agent !== "string" ||
      !LOCAL_CLI_AGENTS.includes(input.agent as LocalCliAgent)
    ) {
      throw new Error("Unsupported CLI agent");
    }
    const agent = input.agent as LocalCliAgent;
    const model = validateModel(input.model);
    const effort = validateEffort(input.effort);
    let workdir: string | undefined;
    if (input.workdir !== undefined && input.workdir !== "") {
      if (typeof input.workdir !== "string") throw new Error("Invalid workdir");
      if (!isAbsolute(input.workdir)) throw new Error("工作区必须是绝对路径");
      workdir = resolve(input.workdir);
      await this.validateWorkspace(workdir);
    }
    await this.options.sessions.validateSelection?.(agent, model, effort);
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new Error("Invalid enabled");
    }
    let dispatchTo: string[] = [];
    if (input.dispatchTo !== undefined) {
      if (!Array.isArray(input.dispatchTo)) {
        throw new Error("Invalid dispatchTo");
      }
      const seen = new Set<string>();
      for (const target of input.dispatchTo) {
        if (!isSafeAssistantId(target)) {
          throw new Error("Invalid dispatchTo target");
        }
        if (target === id) {
          throw new Error("可派发范围不能包含助手自身");
        }
        seen.add(target);
      }
      dispatchTo = [...seen];
    }
    const timestamp = this.now().toISOString();
    const saved = await this.store.mutateState((state) => {
      for (const target of dispatchTo) {
        if (!state.assistants.some((entry) => entry.id === target)) {
          throw new Error(`可派发对象不存在：${target}`);
        }
      }
      const existing = state.assistants.find((entry) => entry.id === id);
      if (existing) {
        existing.name = name;
        existing.job = job;
        existing.agent = agent;
        existing.model = model;
        if (effort) existing.effort = effort;
        else existing.effort = undefined;
        if (workdir) existing.workdir = workdir;
        else existing.workdir = undefined;
        existing.enabled = input.enabled ?? existing.enabled;
        if (input.dispatchTo !== undefined) existing.dispatchTo = dispatchTo;
        existing.updatedAt = timestamp;
        return copyAssistant(existing);
      }
      const created: LocalWorkAssistant = {
        id,
        name,
        job,
        agent,
        model,
        ...(effort ? { effort } : {}),
        ...(workdir ? { workdir } : {}),
        enabled: input.enabled ?? true,
        dispatchTo,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      state.assistants.push(created);
      return copyAssistant(created);
    });
    this.emit({ kind: "assistants", assistantId: saved.id });
    return saved;
  }

  async removeAssistant(assistantId: string): Promise<{ removed: boolean }> {
    if (!isSafeAssistantId(assistantId)) {
      throw new Error("Invalid assistantId");
    }
    const removed = await this.store.mutateState((state) => {
      const index = state.assistants.findIndex(
        (entry) => entry.id === assistantId,
      );
      if (index < 0) return false;
      state.assistants.splice(index, 1);
      for (const assistant of state.assistants) {
        if (assistant.dispatchTo.includes(assistantId)) {
          assistant.dispatchTo = assistant.dispatchTo.filter(
            (id) => id !== assistantId,
          );
        }
      }
      return true;
    });
    if (removed) this.emit({ kind: "assistants", assistantId });
    return { removed };
  }

  // ---------------------------------------------------------------- 任务与调度

  async listTasks(itemId?: string): Promise<LocalWorkTask[]> {
    if (itemId !== undefined && !isSafeWorkItemId(itemId)) {
      throw new Error("Invalid itemId");
    }
    return this.store.read((state) =>
      state.tasks
        .filter((task) => itemId === undefined || task.itemId === itemId)
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(copyTask),
    );
  }

  async dispatch(
    input: LocalWorkDispatchInput,
  ): Promise<LocalWorkDispatchResult> {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid dispatch input");
    }
    const title = trimString(input.title, "title", MAX_TITLE_CHARS);
    const brief = trimString(input.brief, "brief", MAX_BRIEF_CHARS);
    const notes = optionalText(input.notes, "notes", MAX_NOTES_CHARS);
    const assistantId = input.assistantId;
    if (!isSafeAssistantId(assistantId)) {
      throw new Error("Invalid assistantId");
    }
    const itemId = input.itemId;
    if (itemId !== undefined && !isSafeWorkItemId(itemId)) {
      throw new Error("Invalid itemId");
    }
    let coordinatorId: string | undefined;
    if (input.coordinatorId !== undefined && input.coordinatorId !== "") {
      if (!isSafeAssistantId(input.coordinatorId)) {
        throw new Error("Invalid coordinatorId");
      }
      coordinatorId = input.coordinatorId;
    }

    const snapshot = await this.store.read((state) => ({
      assistant: state.assistants.find((entry) => entry.id === assistantId),
      coordinator: coordinatorId
        ? state.assistants.find((entry) => entry.id === coordinatorId)
        : undefined,
      item: itemId
        ? state.items.find((entry) => entry.id === itemId)
        : undefined,
    }));
    const assistant = snapshot.assistant;
    if (!assistant) throw new Error("助手不存在");
    if (!assistant.enabled) throw new Error("助手已停用，不能派活");
    if (coordinatorId) {
      if (coordinatorId === assistantId) {
        throw new Error("协调者不能给自己派活，请选择其他助手");
      }
      const coordinator = snapshot.coordinator;
      if (!coordinator) throw new Error("协调者不存在");
      if (!coordinator.enabled) throw new Error("协调者已停用");
      if (!coordinator.dispatchTo.includes(assistantId)) {
        throw new Error(
          `超出协调者「${coordinator.name}」的可派发范围，不能派给助手「${assistant.name}」`,
        );
      }
    }
    if (itemId) {
      if (!snapshot.item) throw new Error("事项不存在");
      if (snapshot.item.status === "archived") {
        throw new Error("事项已归档，不能继续派活");
      }
    }
    let workdir: string;
    if (input.workdir !== undefined && input.workdir !== "") {
      if (typeof input.workdir !== "string") throw new Error("Invalid workdir");
      workdir = input.workdir;
    } else if (assistant.workdir) {
      workdir = assistant.workdir;
    } else {
      throw new Error("请先为助手设置默认工作区，或在派活时指定工作区");
    }
    if (!isAbsolute(workdir)) throw new Error("工作区必须是绝对路径");
    workdir = resolve(workdir);
    await this.validateWorkspace(workdir);
    await this.options.sessions.validateSelection?.(
      assistant.agent,
      assistant.model,
      assistant.effort,
    );

    const createdSession = await this.options.sessions.create({
      agent: assistant.agent,
      cwd: workdir,
      ...(assistant.model ? { model: assistant.model } : {}),
      ...(assistant.effort ? { effort: assistant.effort } : {}),
    });
    const sessionId = createdSession.session.id;
    const timestamp = this.now().toISOString();
    const taskId = randomUUID();

    await this.store.mutateState((state) => {
      let item: LocalWorkItem;
      if (itemId) {
        const existing = state.items.find((entry) => entry.id === itemId);
        if (!existing) throw new Error("事项不存在");
        if (existing.status === "open") {
          existing.status = "in_progress";
          existing.updatedAt = timestamp;
        }
        item = existing;
      } else {
        const newId = `T-${state.nextItemNumber}`;
        state.nextItemNumber += 1;
        item = {
          id: newId,
          title,
          notes,
          status: "in_progress",
          owner: "我",
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        state.items.push(item);
      }
      const task: LocalWorkTask = {
        id: taskId,
        itemId: item.id,
        title,
        brief,
        assistantId,
        ...(coordinatorId ? { coordinatorId } : {}),
        sessionId,
        turnId: "",
        status: "queued",
        agent: assistant.agent,
        ...(assistant.model ? { model: assistant.model } : {}),
        ...(assistant.effort ? { effort: assistant.effort } : {}),
        cwd: workdir,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      state.tasks.push(task);
      return { task: copyTask(task), item: viewOf(state, item) };
    });

    let sent: LocalCliSendTurnResult;
    try {
      sent = await this.options.sessions.send(sessionId, brief);
    } catch (err) {
      const message =
        err instanceof Error && err.message ? err.message : "派活发送失败";
      const failed = await this.store.mutateState((state) => {
        const task = state.tasks.find((entry) => entry.id === taskId);
        if (!task) return null;
        task.status = "failed";
        task.error = message;
        task.finishedAt = this.now().toISOString();
        task.updatedAt = task.finishedAt;
        const item = state.items.find((entry) => entry.id === task.itemId);
        return item ? viewOf(state, item) : null;
      });
      if (failed) this.emit({ kind: "tasks", itemId: failed.item.id, taskId });
      throw err;
    }

    const updated = await this.store.mutateState((state) => {
      const task = state.tasks.find((entry) => entry.id === taskId);
      if (!task) throw new Error("任务不存在");
      task.turnId = sent.turnId;
      task.updatedAt = this.now().toISOString();
      const item = state.items.find((entry) => entry.id === task.itemId);
      if (!item) throw new Error("事项不存在");
      return { task: copyTask(task), item: viewOf(state, item) };
    });
    this.emit({ kind: "tasks", itemId: updated.item.item.id, taskId });
    this.emit({ kind: "items", itemId: updated.item.item.id });
    return {
      task: updated.task,
      item: updated.item,
      sessionId,
      turnId: sent.turnId,
      queued: sent.queued,
    };
  }

  private async applySessionEvent(record: LocalCliEventRecord): Promise<void> {
    let changed: { itemId: string; taskId: string } | null = null;
    await this.store.mutateState((state) => {
      const task = state.tasks.find(
        (entry) =>
          entry.sessionId === record.session_id &&
          (entry.turnId === "" || entry.turnId === record.turn_id),
      );
      if (!task) return;
      if (record.type === "message_start") {
        if (task.status !== "queued") return;
        task.status = "running";
        task.startedAt = record.timestamp;
        task.updatedAt = record.timestamp;
        changed = { itemId: task.itemId, taskId: task.id };
        return;
      }
      if (record.type === "error") {
        task.error = record.payload.message;
        task.updatedAt = record.timestamp;
        changed = { itemId: task.itemId, taskId: task.id };
        return;
      }
      if (record.type === "message_end") {
        if (
          task.status === "completed" ||
          task.status === "failed" ||
          task.status === "stopped"
        ) {
          return;
        }
        const status = taskStatusFromFinishReason(record.payload.finish_reason);
        task.status = status;
        task.finishedAt = record.timestamp;
        task.updatedAt = record.timestamp;
        if (status === "failed" && !task.error) {
          task.error = "本地 CLI 轮次失败";
        }
        changed = { itemId: task.itemId, taskId: task.id };
      }
    });
    if (changed) {
      const { itemId, taskId } = changed as {
        itemId: string;
        taskId: string;
      };
      this.emit({ kind: "tasks", itemId, taskId });
      this.emit({ kind: "items", itemId });
    }
  }
}
