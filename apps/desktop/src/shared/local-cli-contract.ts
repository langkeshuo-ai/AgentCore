/**
 * 桌面本地 CLI 会话 IPC 契约 —— 主进程 / preload / renderer 三端共享。
 *
 * 本地 CLI 会话由桌面主进程持有：`cli-adapters` 启动本机 Claude Code / Codex，
 * 宿主按工作区、CLI 类型和原生会话 UUID 绑定一个本地会话（`~userData/cli-sessions/`
 * 下的普通文件），同一会话的轮次串行消费，流式事件落 JSONL 并按 SSE 事件形状分发。
 *
 * 仅桌面 Electron 外壳暴露；浏览器 / 手机运行时没有本地 CLI。
 */
import type {
  ContentDeltaPayload,
  ErrorPayload,
  MessageEndPayload,
  MessageStartPayload,
  ToolUseEndPayload,
  ToolUseStartPayload,
} from "@agentcore/contract-types";

export type LocalCliAgent = "claude" | "codex";

export const LOCAL_CLI_AGENTS: readonly LocalCliAgent[] = ["claude", "codex"];

export const LOCAL_CLI_AGENT_LABELS: Record<LocalCliAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

export type LocalCliCapabilityName =
  | "steer"
  | "interact"
  | "resume"
  | "fork"
  | "rewind"
  | "importHistory"
  | "contextBreakdown";

export type LocalCliCapabilities = Record<LocalCliCapabilityName, boolean>;

/** 一轮的终态（与 `LocalCliSessionMeta.lastStatus` 对应）。 */
export type LocalCliTurnStatus = "completed" | "failed" | "stopped";

/** 会话待发队列条目的状态。 */
export type LocalCliQueueEntryStatus =
  | "queued"
  | "sending"
  | "completed"
  | "failed"
  | "cancelled";

/** 发送模式：排队（send）/ 引导（steer，当前 CLI 不支持时降级排队）/ 插队（jump，打断当前轮立即执行）。 */
export type LocalCliSendMode = "send" | "steer" | "jump";

/** 一条进入会话待发队列的消息（运行中追加的消息排到下一轮）。 */
export interface LocalCliQueueEntry {
  id: string;
  sessionId: string;
  prompt: string;
  status: LocalCliQueueEntryStatus;
  turnId: string;
  enqueuedAt: string;
  /** 入队时的发送模式；旧数据缺省按 send 处理。 */
  mode?: LocalCliSendMode;
  /** 入队时锁定的模型 / 推理强度，后续会话配置变化不影响该条目。 */
  model?: string;
  effort?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

/** 队列变更广播快照（`localCli:queue` 通道）。 */
export interface LocalCliQueueSnapshot {
  sessionId: string;
  entries: LocalCliQueueEntry[];
  /** 队列是否因用户暂停或上一轮失败 / 停止而暂停；暂停时不会自动发送下一条。 */
  paused?: boolean;
  pauseReason?: string;
}

/** 会话级受管 worktree 信息（会话 cwd 即此检出目录）。 */
export interface LocalCliWorktreeInfo {
  path: string;
  branch: string;
  /** 来源 git 仓库根目录。 */
  baseCwd: string;
  createdAt: string;
}

/** 受管 worktree 每轮结束后的代码快照（git 对象 + ref，不移动用户分支）。 */
export interface LocalCliSnapshotRef {
  turnId: string;
  commit: string;
  createdAt: string;
}

/** 新建会话时可选：在独立 git worktree 中运行。 */
export interface LocalCliWorktreeOption {
  enabled: boolean;
  /** 可选分支名；留空由宿主生成。 */
  branch?: string;
  /** 可选检出目录（绝对路径）；留空放在宿主默认 worktree 根目录下。 */
  path?: string;
}

/** rewind 范围：只恢复对话 / 只恢复代码 / 两者。 */
export type LocalCliRewindScope = "conversation" | "code" | "both";

/** 一个本地会话的持久元数据。`nativeSessionId` 为首轮 CLI 报告的原生会话 UUID。 */
export interface LocalCliSessionMeta {
  id: string;
  agent: LocalCliAgent;
  cwd: string;
  /** 可选；显式传给 CLI，覆盖原生配置里的默认模型。 */
  model?: string;
  /** 可选推理强度（Claude `--effort`，Codex `model_reasoning_effort`）。 */
  effort?: string;
  nativeSessionId?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  lastStatus: LocalCliTurnStatus | null;
  /** 受管 worktree（仅新建时选择 worktree 的会话拥有）。 */
  worktree?: LocalCliWorktreeInfo;
  /** 分叉来源会话与轮次。 */
  parentSessionId?: string;
  forkedFromTurnId?: string;
  rerunOfTurnId?: string;
  /** 分叉方式：native 走 CLI 原生 fork；reconstructed 由本地事件记录重建（降级）。 */
  forkMode?: "native" | "reconstructed";
  /** 待首轮发送时执行的原生 fork 源会话 UUID。 */
  nativeForkFrom?: string;
  /** 下一轮发送需要把已有本地记录作为文本上下文注入（重建分叉 / 对话回退后）。 */
  rebuildContext?: boolean;
  /** 受管 worktree 的轮次代码快照。 */
  snapshots?: LocalCliSnapshotRef[];
}

/** 列表 / 新建返回的会话视图：持久元数据 + 主进程运行态 + 能力位。 */
export interface LocalCliSessionView {
  session: LocalCliSessionMeta;
  running: boolean;
  /** 正在等待前一轮结束的队列条目数。 */
  queuedCount: number;
  capabilities: LocalCliCapabilities;
}

interface LocalCliEventEnvelope {
  /** 会话内单调递增序号（从 1 开始）。 */
  seq: number;
  /** 本地会话 ID（宿主补齐）。 */
  session_id: string;
  /** 本轮的本地轮次 ID，同时是 `message_start.message_id`。 */
  turn_id: string;
  /** ISO 时间戳（宿主补齐）。 */
  timestamp: string;
}

/**
 * 落 JSONL 并分发给渲染层的记录：事件名与 payload 复用 `@agentcore/contract-types`
 * 的现有 SSE 形状，外层补齐会话 / 轮次 / 序号 / 时间。
 */
export type LocalCliEventRecord = LocalCliEventEnvelope &
  (
    | { type: "message_start"; payload: MessageStartPayload }
    | { type: "content_delta"; payload: ContentDeltaPayload }
    | { type: "tool_use_start"; payload: ToolUseStartPayload }
    | { type: "tool_use_end"; payload: ToolUseEndPayload }
    | { type: "message_end"; payload: MessageEndPayload }
    | { type: "error"; payload: ErrorPayload }
  );

export type LocalCliEventType = LocalCliEventRecord["type"];

export interface LocalCliCreateSessionInput {
  agent: LocalCliAgent;
  /** 已授权工作区根的绝对路径（可信宿主校验）。 */
  cwd: string;
  model?: string;
  effort?: string;
  worktree?: LocalCliWorktreeOption;
}

export interface LocalCliSessionDetail {
  session: LocalCliSessionMeta;
  running: boolean;
  capabilities: LocalCliCapabilities;
  events: LocalCliEventRecord[];
  /** 当前会话的待发队列（含最近终态条目，供界面查看）。 */
  queue: LocalCliQueueEntry[];
  /** 队列暂停状态与原因（旧数据缺省为未暂停）。 */
  queuePaused?: boolean;
  queuePauseReason?: string;
}

export interface LocalCliCapabilityReport {
  agents: Record<LocalCliAgent, LocalCliCapabilities>;
  /** `interact` 尚未开放：给出当前可用的降级做法，不自动放行审批。 */
  interaction: {
    interact: false;
    fallback: string;
  };
  /** `steer` 实测未开放：轮次中追加的指令进入会话队列，下一轮发出。 */
  steering: {
    supported: boolean;
    fallback: string;
  };
  /** fork：优先用 CLI 原生 fork（最后一轮），任意轮次用事件记录重建并标注降级。 */
  forking: {
    supported: boolean;
    nativeByAgent: Record<LocalCliAgent, boolean>;
    fallback: string;
  };
  /** rewind：对话回退由宿主截断本地记录实现；代码回退仅作用于受管 worktree 快照。 */
  rewinding: {
    conversation: boolean;
    code: boolean;
    note: string;
  };
}

export const LOCAL_CLI_FORK_RECONSTRUCTED_NOTE =
  "该轮次不是会话的最后一轮，CLI 原生 fork 无法截断到任意回复；已由本地事件记录重建新会话（降级），下一轮会把已有对话作为文本上下文注入。";

export const LOCAL_CLI_FORK_NATIVE_NOTE =
  "已标记为 CLI 原生 fork（下一轮发送时由 CLI 复制原生历史并生成独立会话 ID）。";

export const LOCAL_CLI_REWIND_NOTE =
  "对话回退直接截断原会话的本地记录并解除原生会话绑定（下一轮以文本上下文重建，CLI 原生历史无法截断）；代码回退仅作用于本会话受管 worktree 的快照，执行前会把当前工作区改动备份到 git ref。";

export const LOCAL_CLI_INTERACT_FALLBACK =
  "当前本地 CLI 适配层未开放交互式提问/审批（interact 不可用）。需要审批或交互时，请在原生 Claude Code / Codex 客户端处理；工作台不会自动放行工具调用。";

export const LOCAL_CLI_STEER_FALLBACK =
  "当前本地 CLI 适配层未开放轮次中追加指令（steer）：运行中发送的消息会进入该会话队列，上一轮结束后按顺序发出。";

export const LOCAL_CLI_QUEUE_PAUSED_STOPPED =
  "上一轮已停止，队列已暂停；恢复队列后才会发送剩余消息。";

export const LOCAL_CLI_QUEUE_PAUSED_FAILED =
  "上一轮失败，队列已暂停；恢复队列后才会发送剩余消息。";

/** 本地 CLI 全局设置（目前只有全局并发上限）。 */
export interface LocalCliSettings {
  /** 所有会话同时运行中的轮次上限；默认 4，调小不打断已运行轮次。 */
  maxRunning: number;
}

export const LOCAL_CLI_DEFAULT_MAX_RUNNING = 4;

/** 全局并发上限是否为有效值（不小于 1 的整数）。 */
export function isValidMaxRunning(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

export const LOCAL_CLI_CHANNELS = {
  listSessions: "localCli:listSessions",
  magpieStatus: "localCli:magpieStatus",
  listModels: "localCli:listModels",
  refreshMagpie: "localCli:magpieRefresh",
  getSettings: "localCli:getSettings",
  updateSettings: "localCli:updateSettings",
  createSession: "localCli:createSession",
  getSession: "localCli:getSession",
  sendTurn: "localCli:sendTurn",
  stopTurn: "localCli:stopTurn",
  cancelQueued: "localCli:cancelQueued",
  pauseQueue: "localCli:pauseQueue",
  resumeQueue: "localCli:resumeQueue",
  forkSession: "localCli:forkSession",
  rerunTurn: "localCli:rerunTurn",
  rewindSession: "localCli:rewindSession",
  deleteSession: "localCli:deleteSession",
  deleteWorktree: "localCli:deleteWorktree",
  capabilities: "localCli:capabilities",
  event: "localCli:event",
  queue: "localCli:queue",
} as const;

export interface LocalCliSendTurnResult {
  turnId: string;
  queueId: string;
  /** true 表示会话正忙，本条已进入待发队列而非立即启动。 */
  queued: boolean;
}

export interface LocalCliForkResult {
  session: LocalCliSessionView;
  mode: "native" | "reconstructed";
  note: string;
}

export interface LocalCliRerunResult {
  session: LocalCliSessionView;
  turnId: string;
  queueId: string;
  queued: boolean;
  sourceTurnId: string;
  note: string;
}

export interface LocalCliRewindResult {
  session: LocalCliSessionView;
  scope: LocalCliRewindScope;
  conversationRewound: boolean;
  codeRewound: boolean;
  removedTurns: number;
  /** 代码恢复前备份当前工作区（含未跟踪文件）的 git ref。 */
  backupRef?: string;
  note: string;
}

export interface LocalCliDeleteSessionOptions {
  deleteWorktree?: boolean;
}

export interface LocalCliDeleteSessionResult {
  sessionId: string;
  worktreeRemoved: boolean;
  worktreePath?: string;
  note: string;
}

export interface LocalCliDeleteWorktreeResult {
  sessionId: string;
  removedPath: string;
  branch: string;
  /** 删除 worktree 后会话 cwd 回退到的仓库根目录。 */
  cwd: string;
  note: string;
}

/** Magpie 只读发现状态（与 `apps/server/agentcore/llm/magpie.py` 一致）。 */
export type LocalCliMagpieState =
  | "ready"
  | "unavailable"
  | "incompatible"
  | "auth_required"
  | "empty_catalog";

/** Magpie 在本机回环上的显式错误码（`ErrorPayload.code` 使用）。 */
export type LocalCliMagpieErrorCode =
  | "magpie_unavailable"
  | "magpie_incompatible"
  | "magpie_auth_required"
  | "magpie_empty_catalog"
  | "magpie_model_required"
  | "magpie_model_missing"
  | "magpie_effort_invalid";

/** Magpie 只读连接对外投影。 */
export interface LocalCliMagpieStatus {
  /** 规范化后的回环 root origin，如 `http://127.0.0.1:3425`；失败时为 null。 */
  origin: string | null;
  state: LocalCliMagpieState;
  version: string | null;
  message: string;
}

/** 目录行的价格标签（仅展示；单位为 Magpie 返回值）。 */
export interface LocalCliMagpiePricing {
  prompt: string | null;
  completion: string | null;
  inputCacheRead: string | null;
  inputCacheWrite: string | null;
}

/** Magpie 目录行投影。`nativeEndpoints` 与 `pricing` 仅作展示，不用于过滤模型。 */
export interface LocalCliMagpieModel {
  /** 完整不透明 ID（不拆斜杠）；数据库与会话始终保存该原始 ID。 */
  id: string;
  displayName: string;
  vendor: string;
  contextLength: number | null;
  maxOutputTokens: number | null;
  capabilities: {
    tools: boolean;
    reasoning: boolean;
    vision: boolean;
  };
  /** 来自 Magpie `reasoning_levels`（可能包含 `ultra` / `persistent`）。 */
  reasoningLevels: string[];
  nativeEndpoints: string[];
  /** null 表示免费。 */
  pricing: LocalCliMagpiePricing | null;
}

/** 连接状态 + 当前聊天模型目录（只读发现快照）。 */
export interface LocalCliMagpieCatalog {
  status: LocalCliMagpieStatus;
  models: LocalCliMagpieModel[];
}

/** 状态 → 中文文案（与 `apps/server/agentcore/llm/magpie.py` `_MESSAGES` 完全一致）。 */
export const MAGPIE_MESSAGES = {
  unavailable: "暂时无法连接本机 Magpie，请确认 Magpie 已运行后重试。",
  incompatible: "本机服务不是兼容的 Magpie，或模型目录格式无效。",
  auth_required: "Magpie 拒绝了连接，请在 Magpie 中检查访问权限。",
  empty_catalog: "Magpie 中没有可用的聊天模型，请在 Magpie 中启用模型。",
  policy_blocked:
    "严格本地策略无法证明所有上游及 fallback 均在本机，已在发送前阻止请求。",
  ready: "Magpie 已连接；模型可能按 Magpie 的既有路由访问云端。",
} as const;

export const MAGPIE_MODEL_MESSAGES = {
  required: "请从 Magpie 当前目录选择聊天模型。",
  missing: "请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。",
} as const;

/** Claude `--effort` 只接受这些档位；Codex 接受目录声明的全部档位。 */
export const CLAUDE_EFFORT_LEVELS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

/** 某模型在指定 CLI 上可用的推理档位（由目录生成，不写死全局白名单）。 */
export function effortOptionsFor(
  agent: LocalCliAgent,
  model: LocalCliMagpieModel | null | undefined,
): string[] {
  const levels = model?.reasoningLevels ?? [];
  if (agent === "claude") {
    return levels.filter((level) =>
      (CLAUDE_EFFORT_LEVELS as readonly string[]).includes(level),
    );
  }
  return [...levels];
}

/** 暴露在 `window.localCliApi` 上的 renderer 端 API 面。 */
export interface LocalCliApi {
  listSessions(): Promise<LocalCliSessionView[]>;
  /** 当前 Magpie 只读连接状态。 */
  magpieStatus(): Promise<LocalCliMagpieStatus>;
  /** 当前 Magpie 聊天模型目录（带缓存；不可用时返回空列表与状态）。 */
  listModels(): Promise<LocalCliMagpieCatalog>;
  /** 清除发现缓存并重新读取 Magpie 目录。 */
  refreshMagpie(): Promise<LocalCliMagpieCatalog>;
  /** 读取本地 CLI 全局设置（全局并发上限等）。 */
  getSettings(): Promise<LocalCliSettings>;
  /** 更新本地 CLI 全局设置；maxRunning 必须是不小于 1 的整数。 */
  updateSettings(input: LocalCliSettings): Promise<LocalCliSettings>;
  createSession(
    input: LocalCliCreateSessionInput,
  ): Promise<LocalCliSessionView>;
  getSession(sessionId: string): Promise<LocalCliSessionDetail>;
  sendTurn(
    sessionId: string,
    prompt: string,
    mode?: LocalCliSendMode,
  ): Promise<LocalCliSendTurnResult>;
  /** 停止当前运行中的轮次；没有运行中的轮次时返回 false。 */
  stopTurn(sessionId: string): Promise<boolean>;
  /** 取消一条仍在排队（尚未发送）的消息；成功返回被取消的条目，否则 null。 */
  cancelQueued(
    sessionId: string,
    queueId: string,
  ): Promise<LocalCliQueueEntry | null>;
  /** 暂停队列：当前轮结束后不再自动发送下一条，直到恢复。 */
  pauseQueue(sessionId: string): Promise<LocalCliQueueSnapshot>;
  /** 恢复队列并继续发送排队的消息。 */
  resumeQueue(sessionId: string): Promise<LocalCliQueueSnapshot>;
  /** 从指定轮次分叉出新会话（继承到该轮为止的历史，原会话不受影响）。 */
  forkSession(sessionId: string, turnId: string): Promise<LocalCliForkResult>;
  /** 从指定轮次按原 agent / model / effort 在新会话中重跑该轮 prompt。 */
  rerunTurn(sessionId: string, turnId: string): Promise<LocalCliRerunResult>;
  /** 回退到指定回复：只恢复对话 / 只恢复代码 / 两者。 */
  rewindSession(
    sessionId: string,
    turnId: string,
    scope: LocalCliRewindScope,
  ): Promise<LocalCliRewindResult>;
  /** 删除会话；可选择同时删除其受管 worktree。 */
  deleteSession(
    sessionId: string,
    options?: LocalCliDeleteSessionOptions,
  ): Promise<LocalCliDeleteSessionResult>;
  /** 删除会话的受管 worktree（需无未提交改动且会话未运行）。 */
  deleteWorktree(sessionId: string): Promise<LocalCliDeleteWorktreeResult>;
  capabilities(): Promise<LocalCliCapabilityReport>;
  /** 订阅主进程推送的事件记录；返回取消订阅函数。 */
  onEvent(cb: (record: LocalCliEventRecord) => void): () => void;
  /** 订阅队列变更快照；返回取消订阅函数。 */
  onQueue(cb: (snapshot: LocalCliQueueSnapshot) => void): () => void;
}
