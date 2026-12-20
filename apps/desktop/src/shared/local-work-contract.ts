/**
 * 桌面本地 CLI 工作层 IPC 契约 —— 事项、助手角色与调度（主进程 / preload / renderer 共享）。
 *
 * 蓝本为本机 Mira 产品（事项页 / 助手配置 / 协调者派活）：
 * - 事项：可独立验收的成果事项，`T-n` 编号；状态 open(待评估) -> in_progress(进行中)
 *   -> archived(已归档)，带归档原因；负责人可变更。
 * - 助手：可配置的角色，记录职责、CLI 类型/模型/推理强度、默认工作区、启用状态，
 *   以及作为协调者时的可派发范围（dispatchTo，仅列出允许派活的助手 id）。
 * - 调度：派活为事项创建任务，并新建一个本地 CLI 会话执行；任务记录与会话/轮次绑定，
 *   状态随会话事件流转；事项进度由名下任务聚合得出。
 */
import type { LocalCliAgent } from "./local-cli-contract";

export const LOCAL_WORK_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type LocalWorkEffort = (typeof LOCAL_WORK_EFFORTS)[number];

export const LOCAL_WORK_ITEM_STATUSES = [
  "open",
  "in_progress",
  "archived",
] as const;

export type LocalWorkItemStatus = (typeof LOCAL_WORK_ITEM_STATUSES)[number];

export const LOCAL_WORK_ARCHIVE_REASONS = [
  "done",
  "dup",
  "declined",
  "answered",
  "returned",
  "invalid",
  "skip",
] as const;

export type LocalWorkArchiveReason =
  (typeof LOCAL_WORK_ARCHIVE_REASONS)[number];

export const LOCAL_WORK_TASK_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "stopped",
] as const;

export type LocalWorkTaskStatus = (typeof LOCAL_WORK_TASK_STATUSES)[number];

/** 一个可独立验收的成果事项。 */
export interface LocalWorkItem {
  /** 递增编号 `T-1`、`T-2`… */
  id: string;
  title: string;
  notes: string;
  status: LocalWorkItemStatus;
  /** 负责人；null 表示未认领。 */
  owner: string | null;
  archiveReason?: LocalWorkArchiveReason;
  archiveNote?: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

/** 事项名下任务的进度汇总。 */
export interface LocalWorkItemProgress {
  totalTasks: number;
  activeTasks: number;
  completedTasks: number;
  failedTasks: number;
  stoppedTasks: number;
  /** 已完成任务占总任务百分比（0–100），无任务为 0。 */
  percent: number;
  latestActivityAt: string | null;
}

export interface LocalWorkItemView {
  item: LocalWorkItem;
  progress: LocalWorkItemProgress;
}

/** 一次派活产生的任务记录，绑定到具体本地 CLI 会话与轮次。 */
export interface LocalWorkTask {
  id: string;
  itemId: string;
  title: string;
  brief: string;
  assistantId: string;
  coordinatorId?: string;
  sessionId: string;
  /** 会话中该任务对应的轮次 ID；创建初期可能为空，发送后写入。 */
  turnId: string;
  status: LocalWorkTaskStatus;
  agent: LocalCliAgent;
  model?: string;
  effort?: LocalWorkEffort;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

export interface LocalWorkItemDetail extends LocalWorkItemView {
  tasks: LocalWorkTask[];
}

/** 可配置助手。`dispatchTo` 是它作为协调者时可派活的助手 id 列表（可派发范围）。 */
export interface LocalWorkAssistant {
  id: string;
  name: string;
  /** 职责说明：这个助手负责什么。 */
  job: string;
  agent: LocalCliAgent;
  model?: string;
  effort?: LocalWorkEffort;
  /** 默认工作区（已授权本地目录绝对路径）；派活时可覆盖。 */
  workdir?: string;
  enabled: boolean;
  /** 可派发范围：该助手作为协调者可派活的助手 id。 */
  dispatchTo: string[];
  createdAt: string;
  updatedAt: string;
}

export interface LocalWorkCreateItemInput {
  title: string;
  notes?: string;
  owner?: string | null;
}

export interface LocalWorkUpdateItemInput {
  title?: string;
  notes?: string;
  /** `null` 清空负责人；省略保持原值。 */
  owner?: string | null;
}

export interface LocalWorkSaveAssistantInput {
  id: string;
  name: string;
  job: string;
  agent: LocalCliAgent;
  model?: string;
  effort?: LocalWorkEffort;
  workdir?: string;
  enabled?: boolean;
  dispatchTo?: string[];
}

export interface LocalWorkDispatchInput {
  /** 已有事项 id；省略时由 title / notes 新建事项。 */
  itemId?: string;
  title: string;
  notes?: string;
  brief: string;
  assistantId: string;
  coordinatorId?: string;
  /** 覆盖助手默认工作区。 */
  workdir?: string;
}

export interface LocalWorkDispatchResult {
  task: LocalWorkTask;
  item: LocalWorkItemView;
  sessionId: string;
  turnId: string;
  queued: boolean;
}

/** 工作层变更广播（`localWork:changed`），界面据此刷新。 */
export interface LocalWorkChange {
  kind: "items" | "assistants" | "tasks";
  itemId?: string;
  taskId?: string;
  assistantId?: string;
}

export const LOCAL_WORK_CHANNELS = {
  listItems: "localWork:listItems",
  createItem: "localWork:createItem",
  getItem: "localWork:getItem",
  updateItem: "localWork:updateItem",
  archiveItem: "localWork:archiveItem",
  reopenItem: "localWork:reopenItem",
  listAssistants: "localWork:listAssistants",
  saveAssistant: "localWork:saveAssistant",
  removeAssistant: "localWork:removeAssistant",
  listTasks: "localWork:listTasks",
  dispatch: "localWork:dispatch",
  changed: "localWork:changed",
} as const;

/** 暴露在 `window.localWorkApi` 上的 renderer 端 API 面。 */
export interface LocalWorkApi {
  listItems(): Promise<LocalWorkItemView[]>;
  createItem(input: LocalWorkCreateItemInput): Promise<LocalWorkItemView>;
  getItem(itemId: string): Promise<LocalWorkItemDetail>;
  updateItem(
    itemId: string,
    patch: LocalWorkUpdateItemInput,
  ): Promise<LocalWorkItemView>;
  archiveItem(
    itemId: string,
    reason: LocalWorkArchiveReason,
    note?: string,
  ): Promise<LocalWorkItemView>;
  reopenItem(itemId: string): Promise<LocalWorkItemView>;
  listAssistants(): Promise<LocalWorkAssistant[]>;
  saveAssistant(
    input: LocalWorkSaveAssistantInput,
  ): Promise<LocalWorkAssistant>;
  removeAssistant(assistantId: string): Promise<{ removed: boolean }>;
  listTasks(itemId?: string): Promise<LocalWorkTask[]>;
  dispatch(input: LocalWorkDispatchInput): Promise<LocalWorkDispatchResult>;
  onChanged(cb: (change: LocalWorkChange) => void): () => void;
}
