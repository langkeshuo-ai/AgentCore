/**
 * 桌面本地 CLI 自动化（定时 / 计划任务）与会话互联（会话之间任务派发与结果回传）IPC 契约。
 *
 * - 自动化：cron 计划任务（提示词或命令），落盘触发记录与执行结果；提示词任务的结果
 *   回到本地 CLI 会话（fresh 新建 / shared 复用 / pinned 指定会话）。
 * - 会话互联：把一段任务派发给另一个本地 CLI 会话，目标完成后把结果回传到来源会话。
 *
 * 仅桌面 Electron 外壳暴露；由主进程持有调度器与任务状态。
 */
import type { LocalCliAgent } from "./local-cli-contract";

export const LOCAL_CLI_SCHEDULE_KINDS = ["prompt", "command"] as const;
export type LocalCliScheduleKind = (typeof LOCAL_CLI_SCHEDULE_KINDS)[number];

export const LOCAL_CLI_SCHEDULE_REUSE_MODES = [
  "fresh",
  "shared",
  "pinned",
] as const;
export type LocalCliScheduleReuseMode =
  (typeof LOCAL_CLI_SCHEDULE_REUSE_MODES)[number];

export const LOCAL_CLI_SCHEDULE_RUN_STATUSES = [
  "running",
  "completed",
  "failed",
  "stopped",
] as const;
export type LocalCliScheduleRunStatus =
  (typeof LOCAL_CLI_SCHEDULE_RUN_STATUSES)[number];

export const LOCAL_CLI_TASK_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "stopped",
] as const;
export type LocalCliTaskStatus = (typeof LOCAL_CLI_TASK_STATUSES)[number];

/** 一次自动化触发 / 执行记录。 */
export interface LocalCliScheduleRun {
  id: string;
  /** 触发时间（ISO）。 */
  at: string;
  trigger: "schedule" | "manual";
  /** 触发原因（手动运行的说明 / 定时触发说明）。 */
  note?: string;
  status: LocalCliScheduleRunStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  /** 提示词任务最终落到的本地会话与轮次。 */
  sessionId?: string;
  turnId?: string;
  /** 提示词任务实际使用的 agent / model / effort（fallback 后为实际尝试通过的一组）。 */
  agent?: LocalCliAgent;
  model?: string;
  effort?: string;
  /** 命令任务退出码与输出尾部。 */
  exitCode?: number;
  output?: string;
  /** 提示词任务的回复摘要（截断）。 */
  result?: string;
  error?: string;
}

/** 一条自动化（cron 计划任务）。 */
export interface LocalCliSchedule {
  id: string;
  name: string;
  title: string;
  kind: LocalCliScheduleKind;
  cron: string;
  /** 工作区；command 可为空（空时在主目录运行）。prompt 必填。 */
  cwd?: string;
  prompt?: string;
  command?: string;
  agent?: LocalCliAgent;
  model?: string;
  effort?: string;
  /** fallback 列表：`agent[:model][@effort]`。 */
  fallback?: string[];
  once: boolean;
  /** 提示词任务的目标会话策略。 */
  reuseSession: LocalCliScheduleReuseMode;
  /** pinned 时绑定的本地会话 ID。 */
  sessionKey?: string;
  /** shared 策略复用的本地会话 ID（首次运行后由宿主写入）。 */
  sharedSessionId?: string;
  enabled: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  /** 下次触发时间（ISO）；停用 / 归档 / once 已触发后为 null。 */
  nextRunAt?: string | null;
  lastRunAt?: string;
  /** 最近触发记录，新的在前（最多保留 30 条）。 */
  runs: LocalCliScheduleRun[];
}

export interface LocalCliScheduleCreateInput {
  name: string;
  title?: string;
  kind?: LocalCliScheduleKind;
  cron: string;
  cwd?: string;
  prompt?: string;
  command?: string;
  agent?: LocalCliAgent;
  model?: string;
  effort?: string;
  fallback?: string[];
  once?: boolean;
  reuseSession?: LocalCliScheduleReuseMode;
  sessionKey?: string;
  enabled?: boolean;
}

/** 更新自动化：只给要改的字段；null 表示清空可选字段。 */
export interface LocalCliSchedulePatch {
  name?: string;
  title?: string;
  kind?: LocalCliScheduleKind;
  cron?: string;
  cwd?: string | null;
  prompt?: string;
  command?: string;
  agent?: LocalCliAgent;
  model?: string | null;
  effort?: string | null;
  fallback?: string[] | null;
  once?: boolean;
  reuseSession?: LocalCliScheduleReuseMode;
  sessionKey?: string | null;
  enabled?: boolean;
}

export interface LocalCliScheduleStatePatch {
  enabled?: boolean;
  archived?: boolean;
}

/** 会话互联的一条任务派发记录。 */
export interface LocalCliTask {
  id: string;
  fromSessionId: string;
  toSessionId: string;
  prompt: string;
  status: LocalCliTaskStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  turnId: string;
  queueId: string;
  /** 目标会话的回复摘要（截断）。 */
  result?: string;
  error?: string;
  /** 是否把结果回传到来源会话。 */
  deliverResult: boolean;
  delivered: boolean;
  /** 回传到来源会话时生成的那一轮 turnId。 */
  deliveryTurnId?: string;
  deliveryError?: string;
}

export interface LocalCliDispatchTaskInput {
  fromSessionId: string;
  toSessionId: string;
  prompt: string;
  /** 默认 true：目标完成后把结果作为一轮消息回传到来源会话。 */
  deliverResult?: boolean;
}

export const LOCAL_CLI_AUTOMATION_CHANNELS = {
  listSchedules: "localCliAutomation:listSchedules",
  createSchedule: "localCliAutomation:createSchedule",
  updateSchedule: "localCliAutomation:updateSchedule",
  deleteSchedule: "localCliAutomation:deleteSchedule",
  setScheduleState: "localCliAutomation:setScheduleState",
  runScheduleNow: "localCliAutomation:runScheduleNow",
  dispatchTask: "localCliAutomation:dispatchTask",
  listTasks: "localCliAutomation:listTasks",
  scheduleChanged: "localCliAutomation:scheduleChanged",
  taskChanged: "localCliAutomation:taskChanged",
} as const;

export const LOCAL_CLI_AUTOMATION_NOTE =
  "自动化为桌面主进程持有的本地计划任务：按 5 段 cron 在本机触发，提示词任务把结果写回本地 CLI 会话，命令任务执行 shell 命令并记录输出尾部；应用退出期间不会补跑错过的触发。会话互联把任务派发给另一个本地会话，完成后默认把结果回传到来源会话。";

export const LOCAL_CLI_TASK_DELIVERY_HEADER = "【会话任务结果回传】";

/** 会话引用的规范文本（可复制到任务说明或对话里）。 */
export function formatLocalCliSessionReference(sessionId: string): string {
  return `local-cli://session/${sessionId}`;
}

/** 暴露在 `window.localCliAutomationApi` 上的 renderer 端 API 面。 */
export interface LocalCliAutomationApi {
  listSchedules(): Promise<LocalCliSchedule[]>;
  createSchedule(input: LocalCliScheduleCreateInput): Promise<LocalCliSchedule>;
  updateSchedule(
    id: string,
    patch: LocalCliSchedulePatch,
  ): Promise<LocalCliSchedule>;
  deleteSchedule(id: string): Promise<{ id: string }>;
  setScheduleState(
    id: string,
    patch: LocalCliScheduleStatePatch,
  ): Promise<LocalCliSchedule>;
  /** 立即触发一次（忽略时钟），等待执行结束并返回最终运行记录。 */
  runScheduleNow(id: string, note?: string): Promise<LocalCliScheduleRun>;
  /** 派发任务到目标会话；立即返回任务记录，结果通过 taskChanged 广播。 */
  dispatchTask(input: LocalCliDispatchTaskInput): Promise<LocalCliTask>;
  listTasks(sessionId?: string): Promise<LocalCliTask[]>;
  /** 订阅自动化列表变更；返回取消订阅函数。 */
  onSchedule(cb: (schedules: LocalCliSchedule[]) => void): () => void;
  /** 订阅单条任务变更；返回取消订阅函数。 */
  onTask(cb: (task: LocalCliTask) => void): () => void;
}
