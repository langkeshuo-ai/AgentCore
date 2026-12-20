/**
 * 本地 CLI 会话内核（桌面主进程）。
 *
 * - 会话：按工作区 + CLI 类型 + 原生会话 UUID 绑定，普通文件持久化（见 store.ts）。
 * - 轮次：同一会话的 send 由宿主串行消费（Promise 链队列），一轮独立 AbortController。
 * - 事件：CLI 帧映射为现有 SSE 事件形状（message_start / content_delta /
 *   tool_use_start / tool_use_end / message_end / error），补齐会话、轮次、序号，
 *   先落 JSONL 再经 EventSink 式订阅分发；断连只移除订阅，不关闭拥有的迭代器。
 * - interact 能力未开放：不自动应答审批，仅在能力报告里给出降级做法。
 */
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  LOCAL_CLI_AGENTS,
  LOCAL_CLI_DEFAULT_MAX_RUNNING,
  LOCAL_CLI_FORK_NATIVE_NOTE,
  LOCAL_CLI_FORK_RECONSTRUCTED_NOTE,
  LOCAL_CLI_INTERACT_FALLBACK,
  LOCAL_CLI_QUEUE_PAUSED_FAILED,
  LOCAL_CLI_QUEUE_PAUSED_STOPPED,
  LOCAL_CLI_REWIND_NOTE,
  LOCAL_CLI_STEER_FALLBACK,
  type LocalCliAgent,
  type LocalCliCapabilities,
  type LocalCliCapabilityReport,
  type LocalCliCreateSessionInput,
  type LocalCliDeleteSessionOptions,
  type LocalCliDeleteSessionResult,
  type LocalCliDeleteWorktreeResult,
  type LocalCliEventRecord,
  type LocalCliForkResult,
  type LocalCliMagpieModel,
  type LocalCliQueueEntry,
  type LocalCliQueueSnapshot,
  type LocalCliRerunResult,
  type LocalCliRewindResult,
  type LocalCliRewindScope,
  type LocalCliSendMode,
  type LocalCliSendTurnResult,
  type LocalCliSessionDetail,
  type LocalCliSessionMeta,
  type LocalCliSessionView,
  type LocalCliSnapshotRef,
  type LocalCliTurnStatus,
  type LocalCliWorktreeInfo,
  isValidMaxRunning,
} from "@shared/local-cli-contract";
import { type CliEvent, type CliTurn, adapters, runCli } from "../cli-adapters";
import {
  type MagpieCatalogProvider,
  MagpieError,
  decorateModelForAgent,
  effortOptionsFor,
  isValidModelId,
} from "../magpie-discovery";
import { LocalCliSessionStore, isSafeCliSessionId } from "./store";
import {
  assertSafeWorktreePath,
  assertValidBranchName,
  captureWorktreeSnapshot,
  createWorktree,
  defaultWorktreeBranch,
  removeWorktree,
  restoreWorktreeSnapshot,
} from "./worktree";

export type RunTurn = (
  agent: LocalCliAgent,
  turn: CliTurn,
) => AsyncIterable<CliEvent>;

export interface CliSessionManagerOptions {
  /** `<userData>/cli-sessions` 之类的根目录。 */
  rootDir: string;
  /** Magpie 目录来源：create 与每轮 spawn 前校验模型/档位。 */
  magpie: MagpieCatalogProvider;
  /** 所有会话同时运行中的轮次上限（默认 4）；超过时排队的轮次等待空闲槽位。 */
  maxRunning?: number;
  /** 受管 worktree 的默认根目录；默认 `<rootDir>/worktrees`。 */
  worktreeRootDir?: string;
  /** 测试 / 脚本可注入；默认走真实 `runCli`。 */
  run?: RunTurn;
  now?: () => Date;
  /** 宿主校验工作区路径（默认检查绝对路径、目录存在、非根目录/家目录）。 */
  validateWorkspace?: (cwd: string) => Promise<void> | void;
  /** 宿主校验 worktree 检出目标路径（默认同工作区：绝对路径、非根、非家目录）。 */
  validateWorktreePath?: (target: string) => Promise<void> | void;
  /** 仅限可信宿主（测试 / 打包），不从 renderer 透传。 */
  command?: readonly [string, ...string[]];
  env?: NodeJS.ProcessEnv;
  sink?: LocalCliEventSink;
}

/** 轻量 EventSink：订阅者逐个投递，单个订阅者失败不影响落盘或其他订阅者。 */
export class LocalCliEventSink {
  private readonly listeners = new Set<(record: LocalCliEventRecord) => void>();

  subscribe(listener: (record: LocalCliEventRecord) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(record: LocalCliEventRecord): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(record);
      } catch (err) {
        console.error("[local-cli] event sink listener failed", err);
      }
    }
  }
}

const MAX_PROMPT_CHARS = 32_000;
const MAX_QUEUE_ENTRIES = 50;
const effortSyntax = /^[a-z][a-z0-9_-]{0,31}$/;
const REWIND_SCOPES: readonly LocalCliRewindScope[] = [
  "conversation",
  "code",
  "both",
];
const MAX_CONTEXT_CHARS = 12_000;

interface TurnSlice {
  turnId: string;
  events: LocalCliEventRecord[];
  startSeq: number;
  endSeq: number;
  hasEnd: boolean;
  prompt: string;
}

function collectTurns(events: readonly LocalCliEventRecord[]): TurnSlice[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const byId = new Map<string, TurnSlice>();
  const turns: TurnSlice[] = [];
  for (const event of sorted) {
    let turn = byId.get(event.turn_id);
    if (!turn) {
      turn = {
        turnId: event.turn_id,
        events: [],
        startSeq: event.seq,
        endSeq: event.seq,
        hasEnd: false,
        prompt: "",
      };
      byId.set(event.turn_id, turn);
      turns.push(turn);
    }
    turn.events.push(event);
    turn.startSeq = Math.min(turn.startSeq, event.seq);
    turn.endSeq = Math.max(turn.endSeq, event.seq);
    if (event.type === "message_start")
      turn.prompt = event.payload.content ?? "";
    if (event.type === "message_end") turn.hasEnd = true;
  }
  return turns;
}

function turnStatusOf(turn: TurnSlice): LocalCliTurnStatus | null {
  const end = [...turn.events]
    .reverse()
    .find((event) => event.type === "message_end");
  if (!end || end.type !== "message_end") return null;
  const reason = end.payload.finish_reason;
  return reason === "end_turn"
    ? "completed"
    : reason === "cancelled"
      ? "stopped"
      : "failed";
}

function summarizeHistory(events: readonly LocalCliEventRecord[]): {
  turnCount: number;
  lastStatus: LocalCliTurnStatus | null;
} {
  const turns = collectTurns(events).filter((turn) => turn.hasEnd);
  return {
    turnCount: turns.length,
    lastStatus: turns.length > 0 ? turnStatusOf(turns[turns.length - 1]) : null,
  };
}

function renderTranscript(events: readonly LocalCliEventRecord[]): string {
  const blocks: string[] = [];
  for (const turn of collectTurns(events)) {
    if (
      !turn.prompt &&
      turn.events.every((event) => event.type === "message_start")
    )
      continue;
    const content = turn.events
      .flatMap((event) =>
        event.type === "content_delta" ? [event.payload.delta] : [],
      )
      .join("");
    if (!turn.prompt && !content) continue;
    blocks.push(`用户：${turn.prompt}\n助手：${content || "（无文本回复）"}`);
  }
  const text = blocks.join("\n\n");
  if (text.length <= MAX_CONTEXT_CHARS) return text;
  return `…${text.slice(text.length - MAX_CONTEXT_CHARS)}`;
}

function buildContextPrompt(
  events: readonly LocalCliEventRecord[],
  prompt: string,
): string {
  const transcript = renderTranscript(events);
  if (!transcript) return prompt;
  return [
    "以下是该会话此前的对话记录（由本地记录重建，作为上下文提供）：",
    transcript,
    "",
    "请基于以上上下文继续处理下面的新消息。",
    "",
    prompt,
  ].join("\n");
}

function defaultCapabilities(agent: LocalCliAgent): LocalCliCapabilities {
  return { ...adapters[agent].capabilities };
}

function describeCliError(event: Extract<CliEvent, { type: "error" }>): string {
  switch (event.code) {
    case "spawn":
      return "找不到本机 CLI 程序。请确认已安装并在 PATH 中找到对应命令。";
    case "protocol":
      return "CLI 输出格式异常，本轮已中止。";
    case "turn":
      return "CLI 报告本轮失败。请检查原生账号与模型配置。";
    case "exit":
      return `CLI 异常退出${
        typeof event.exitCode === "number" ? `（退出码 ${event.exitCode}）` : ""
      }。`;
    case "incomplete":
      return "CLI 未正常完成本轮。";
  }
}

function titleFromPrompt(prompt: string): string {
  const normalized = prompt.replace(/\s+/g, " ").trim();
  return normalized.length > 48 ? `${normalized.slice(0, 48)}…` : normalized;
}

async function defaultValidateWorkspace(cwd: string): Promise<void> {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) {
    throw new Error("工作区必须是绝对路径");
  }
  const resolved = resolve(cwd);
  if (dirname(resolved) === resolved) {
    throw new Error("工作区不能是磁盘根目录");
  }
  if (resolved === resolve(homedir())) {
    throw new Error("工作区不能是用户主目录");
  }
  const info = await stat(resolved);
  if (!info.isDirectory()) {
    throw new Error("工作区必须是目录");
  }
}

interface ActiveTurn {
  turnId: string;
  controller: AbortController;
}

interface SessionQueueState {
  entries: LocalCliQueueEntry[];
  runner: Promise<void> | null;
  paused: boolean;
  pauseReason?: string;
  /** 当前正在运行的轮次是否因用户插队而被主动中止（不触发队列自动暂停）。 */
  interruptingForJump?: boolean;
}

const SEND_MODES: readonly LocalCliSendMode[] = ["send", "steer", "jump"];

interface TurnOutcome {
  status: LocalCliTurnStatus;
  error?: string;
}

function copyQueueEntry(entry: LocalCliQueueEntry): LocalCliQueueEntry {
  return { ...entry };
}

export interface ValidatedSelection {
  origin: string;
  row: LocalCliMagpieModel;
  /** 数据库保存的原始 Magpie ID（不透明，不拆斜杠）。 */
  model: string;
  effort: string | undefined;
}

export class CliSessionManager {
  readonly sink: LocalCliEventSink;
  private readonly store: LocalCliSessionStore;
  private readonly magpie: MagpieCatalogProvider;
  private readonly run: RunTurn;
  private readonly now: () => Date;
  private readonly validateWorkspace: (cwd: string) => Promise<void> | void;
  private readonly validateWorktreePath: (
    target: string,
  ) => Promise<void> | void;
  private readonly worktreeRootDir: string;
  private maxRunning: number;
  private runningSlots = 0;
  private readonly slotWaiters: Array<() => void> = [];
  private readonly active = new Map<string, ActiveTurn>();
  private readonly queues = new Map<string, SessionQueueState>();
  private readonly queueListeners = new Set<
    (snapshot: LocalCliQueueSnapshot) => void
  >();
  private readonly nextSeq = new Map<string, number>();
  private shuttingDown = false;

  constructor(private readonly options: CliSessionManagerOptions) {
    this.store = new LocalCliSessionStore(options.rootDir);
    this.magpie = options.magpie;
    this.sink = options.sink ?? new LocalCliEventSink();
    this.now = options.now ?? (() => new Date());
    this.validateWorkspace =
      options.validateWorkspace ?? defaultValidateWorkspace;
    this.validateWorktreePath =
      options.validateWorktreePath ??
      ((target) => {
        assertSafeWorktreePath(target);
      });
    this.worktreeRootDir =
      options.worktreeRootDir ?? join(options.rootDir, "worktrees");
    const maxRunning = options.maxRunning ?? LOCAL_CLI_DEFAULT_MAX_RUNNING;
    if (!isValidMaxRunning(maxRunning)) {
      throw new Error("Invalid maxRunning");
    }
    this.maxRunning = maxRunning;
    this.run =
      options.run ??
      ((agent, turn) =>
        runCli(agent, {
          ...turn,
          ...(options.command ? { command: options.command } : {}),
          ...(options.env ? { env: options.env } : {}),
        }));
  }

  /** 当前全局运行上限。 */
  getMaxRunning(): number {
    return this.maxRunning;
  }

  /** 调整全局运行上限；调大后立即唤醒等待空闲槽位的排队轮次。 */
  setMaxRunning(value: number): void {
    if (!isValidMaxRunning(value)) {
      throw new Error("Invalid maxRunning");
    }
    if (value === this.maxRunning) return;
    this.maxRunning = value;
    this.wakeSlotWaiters();
  }

  capabilities(): LocalCliCapabilityReport {
    const agents = {
      claude: defaultCapabilities("claude"),
      codex: defaultCapabilities("codex"),
    };
    return {
      agents,
      interaction: {
        interact: false,
        fallback: LOCAL_CLI_INTERACT_FALLBACK,
      },
      steering: {
        supported: agents.claude.steer || agents.codex.steer,
        fallback: LOCAL_CLI_STEER_FALLBACK,
      },
      forking: {
        supported: true,
        nativeByAgent: {
          claude: agents.claude.fork,
          codex: agents.codex.fork,
        },
        fallback: LOCAL_CLI_FORK_RECONSTRUCTED_NOTE,
      },
      rewinding: {
        conversation: true,
        code: true,
        note: LOCAL_CLI_REWIND_NOTE,
      },
    };
  }

  /** 订阅队列快照变更；返回取消订阅函数。 */
  subscribeQueue(
    listener: (snapshot: LocalCliQueueSnapshot) => void,
  ): () => void {
    this.queueListeners.add(listener);
    return () => {
      this.queueListeners.delete(listener);
    };
  }

  private isRunning(sessionId: string): boolean {
    if (this.active.has(sessionId)) return true;
    const state = this.queues.get(sessionId);
    return Boolean(state?.entries.some((entry) => entry.status === "sending"));
  }

  private queueCount(sessionId: string): number {
    const state = this.queues.get(sessionId);
    if (!state) return 0;
    return state.entries.filter((entry) => entry.status === "queued").length;
  }

  private snapshotQueue(
    sessionId: string,
    state: SessionQueueState,
  ): LocalCliQueueSnapshot {
    return {
      sessionId,
      entries: state.entries.map(copyQueueEntry),
      paused: state.paused,
      ...(state.pauseReason ? { pauseReason: state.pauseReason } : {}),
    };
  }

  private wakeSlotWaiters(): void {
    for (const wake of this.slotWaiters.splice(0)) wake();
  }

  private async acquireSlot(state: SessionQueueState): Promise<boolean> {
    while (this.runningSlots >= this.maxRunning) {
      if (state.paused || this.shuttingDown) return false;
      await new Promise<void>((resolve) => {
        this.slotWaiters.push(resolve);
      });
    }
    if (state.paused || this.shuttingDown) return false;
    this.runningSlots += 1;
    return true;
  }

  private releaseSlot(): void {
    if (this.runningSlots > 0) this.runningSlots -= 1;
    this.wakeSlotWaiters();
  }

  private ensureRunner(sessionId: string, state: SessionQueueState): void {
    if (state.runner || state.paused || this.shuttingDown) return;
    if (!state.entries.some((entry) => entry.status === "queued")) return;
    const runner = this.processQueue(sessionId, state);
    state.runner = runner;
    void runner.finally(() => {
      if (state.runner === runner) {
        state.runner = null;
        this.ensureRunner(sessionId, state);
      }
    });
  }

  private emitQueue(sessionId: string, state: SessionQueueState): void {
    const snapshot = this.snapshotQueue(sessionId, state);
    for (const listener of [...this.queueListeners]) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error("[local-cli] queue listener failed", err);
      }
    }
  }

  private pruneQueue(state: SessionQueueState): void {
    while (state.entries.length > MAX_QUEUE_ENTRIES) {
      const index = state.entries.findIndex(
        (entry) =>
          entry.status === "completed" ||
          entry.status === "failed" ||
          entry.status === "cancelled",
      );
      if (index < 0) break;
      state.entries.splice(index, 1);
    }
  }

  async list(): Promise<LocalCliSessionView[]> {
    const sessions = await this.store.listSessions();
    return sessions
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((session) => ({
        session,
        running: this.isRunning(session.id),
        queuedCount: this.queueCount(session.id),
        capabilities: defaultCapabilities(session.agent),
      }));
  }

  /**
   * 校验所选模型属于 Magpie 当前聊天目录，且推理强度受该模型支持。
   * 未选模型提示必选；旧模型不在目录时明确报错，不自动替换、不回落原生默认模型。
   */
  async validateSelection(
    agent: LocalCliAgent,
    model: string | null | undefined,
    effort?: string | null,
  ): Promise<ValidatedSelection> {
    if (model === undefined || model === null || model === "") {
      throw new MagpieError("model_required");
    }
    if (!isValidModelId(model)) throw new MagpieError("model_missing");
    const resolved = await this.magpie.requireModel(model);
    const allowed = effortOptionsFor(agent, resolved.row);
    let chosenEffort: string | undefined;
    if (typeof effort === "string" && effort !== "") {
      if (!allowed.includes(effort)) {
        throw new MagpieError(
          "effort_invalid",
          allowed.length > 0
            ? `模型「${resolved.row.displayName}」不支持推理强度「${effort}」；可选：${allowed.join("、")}。`
            : `模型「${resolved.row.displayName}」不支持推理强度设置。`,
        );
      }
      chosenEffort = effort;
    }
    return {
      origin: resolved.origin,
      row: resolved.row,
      model: resolved.row.id,
      effort: chosenEffort,
    };
  }

  async create(
    input: LocalCliCreateSessionInput,
  ): Promise<LocalCliSessionView> {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid session input");
    }
    const { agent, cwd, model, effort, worktree } = input;
    if (!LOCAL_CLI_AGENTS.includes(agent)) {
      throw new Error("Unsupported CLI agent");
    }
    if (model !== undefined) {
      if (typeof model !== "string" || !isValidModelId(model)) {
        throw new Error("Invalid model");
      }
    }
    if (effort !== undefined) {
      if (typeof effort !== "string" || !effortSyntax.test(effort)) {
        throw new Error("Invalid effort");
      }
    }
    if (
      worktree !== undefined &&
      (typeof worktree !== "object" ||
        worktree === null ||
        typeof worktree.enabled !== "boolean")
    ) {
      throw new Error("Invalid worktree option");
    }
    if (worktree?.branch !== undefined) {
      if (typeof worktree.branch !== "string") {
        throw new Error("Invalid worktree branch");
      }
      assertValidBranchName(worktree.branch);
    }
    if (worktree?.path !== undefined) {
      if (typeof worktree.path !== "string") {
        throw new Error("Invalid worktree path");
      }
    }
    const selection = await this.validateSelection(agent, model, effort);
    await this.validateWorkspace(cwd);
    const resolvedCwd = resolve(cwd);
    const id = randomUUID();
    const timestamp = this.now().toISOString();
    let sessionCwd = resolvedCwd;
    let worktreeInfo: LocalCliWorktreeInfo | undefined;
    if (worktree?.enabled) {
      const target =
        worktree.path !== undefined
          ? assertSafeWorktreePath(worktree.path)
          : join(this.worktreeRootDir, id);
      await this.validateWorktreePath(target);
      const branch =
        worktree.branch !== undefined
          ? assertValidBranchName(worktree.branch)
          : defaultWorktreeBranch(id);
      worktreeInfo = await createWorktree({
        repoCwd: resolvedCwd,
        worktreePath: target,
        branch,
      });
      worktreeInfo = { ...worktreeInfo, createdAt: timestamp };
      sessionCwd = worktreeInfo.path;
    }
    const meta: LocalCliSessionMeta = {
      id,
      agent,
      cwd: sessionCwd,
      model: selection.model,
      ...(selection.effort ? { effort: selection.effort } : {}),
      ...(worktreeInfo ? { worktree: worktreeInfo } : {}),
      title: "",
      createdAt: timestamp,
      updatedAt: timestamp,
      turnCount: 0,
      lastStatus: null,
    };
    const created = await this.store.createSession(meta);
    return this.viewOf(created);
  }

  private async viewOf(
    meta: LocalCliSessionMeta,
  ): Promise<LocalCliSessionView> {
    return {
      session: meta,
      running: this.isRunning(meta.id),
      queuedCount: this.queueCount(meta.id),
      capabilities: defaultCapabilities(meta.agent),
    };
  }

  private assertNotRunning(sessionId: string): void {
    if (this.isRunning(sessionId)) {
      throw new Error("会话正在运行，请先停止当前轮次再进行该操作");
    }
  }

  private async requireTurn(sessionId: string): Promise<{
    session: LocalCliSessionMeta;
    events: LocalCliEventRecord[];
    turns: TurnSlice[];
  }> {
    if (!isSafeCliSessionId(sessionId)) throw new Error("Invalid sessionId");
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    const events = await this.store.readEvents(sessionId);
    return { session, events, turns: collectTurns(events) };
  }

  private resolveTurn(turns: readonly TurnSlice[], turnId: unknown): TurnSlice {
    if (typeof turnId !== "string" || !isSafeCliSessionId(turnId)) {
      throw new Error("Invalid turnId");
    }
    const target = turns.find((turn) => turn.turnId === turnId);
    if (!target) throw new Error("未找到指定轮次");
    return target;
  }

  async forkSession(
    sessionId: string,
    turnId: string,
  ): Promise<LocalCliForkResult> {
    const { session, events, turns } = await this.requireTurn(sessionId);
    this.assertNotRunning(sessionId);
    const target = this.resolveTurn(turns, turnId);
    if (!target.hasEnd) throw new Error("只能从已完成的回复处分叉");
    const kept = events.filter((event) => event.seq <= target.endSeq);
    const isLastTurn = events.every((event) => event.seq <= target.endSeq);
    const nativeEligible =
      isLastTurn &&
      Boolean(session.nativeSessionId) &&
      defaultCapabilities(session.agent).fork;
    const mode: "native" | "reconstructed" = nativeEligible
      ? "native"
      : "reconstructed";
    const newId = randomUUID();
    const timestamp = this.now().toISOString();
    const summary = summarizeHistory(kept);
    const meta: LocalCliSessionMeta = {
      id: newId,
      agent: session.agent,
      cwd: session.cwd,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
      title: session.title,
      createdAt: timestamp,
      updatedAt: timestamp,
      turnCount: summary.turnCount,
      lastStatus: summary.lastStatus,
      parentSessionId: sessionId,
      forkedFromTurnId: turnId,
      forkMode: mode,
      ...(mode === "native" && session.nativeSessionId
        ? { nativeForkFrom: session.nativeSessionId }
        : {}),
      ...(mode === "reconstructed" && kept.length > 0
        ? { rebuildContext: true }
        : {}),
    };
    await this.store.createSession(meta);
    await this.store.replaceEvents(
      newId,
      kept.map((record, index) => ({
        ...record,
        seq: index + 1,
        session_id: newId,
      })),
    );
    return {
      session: await this.viewOf(meta),
      mode,
      note:
        mode === "native"
          ? LOCAL_CLI_FORK_NATIVE_NOTE
          : LOCAL_CLI_FORK_RECONSTRUCTED_NOTE,
    };
  }

  async rerunTurn(
    sessionId: string,
    turnId: string,
  ): Promise<LocalCliRerunResult> {
    const { session, events, turns } = await this.requireTurn(sessionId);
    this.assertNotRunning(sessionId);
    const target = this.resolveTurn(turns, turnId);
    if (!target.prompt.trim()) throw new Error("该轮次没有可重跑的提示词");
    const prior = events.filter((event) => event.seq < target.startSeq);
    const newId = randomUUID();
    const timestamp = this.now().toISOString();
    const summary = summarizeHistory(prior);
    const meta: LocalCliSessionMeta = {
      id: newId,
      agent: session.agent,
      cwd: session.cwd,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
      title: session.title,
      createdAt: timestamp,
      updatedAt: timestamp,
      turnCount: summary.turnCount,
      lastStatus: summary.lastStatus,
      parentSessionId: sessionId,
      forkedFromTurnId: turnId,
      rerunOfTurnId: turnId,
      forkMode: "reconstructed",
      ...(prior.length > 0 ? { rebuildContext: true } : {}),
    };
    await this.store.createSession(meta);
    await this.store.replaceEvents(
      newId,
      prior.map((record, index) => ({
        ...record,
        seq: index + 1,
        session_id: newId,
      })),
    );
    const sent = await this.send(newId, target.prompt);
    const created = (await this.store.getSession(newId)) ?? meta;
    return {
      session: await this.viewOf(created),
      turnId: sent.turnId,
      queueId: sent.queueId,
      queued: sent.queued,
      sourceTurnId: turnId,
      note: "已在新会话中按原 agent / model / effort 重跑该轮提示词，原会话不受影响。",
    };
  }

  async rewindSession(
    sessionId: string,
    turnId: string,
    scope: LocalCliRewindScope,
  ): Promise<LocalCliRewindResult> {
    if (typeof scope !== "string" || !REWIND_SCOPES.includes(scope)) {
      throw new Error("Invalid rewind scope");
    }
    let { session, events, turns } = await this.requireTurn(sessionId);
    this.assertNotRunning(sessionId);
    const target = this.resolveTurn(turns, turnId);
    if (!target.hasEnd) throw new Error("只能回退到已完成的回复");
    const kept = events.filter((event) => event.seq <= target.endSeq);
    const removedTurns = turns.filter(
      (turn) => turn.startSeq > target.endSeq,
    ).length;
    let snapshot: LocalCliSnapshotRef | undefined;
    if (scope === "code" || scope === "both") {
      if (!session.worktree) {
        throw new Error(
          "当前会话没有受管 worktree，不能只恢复代码；请改用只恢复对话",
        );
      }
      snapshot = session.snapshots?.find((item) => item.turnId === turnId);
      if (!snapshot) {
        throw new Error(
          "该轮次没有可用的代码快照；代码回退仅支持受管 worktree 会话的轮次",
        );
      }
    }
    let backupRef: string | undefined;
    let codeRewound = false;
    let conversationRewound = false;
    // 先恢复代码：失败时不会先截断对话记录。
    if (snapshot && session.worktree) {
      const restored = await restoreWorktreeSnapshot({
        worktreePath: session.worktree.path,
        sessionId,
        commit: snapshot.commit,
      });
      backupRef = restored.backupRef;
      codeRewound = true;
    }
    if ((scope === "conversation" || scope === "both") && removedTurns > 0) {
      await this.store.replaceEvents(sessionId, kept);
      this.nextSeq.delete(sessionId);
      const keptTurnIds = new Set(kept.map((event) => event.turn_id));
      const summary = summarizeHistory(kept);
      session = await this.store.updateSession(sessionId, {
        turnCount: summary.turnCount,
        lastStatus: summary.lastStatus,
        nativeSessionId: undefined,
        nativeForkFrom: undefined,
        rebuildContext: kept.length > 0,
        snapshots: session.snapshots?.filter((item) =>
          keptTurnIds.has(item.turnId),
        ),
        updatedAt: this.now().toISOString(),
      });
      const queueState = this.queues.get(sessionId);
      if (queueState) {
        const before = queueState.entries.length;
        queueState.entries = queueState.entries.filter((entry) =>
          keptTurnIds.has(entry.turnId),
        );
        if (queueState.entries.length !== before) {
          this.emitQueue(sessionId, queueState);
        }
      }
      conversationRewound = true;
    }
    const parts: string[] = [];
    if (scope === "conversation" || scope === "both") {
      parts.push(
        conversationRewound
          ? `已截断原会话本地记录到指定回复（移除 ${removedTurns} 轮），后续以文本上下文重建原生会话`
          : "指定回复已是会话末尾，对话记录无需截断",
      );
    }
    if (scope === "code" || scope === "both") {
      parts.push(
        `已把受管 worktree 恢复到该轮快照${backupRef ? `，改动备份在 ${backupRef}` : ""}`,
      );
    }
    return {
      session: await this.viewOf(session),
      scope,
      conversationRewound,
      codeRewound,
      removedTurns: conversationRewound ? removedTurns : 0,
      ...(backupRef ? { backupRef } : {}),
      note: `${parts.join("；")}。${LOCAL_CLI_REWIND_NOTE}`,
    };
  }

  async deleteWorktree(
    sessionId: string,
  ): Promise<LocalCliDeleteWorktreeResult> {
    if (!isSafeCliSessionId(sessionId)) throw new Error("Invalid sessionId");
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    this.assertNotRunning(sessionId);
    if (!session.worktree) throw new Error("当前会话没有受管 worktree");
    const info = session.worktree;
    await removeWorktree({ baseCwd: info.baseCwd, worktreePath: info.path });
    await this.store.updateSession(sessionId, {
      cwd: info.baseCwd,
      worktree: undefined,
      snapshots: undefined,
      updatedAt: this.now().toISOString(),
    });
    return {
      sessionId,
      removedPath: info.path,
      branch: info.branch,
      cwd: info.baseCwd,
      note: `已删除 worktree，分支 ${info.branch} 保留；会话工作目录回退到仓库根目录。`,
    };
  }

  async deleteSession(
    sessionId: string,
    options?: LocalCliDeleteSessionOptions,
  ): Promise<LocalCliDeleteSessionResult> {
    if (!isSafeCliSessionId(sessionId)) throw new Error("Invalid sessionId");
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    this.assertNotRunning(sessionId);
    const deleteWorktree = options?.deleteWorktree === true;
    let worktreeRemoved = false;
    let worktreePath: string | undefined;
    if (deleteWorktree && session.worktree) {
      await removeWorktree({
        baseCwd: session.worktree.baseCwd,
        worktreePath: session.worktree.path,
      });
      worktreeRemoved = true;
      worktreePath = session.worktree.path;
    }
    await this.store.deleteSession(sessionId);
    this.nextSeq.delete(sessionId);
    this.queues.delete(sessionId);
    return {
      sessionId,
      worktreeRemoved,
      ...(worktreePath ? { worktreePath } : {}),
      note: worktreeRemoved
        ? "会话已删除，其受管 worktree 已一并删除（分支保留）。"
        : session.worktree && !deleteWorktree
          ? "会话已删除，受管 worktree 保留在磁盘上。"
          : "会话已删除。",
    };
  }

  async detail(
    sessionId: string,
    afterSeq = 0,
  ): Promise<LocalCliSessionDetail> {
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    const events = (await this.store.readEvents(sessionId)).filter(
      (event) => event.seq > afterSeq,
    );
    const queue = this.queues.get(sessionId);
    return {
      session,
      running: this.isRunning(sessionId),
      capabilities: defaultCapabilities(session.agent),
      events,
      queue: queue ? queue.entries.map(copyQueueEntry) : [],
      queuePaused: queue?.paused ?? false,
      ...(queue?.pauseReason ? { queuePauseReason: queue.pauseReason } : {}),
    };
  }

  /**
   * 发送一轮。立即返回 turnId / queueId；同一会话的轮次经待发队列串行执行，
   * 会话正忙或队列暂停时新消息保持 queued；不同会话各自独立运行并受全局运行上限约束。
   * mode=steer 在 CLI 不支持轮内引导时降级为排队；mode=jump 会中止当前轮次后优先执行。
   */
  async send(
    sessionId: string,
    prompt: string,
    mode: LocalCliSendMode = "send",
  ): Promise<LocalCliSendTurnResult> {
    if (!SEND_MODES.includes(mode)) throw new Error("Invalid send mode");
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("Prompt must not be empty");
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      throw new Error("Prompt is too long");
    }
    let state = this.queues.get(sessionId);
    if (!state) {
      state = { entries: [], runner: null, paused: false };
      this.queues.set(sessionId, state);
    }
    const busy =
      Boolean(state.runner) ||
      state.paused ||
      this.runningSlots >= this.maxRunning ||
      state.entries.some(
        (entry) => entry.status === "queued" || entry.status === "sending",
      );
    const entry: LocalCliQueueEntry = {
      id: randomUUID(),
      sessionId,
      prompt,
      status: "queued",
      turnId: randomUUID(),
      enqueuedAt: this.now().toISOString(),
      mode,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
    };
    state.entries.push(entry);
    this.pruneQueue(state);
    if (mode === "jump") {
      const active = this.active.get(sessionId);
      if (active) {
        state.interruptingForJump = true;
        active.controller.abort();
      }
    }
    this.ensureRunner(sessionId, state);
    this.emitQueue(sessionId, state);
    return { turnId: entry.turnId, queueId: entry.id, queued: busy };
  }

  /** 取消一条仍在排队的消息（召回 = 取消排队后由界面放回输入框）。 */
  async cancelQueued(
    sessionId: string,
    queueId: string,
  ): Promise<LocalCliQueueEntry | null> {
    if (typeof sessionId !== "string" || !isSafeCliSessionId(sessionId)) {
      throw new Error("Invalid sessionId");
    }
    if (typeof queueId !== "string" || !isSafeCliSessionId(queueId)) {
      throw new Error("Invalid queueId");
    }
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    const state = this.queues.get(sessionId);
    if (!state) return null;
    const entry = state.entries.find((item) => item.id === queueId);
    if (!entry || entry.status !== "queued") return null;
    entry.status = "cancelled";
    entry.finishedAt = this.now().toISOString();
    this.emitQueue(sessionId, state);
    return copyQueueEntry(entry);
  }

  /** 暂停队列：当前运行中的轮次继续收尾，但不再自动发送下一条，直到恢复。 */
  async pauseQueue(sessionId: string): Promise<LocalCliQueueSnapshot> {
    if (!isSafeCliSessionId(sessionId)) throw new Error("Invalid sessionId");
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    let state = this.queues.get(sessionId);
    if (!state) {
      state = { entries: [], runner: null, paused: false };
      this.queues.set(sessionId, state);
    }
    state.paused = true;
    state.pauseReason = "队列已暂停，恢复后继续发送剩余消息。";
    this.wakeSlotWaiters();
    this.emitQueue(sessionId, state);
    return this.snapshotQueue(sessionId, state);
  }

  /** 恢复队列：清除暂停标记并继续发送排队的消息。 */
  async resumeQueue(sessionId: string): Promise<LocalCliQueueSnapshot> {
    if (!isSafeCliSessionId(sessionId)) throw new Error("Invalid sessionId");
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    let state = this.queues.get(sessionId);
    if (!state) {
      state = { entries: [], runner: null, paused: false };
      this.queues.set(sessionId, state);
    }
    state.paused = false;
    state.pauseReason = undefined;
    this.ensureRunner(sessionId, state);
    this.emitQueue(sessionId, state);
    return this.snapshotQueue(sessionId, state);
  }

  /** 停止当前运行中的轮次；无运行中轮次返回 false。 */
  stop(sessionId: string): boolean {
    const active = this.active.get(sessionId);
    if (!active) return false;
    active.controller.abort();
    return true;
  }

  /** 退出前中止所有运行中的轮次并取消剩余排队（不等待收尾）。 */
  shutdown(): void {
    this.shuttingDown = true;
    this.wakeSlotWaiters();
    for (const active of this.active.values()) active.controller.abort();
  }

  /** 等待指定会话当前队列收尾（主要供测试与验证脚本）。 */
  async idle(sessionId: string): Promise<void> {
    for (;;) {
      const runner = this.queues.get(sessionId)?.runner;
      if (!runner) return;
      await runner;
      if (this.queues.get(sessionId)?.runner === runner) return;
    }
  }

  private async processQueue(
    sessionId: string,
    state: SessionQueueState,
  ): Promise<void> {
    // 让调用方先拿到 send 的返回值与初始队列快照。
    await Promise.resolve();
    for (;;) {
      if (state.paused) break;
      const next =
        state.entries.find(
          (entry) => entry.status === "queued" && entry.mode === "jump",
        ) ?? state.entries.find((entry) => entry.status === "queued");
      if (!next) break;
      if (this.shuttingDown) {
        next.status = "cancelled";
        next.finishedAt = this.now().toISOString();
        this.emitQueue(sessionId, state);
        continue;
      }
      const acquired = await this.acquireSlot(state);
      if (!acquired) {
        if (this.shuttingDown) continue;
        break;
      }
      if (state.paused || this.shuttingDown) {
        this.releaseSlot();
        if (this.shuttingDown) continue;
        break;
      }
      next.status = "sending";
      next.startedAt = this.now().toISOString();
      this.emitQueue(sessionId, state);
      let outcome: TurnOutcome;
      try {
        outcome = await this.executeTurn(sessionId, next.turnId, next.prompt, {
          ...(next.model ? { model: next.model } : {}),
          ...(next.effort ? { effort: next.effort } : {}),
        });
      } catch (err) {
        outcome = {
          status: "failed",
          error:
            err instanceof Error && err.message
              ? err.message
              : "本地 CLI 会话失败。",
        };
      } finally {
        this.releaseSlot();
      }
      next.finishedAt = this.now().toISOString();
      next.status =
        outcome.status === "completed"
          ? "completed"
          : outcome.status === "stopped"
            ? "cancelled"
            : "failed";
      if (outcome.error) next.error = outcome.error;
      const wasJumpInterruption =
        outcome.status === "stopped" && Boolean(state.interruptingForJump);
      state.interruptingForJump = false;
      this.pruneQueue(state);
      if (
        !this.shuttingDown &&
        outcome.status !== "completed" &&
        !wasJumpInterruption &&
        state.entries.some((entry) => entry.status === "queued")
      ) {
        state.paused = true;
        state.pauseReason =
          outcome.status === "stopped"
            ? LOCAL_CLI_QUEUE_PAUSED_STOPPED
            : LOCAL_CLI_QUEUE_PAUSED_FAILED;
      }
      this.emitQueue(sessionId, state);
      if (state.paused) break;
    }
  }

  private async allocateSeq(sessionId: string): Promise<number> {
    let next = this.nextSeq.get(sessionId);
    if (next === undefined) {
      const existing = await this.store.readEvents(sessionId);
      next = (existing.at(-1)?.seq ?? 0) + 1;
    }
    this.nextSeq.set(sessionId, next + 1);
    return next;
  }

  private async emit(
    sessionId: string,
    turnId: string,
    type: LocalCliEventRecord["type"],
    payload: LocalCliEventRecord["payload"],
  ): Promise<LocalCliEventRecord> {
    const record = {
      seq: await this.allocateSeq(sessionId),
      session_id: sessionId,
      turn_id: turnId,
      timestamp: this.now().toISOString(),
      type,
      payload,
    } as LocalCliEventRecord;
    await this.store.appendEvent(record);
    this.sink.emit(record);
    return record;
  }

  private async finishTurn(
    sessionId: string,
    turnId: string,
    status: LocalCliTurnStatus,
    finishReason: "end_turn" | "cancelled" | "error",
    startedAt: number,
    usage: { input_tokens: number; output_tokens: number } | null,
  ): Promise<void> {
    const durationMs = Math.max(0, this.now().getTime() - startedAt);
    await this.emit(sessionId, turnId, "message_end", {
      finish_reason: finishReason,
      outcome:
        finishReason === "end_turn"
          ? "ok"
          : finishReason === "cancelled"
            ? "partial"
            : "error",
      duration_ms: durationMs,
      ...(usage
        ? {
            usage: {
              input_tokens: usage.input_tokens,
              output_tokens: usage.output_tokens,
              reasoning_tokens: 0,
              cache_hit_tokens: 0,
              cache_miss_tokens: 0,
            },
          }
        : {}),
    });
    const current = await this.store.getSession(sessionId);
    if (current) {
      await this.store.updateSession(sessionId, {
        lastStatus: status,
        turnCount: current.turnCount + 1,
        updatedAt: this.now().toISOString(),
      });
      await this.captureSnapshotBestEffort(sessionId, turnId);
    }
  }

  /** 受管 worktree 会话每轮结束后记录代码快照；失败不使本轮失败。 */
  private async captureSnapshotBestEffort(
    sessionId: string,
    turnId: string,
  ): Promise<void> {
    const session = await this.store.getSession(sessionId);
    if (!session?.worktree) return;
    try {
      const snapshot = await captureWorktreeSnapshot(
        session.worktree.path,
        sessionId,
        turnId,
      );
      const latest = await this.store.getSession(sessionId);
      if (!latest?.worktree) return;
      const snapshots = [
        ...(latest.snapshots ?? []).filter((item) => item.turnId !== turnId),
        {
          turnId,
          commit: snapshot.commit,
          createdAt: this.now().toISOString(),
        },
      ];
      await this.store.updateSession(sessionId, { snapshots });
    } catch (err) {
      console.error("[local-cli] failed to capture worktree snapshot", err);
    }
  }

  private async executeTurn(
    sessionId: string,
    turnId: string,
    prompt: string,
    locked?: { model?: string; effort?: string },
  ): Promise<TurnOutcome> {
    const startedAt = this.now().getTime();
    const controller = new AbortController();
    this.active.set(sessionId, { turnId, controller });
    let usage: { input_tokens: number; output_tokens: number } | null = null;
    let terminal = false;
    let status: LocalCliTurnStatus = "failed";
    let errorMessage: string | undefined;

    try {
      let session = await this.store.getSession(sessionId);
      if (!session) throw new Error("Local CLI session not found");
      if (!session.title) {
        session = await this.store.updateSession(sessionId, {
          title: titleFromPrompt(prompt),
          updatedAt: this.now().toISOString(),
        });
      }
      await this.emit(sessionId, turnId, "message_start", {
        message_id: turnId,
        conversation_id: sessionId,
        user_message_id: `${turnId}:user`,
        content: prompt,
      });
      const cliPrompt = session.rebuildContext
        ? buildContextPrompt(
            (await this.store.readEvents(sessionId)).filter(
              (record) => record.turn_id !== turnId,
            ),
            prompt,
          )
        : prompt;
      const forkFrom =
        !session.nativeSessionId && session.nativeForkFrom
          ? session.nativeForkFrom
          : undefined;

      const finish = async (
        nextStatus: LocalCliTurnStatus,
        reason: "end_turn" | "cancelled" | "error",
      ) => {
        if (terminal) return;
        terminal = true;
        status = nextStatus;
        await this.finishTurn(
          sessionId,
          turnId,
          nextStatus,
          reason,
          startedAt,
          usage,
        );
      };

      // 每轮 spawn 前按 Magpie 当前目录校验模型/档位；不可用或模型被移除时
      // 在启动 CLI 之前产出明确 error 事件并使本轮 failed，不回落原生默认模型或旧凭据。
      let selection: ValidatedSelection;
      try {
        selection = await this.validateSelection(
          session.agent,
          locked?.model ?? session.model,
          locked?.effort ?? session.effort,
        );
      } catch (err) {
        if (!(err instanceof MagpieError)) throw err;
        errorMessage = err.message;
        await this.emit(sessionId, turnId, "error", {
          code: err.eventCode,
          message: err.message,
        });
        await finish("failed", "error");
        return { status, error: err.message };
      }

      for await (const event of this.run(session.agent, {
        cwd: session.cwd,
        prompt: cliPrompt,
        ...(forkFrom
          ? { sessionId: forkFrom, forkSession: true }
          : session.nativeSessionId
            ? { sessionId: session.nativeSessionId }
            : {}),
        model: decorateModelForAgent(
          session.agent,
          selection.model,
          selection.row,
        ),
        ...(selection.effort ? { effort: selection.effort } : {}),
        provider: { kind: "magpie", origin: selection.origin },
        signal: controller.signal,
      })) {
        switch (event.type) {
          case "session": {
            if (!session.nativeSessionId || forkFrom) {
              session = await this.store.updateSession(sessionId, {
                nativeSessionId: event.sessionId,
                ...(session.rebuildContext ? { rebuildContext: false } : {}),
                ...(forkFrom ? { nativeForkFrom: undefined } : {}),
                updatedAt: this.now().toISOString(),
              });
            }
            break;
          }
          case "content_delta": {
            await this.emit(sessionId, turnId, "content_delta", {
              delta: event.delta,
            });
            break;
          }
          case "tool_use_start": {
            await this.emit(sessionId, turnId, "tool_use_start", {
              tool_call_id: event.tool_call_id,
              tool_name: event.tool_name,
              arguments: event.arguments,
            });
            break;
          }
          case "tool_use_end": {
            await this.emit(sessionId, turnId, "tool_use_end", {
              tool_call_id: event.tool_call_id,
              tool_name: event.tool_name,
              result: event.result,
              status: event.status,
            });
            break;
          }
          case "usage": {
            usage = {
              input_tokens: event.input_tokens,
              output_tokens: event.output_tokens,
            };
            break;
          }
          case "done": {
            await finish("completed", "end_turn");
            break;
          }
          case "stopped": {
            await finish("stopped", "cancelled");
            break;
          }
          case "error": {
            const message = describeCliError(event);
            errorMessage = message;
            await this.emit(sessionId, turnId, "error", {
              code: event.code,
              message,
            });
            await finish("failed", "error");
            break;
          }
        }
      }

      if (!terminal) {
        const message = describeCliError({ type: "error", code: "incomplete" });
        errorMessage = message;
        await this.emit(sessionId, turnId, "error", {
          code: "incomplete",
          message,
        });
        await finish("failed", "error");
      }
    } catch (err) {
      if (!terminal) {
        const message =
          err instanceof Error && err.message
            ? `本地 CLI 会话失败：${err.message}`
            : "本地 CLI 会话失败。";
        errorMessage = message;
        try {
          await this.emit(sessionId, turnId, "error", {
            code: "protocol",
            message,
          });
          status = "failed";
          await this.finishTurn(
            sessionId,
            turnId,
            "failed",
            "error",
            startedAt,
            usage,
          );
        } catch (emitErr) {
          console.error("[local-cli] failed to persist turn error", emitErr);
        }
        terminal = true;
      }
    } finally {
      const current = this.active.get(sessionId);
      if (current?.turnId === turnId) this.active.delete(sessionId);
    }
    return errorMessage ? { status, error: errorMessage } : { status };
  }
}

export function sessionDisplayTitle(meta: LocalCliSessionMeta): string {
  return meta.title || basename(meta.cwd) || "新会话";
}
