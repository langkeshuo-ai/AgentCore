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

/** 一条进入会话待发队列的消息（运行中追加的消息排到下一轮）。 */
export interface LocalCliQueueEntry {
  id: string;
  sessionId: string;
  prompt: string;
  status: LocalCliQueueEntryStatus;
  turnId: string;
  enqueuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

/** 队列变更广播快照（`localCli:queue` 通道）。 */
export interface LocalCliQueueSnapshot {
  sessionId: string;
  entries: LocalCliQueueEntry[];
}

/** 一个本地会话的持久元数据。`nativeSessionId` 为首轮 CLI 报告的原生会话 UUID。 */
export interface LocalCliSessionMeta {
  id: string;
  agent: LocalCliAgent;
  cwd: string;
  /** 可选；显式传给 CLI，覆盖原生配置里的默认模型。 */
  model?: string;
  nativeSessionId?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  lastStatus: LocalCliTurnStatus | null;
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
}

export interface LocalCliSessionDetail {
  session: LocalCliSessionMeta;
  running: boolean;
  capabilities: LocalCliCapabilities;
  events: LocalCliEventRecord[];
  /** 当前会话的待发队列（含最近终态条目，供界面查看）。 */
  queue: LocalCliQueueEntry[];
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
}

export const LOCAL_CLI_INTERACT_FALLBACK =
  "当前本地 CLI 适配层未开放交互式提问/审批（interact 不可用）。需要审批或交互时，请在原生 Claude Code / Codex 客户端处理；工作台不会自动放行工具调用。";

export const LOCAL_CLI_STEER_FALLBACK =
  "当前本地 CLI 适配层未开放轮次中追加指令（steer）：运行中发送的消息会进入该会话队列，上一轮结束后按顺序发出。";

export const LOCAL_CLI_CHANNELS = {
  listSessions: "localCli:listSessions",
  createSession: "localCli:createSession",
  getSession: "localCli:getSession",
  sendTurn: "localCli:sendTurn",
  stopTurn: "localCli:stopTurn",
  cancelQueued: "localCli:cancelQueued",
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

/** 暴露在 `window.localCliApi` 上的 renderer 端 API 面。 */
export interface LocalCliApi {
  listSessions(): Promise<LocalCliSessionView[]>;
  createSession(
    input: LocalCliCreateSessionInput,
  ): Promise<LocalCliSessionView>;
  getSession(sessionId: string): Promise<LocalCliSessionDetail>;
  sendTurn(sessionId: string, prompt: string): Promise<LocalCliSendTurnResult>;
  /** 停止当前运行中的轮次；没有运行中的轮次时返回 false。 */
  stopTurn(sessionId: string): Promise<boolean>;
  /** 取消一条仍在排队（尚未发送）的消息；成功返回被取消的条目，否则 null。 */
  cancelQueued(
    sessionId: string,
    queueId: string,
  ): Promise<LocalCliQueueEntry | null>;
  capabilities(): Promise<LocalCliCapabilityReport>;
  /** 订阅主进程推送的事件记录；返回取消订阅函数。 */
  onEvent(cb: (record: LocalCliEventRecord) => void): () => void;
  /** 订阅队列变更快照；返回取消订阅函数。 */
  onQueue(cb: (snapshot: LocalCliQueueSnapshot) => void): () => void;
}
