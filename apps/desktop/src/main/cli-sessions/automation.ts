import { spawn } from "node:child_process";
/**
 * 本地 CLI 自动化（cron 计划任务）与会话互联（会话间任务派发与结果回传）服务。
 *
 * - 自动化：定义持久化在 <root>/schedules.json；主进程定时器按 nextRunAt 触发，
 *   提示词任务把结果写回本地 CLI 会话（fresh / shared / pinned），命令任务执行 shell
 *   命令并记录输出尾部；每次触发（定时 / 手动）落运行记录（最多 30 条）。
 * - 会话互联：dispatchTask 把提示词派发给目标会话并追踪目标轮次；完成后提取结果，
 *   默认把结果作为一轮新消息回传到来源会话；任务持久化在 <root>/tasks.json（最多 200 条）。
 *
 * 约束：应用退出期间不补跑错过的触发；同一自动化不并发重复触发；非法输入直接拒绝。
 */
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  LOCAL_CLI_SCHEDULE_KINDS,
  LOCAL_CLI_SCHEDULE_REUSE_MODES,
  LOCAL_CLI_TASK_DELIVERY_HEADER,
  type LocalCliDispatchTaskInput,
  type LocalCliSchedule,
  type LocalCliScheduleCreateInput,
  type LocalCliScheduleKind,
  type LocalCliSchedulePatch,
  type LocalCliScheduleReuseMode,
  type LocalCliScheduleRun,
  type LocalCliScheduleRunStatus,
  type LocalCliScheduleStatePatch,
  type LocalCliTask,
  type LocalCliTaskStatus,
} from "@shared/local-cli-automation-contract";
import {
  LOCAL_CLI_AGENTS,
  type LocalCliAgent,
  type LocalCliEventRecord,
} from "@shared/local-cli-contract";
import { MagpieError, isValidModelId } from "../magpie-discovery";
import { killProcessTree, treeSpawnOptions } from "../proc-tree";
import { LocalCliAutomationStore } from "./automation-store";
import {
  cronErrorMessage,
  nextCronTime,
  nextOccurrenceMs,
  parseCron,
} from "./cron";
import type { CliSessionManager } from "./manager";

export const MAX_SCHEDULE_RUNS = 30;
export const MAX_TASKS = 200;
const MAX_PROMPT_CHARS = 32_000;
const MAX_COMMAND_CHARS = 4_000;
const MAX_NAME_CHARS = 80;
const MAX_TITLE_CHARS = 120;
const MAX_NOTE_CHARS = 200;
const MAX_OUTPUT_CHARS = 8_000;
const MAX_RESULT_CHARS = 4_000;
const MAX_CAPTURE_CHARS = 64 * 1024;
const MAX_FALLBACKS = 5;
const DEFAULT_TICK_INTERVAL_MS = 15_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 10 * 60_000;

const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const effortSyntax = /^[a-z][a-z0-9_-]{0,31}$/;

export function isSafeAutomationId(id: unknown): id is string {
  return typeof id === "string" && uuidPattern.test(id);
}

export interface FallbackAttempt {
  agent: LocalCliAgent;
  model?: string;
  effort?: string;
}

/** 解析 fallback 规格：`agent[:model][@effort]`。 */
export function parseFallbackSpec(spec: string): FallbackAttempt | null {
  if (typeof spec !== "string") return null;
  let rest = spec.trim();
  if (!rest) return null;
  let effort: string | undefined;
  const at = rest.lastIndexOf("@");
  if (at >= 0) {
    const suffix = rest.slice(at + 1);
    if (!effortSyntax.test(suffix)) return null;
    effort = suffix;
    rest = rest.slice(0, at);
  }
  const colon = rest.indexOf(":");
  const agent = colon === -1 ? rest : rest.slice(0, colon);
  const model = colon === -1 ? undefined : rest.slice(colon + 1);
  if (agent !== "claude" && agent !== "codex") return null;
  if (model !== undefined && (!model || !isValidModelId(model))) return null;
  return {
    agent,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
  };
}

export interface CommandResult {
  exitCode: number | null;
  output: string;
  timedOut?: boolean;
  stopped?: boolean;
  error?: string;
}

export type CommandRunner = (
  command: string,
  cwd: string,
  signal: AbortSignal,
) => Promise<CommandResult>;

export interface CliAutomationManagerOptions {
  manager: CliSessionManager;
  /** 自动化数据目录（<userData>/cli-sessions/automation 之类）。 */
  rootDir: string;
  now?: () => Date;
  tickIntervalMs?: number;
  /** 测试可关闭自动定时器，改为手动调用 tick()。 */
  autoStart?: boolean;
  validateWorkspace?: (cwd: string) => Promise<void> | void;
  runCommand?: CommandRunner;
  commandTimeoutMs?: number;
}

interface TurnOutcome {
  status: "completed" | "failed" | "stopped";
  text: string;
  error?: string;
}

interface RunOutcome {
  status: LocalCliScheduleRunStatus;
  patch: Partial<LocalCliScheduleRun>;
}

function tailText(value: string, max: number): string {
  if (value.length <= max) return value;
  return `…${value.slice(value.length - max)}`;
}

function cloneSchedule(schedule: LocalCliSchedule): LocalCliSchedule {
  return {
    ...schedule,
    ...(schedule.fallback ? { fallback: [...schedule.fallback] } : {}),
    runs: schedule.runs.map((run) => ({ ...run })),
  };
}

function cloneTask(task: LocalCliTask): LocalCliTask {
  return { ...task };
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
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
  if (!info.isDirectory()) throw new Error("工作区必须是目录");
}

function extractTurnOutcome(
  events: readonly LocalCliEventRecord[],
  turnId: string,
): TurnOutcome {
  const turnEvents = events.filter((event) => event.turn_id === turnId);
  const text = turnEvents
    .flatMap((event) =>
      event.type === "content_delta" ? [event.payload.delta] : [],
    )
    .join("")
    .trim();
  const end = [...turnEvents]
    .reverse()
    .find((event) => event.type === "message_end");
  const errorEvent = [...turnEvents]
    .reverse()
    .find((event) => event.type === "error");
  let status: TurnOutcome["status"] = "failed";
  if (end?.type === "message_end") {
    if (end.payload.finish_reason === "end_turn") status = "completed";
    else if (end.payload.finish_reason === "cancelled") status = "stopped";
  }
  const error =
    errorEvent?.type === "error"
      ? errorEvent.payload.message
      : status === "failed"
        ? "本地 CLI 会话失败。"
        : undefined;
  return { status, text, ...(error ? { error } : {}) };
}

function createDefaultCommandRunner(): CommandRunner {
  return (command, cwd, signal) =>
    new Promise<CommandResult>((resolvePromise) => {
      if (signal.aborted) {
        resolvePromise({ exitCode: null, output: "", stopped: true });
        return;
      }
      const child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
        ...treeSpawnOptions(),
      });
      let output = "";
      let settled = false;
      let stopped = false;
      const append = (chunk: Buffer | string) => {
        output += typeof chunk === "string" ? chunk : chunk.toString("utf8");
        if (output.length > MAX_CAPTURE_CHARS) {
          output = output.slice(output.length - MAX_CAPTURE_CHARS);
        }
      };
      const stop = () => {
        stopped = true;
        void killProcessTree(child);
      };
      signal.addEventListener("abort", stop, { once: true });
      const finish = (result: CommandResult) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", stop);
        resolvePromise({
          ...result,
          output: tailText(output, MAX_OUTPUT_CHARS),
        });
      };
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.once("error", (err) => {
        finish({ exitCode: null, output: "", error: err.message });
      });
      child.once("close", (code) => {
        finish({
          exitCode: code,
          output: "",
          ...(stopped ? { stopped: true } : {}),
        });
      });
    });
}

export class LocalCliAutomationService {
  private readonly manager: CliSessionManager;
  private readonly store: LocalCliAutomationStore;
  private readonly now: () => Date;
  private readonly validateWorkspace: (cwd: string) => Promise<void> | void;
  private readonly runCommand: CommandRunner;
  private readonly tickIntervalMs: number;
  private readonly commandTimeoutMs: number;
  private readonly autoStart: boolean;

  private schedules: LocalCliSchedule[] = [];
  private tasks: LocalCliTask[] = [];
  private loaded: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private readonly scheduleListeners = new Set<
    (schedules: LocalCliSchedule[]) => void
  >();
  private readonly taskListeners = new Set<(task: LocalCliTask) => void>();
  private readonly runningSchedules = new Map<
    string,
    Promise<LocalCliScheduleRun>
  >();
  private readonly activeCommands = new Map<string, AbortController>();
  private readonly turnWaiters = new Map<string, Set<() => void>>();
  private readonly taskTurnIndex = new Map<string, string>();
  private readonly taskSettledWaiters = new Map<string, Set<() => void>>();
  private readonly unsubscribeSink: () => void;

  constructor(options: CliAutomationManagerOptions) {
    this.manager = options.manager;
    this.store = new LocalCliAutomationStore(options.rootDir);
    this.now = options.now ?? (() => new Date());
    this.validateWorkspace =
      options.validateWorkspace ?? defaultValidateWorkspace;
    this.runCommand = options.runCommand ?? createDefaultCommandRunner();
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.commandTimeoutMs =
      options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.autoStart = options.autoStart !== false;
    this.unsubscribeSink = this.manager.sink.subscribe((record) => {
      this.onCliEvent(record);
    });
    if (this.autoStart) {
      this.timer = setInterval(() => {
        void this.tick().catch((err) => {
          console.error("[local-cli] automation tick failed", err);
        });
      }, this.tickIntervalMs);
      this.timer.unref?.();
    }
  }

  // ---------------------------------------------------------------- loading

  private ensureLoaded(): Promise<void> {
    if (!this.loaded) {
      this.loaded = this.load();
    }
    return this.loaded;
  }

  private async load(): Promise<void> {
    const schedules = await this.store.loadSchedules();
    const tasks = await this.store.loadTasks();
    const nowMs = this.now().getTime();
    let schedulesChanged = false;
    for (const schedule of schedules) {
      if (
        schedule.enabled &&
        !schedule.archived &&
        (!schedule.nextRunAt || Date.parse(schedule.nextRunAt) < nowMs)
      ) {
        schedule.nextRunAt = this.computeNextRunAt(schedule.cron, nowMs);
        schedulesChanged = true;
      }
      if (!Array.isArray(schedule.runs)) schedule.runs = [];
    }
    this.schedules = schedules;
    this.tasks = tasks;
    this.indexTaskTurns();
    if (schedulesChanged) {
      await this.store.saveSchedules(this.schedules);
    }
  }

  private indexTaskTurns(): void {
    for (const task of this.tasks) {
      this.taskTurnIndex.set(`${task.toSessionId}#${task.turnId}`, task.id);
    }
  }

  // ------------------------------------------------------------- listeners

  subscribeSchedules(
    listener: (schedules: LocalCliSchedule[]) => void,
  ): () => void {
    this.scheduleListeners.add(listener);
    return () => {
      this.scheduleListeners.delete(listener);
    };
  }

  subscribeTasks(listener: (task: LocalCliTask) => void): () => void {
    this.taskListeners.add(listener);
    return () => {
      this.taskListeners.delete(listener);
    };
  }

  private emitSchedules(): void {
    const snapshot = this.sortedSchedules().map(cloneSchedule);
    for (const listener of [...this.scheduleListeners]) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error("[local-cli] schedule listener failed", err);
      }
    }
  }

  private emitTask(task: LocalCliTask): void {
    const snapshot = cloneTask(task);
    for (const listener of [...this.taskListeners]) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error("[local-cli] task listener failed", err);
      }
    }
    if (this.isTaskSettled(task)) {
      const waiters = this.taskSettledWaiters.get(task.id);
      if (waiters) {
        this.taskSettledWaiters.delete(task.id);
        for (const resolve of waiters) resolve();
      }
    }
  }

  // ------------------------------------------------------------- schedules

  private sortedSchedules(): LocalCliSchedule[] {
    return this.schedules.slice().sort((a, b) => {
      if (a.archived !== b.archived) return a.archived ? 1 : -1;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const aNext = a.nextRunAt
        ? Date.parse(a.nextRunAt)
        : Number.POSITIVE_INFINITY;
      const bNext = b.nextRunAt
        ? Date.parse(b.nextRunAt)
        : Number.POSITIVE_INFINITY;
      if (aNext !== bNext) return aNext - bNext;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  async listSchedules(): Promise<LocalCliSchedule[]> {
    await this.ensureLoaded();
    return this.sortedSchedules().map(cloneSchedule);
  }

  private computeNextRunAt(cron: string, fromMs: number): string | null {
    const result = nextCronTime(cron, fromMs);
    return result.ok ? new Date(result.next).toISOString() : null;
  }

  private requireCron(cron: unknown): string {
    if (typeof cron !== "string" || !cron.trim()) {
      throw new Error("cron 表达式不能为空");
    }
    const trimmed = cron.trim();
    const parsed = parseCron(trimmed);
    if (!parsed.ok) throw new Error(cronErrorMessage(parsed.error));
    if (nextOccurrenceMs(parsed.spec, this.now().getTime()) === null) {
      throw new Error(cronErrorMessage("cron-never"));
    }
    return trimmed;
  }

  private validateName(name: unknown, excludeId?: string): string {
    if (typeof name !== "string" || !name.trim()) {
      throw new Error("自动化名称不能为空");
    }
    const trimmed = name.trim();
    if (trimmed.length > MAX_NAME_CHARS) {
      throw new Error(`自动化名称不能超过 ${MAX_NAME_CHARS} 个字符`);
    }
    const clash = this.schedules.some(
      (item) =>
        item.id !== excludeId &&
        item.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (clash) throw new Error(`同名自动化已存在：${trimmed}`);
    return trimmed;
  }

  private normalizeTitle(title: unknown, fallback: string): string {
    if (typeof title !== "string" || !title.trim()) return fallback;
    const trimmed = title.trim();
    if (trimmed.length > MAX_TITLE_CHARS) {
      throw new Error(`自动化标题不能超过 ${MAX_TITLE_CHARS} 个字符`);
    }
    return trimmed;
  }

  private validateModel(model: unknown): string {
    if (model === undefined || model === null || model === "") {
      throw new MagpieError("model_required");
    }
    if (typeof model !== "string" || !isValidModelId(model)) {
      throw new Error("模型名无效（需为 Magpie 当前目录中的模型 ID）");
    }
    return model;
  }

  private validateEffort(effort: unknown): string | undefined {
    if (effort === undefined || effort === null || effort === "")
      return undefined;
    if (typeof effort !== "string" || !effortSyntax.test(effort)) {
      throw new Error("推理强度无效（需为所选模型支持的档位）");
    }
    return effort;
  }

  /** 主任务与 fallback 的模型/档位都必须属于 Magpie 当前目录。 */
  private async validateScheduleSelection(
    agent: LocalCliAgent,
    model: string,
    effort: string | undefined,
    fallback: string[] | undefined,
  ): Promise<void> {
    await this.manager.validateSelection(agent, model, effort);
    for (const spec of fallback ?? []) {
      const attempt = parseFallbackSpec(spec);
      if (!attempt) continue;
      if (!attempt.model) {
        throw new MagpieError(
          "model_required",
          `fallback 必须指定 Magpie 模型：${spec}（应为 agent:model[@effort]）`,
        );
      }
      await this.manager.validateSelection(
        attempt.agent,
        attempt.model,
        attempt.effort,
      );
    }
  }

  private validateFallback(fallback: unknown): string[] | undefined {
    if (fallback === undefined || fallback === null) return undefined;
    if (!Array.isArray(fallback)) throw new Error("fallback 必须是字符串数组");
    const normalized: string[] = [];
    for (const item of fallback) {
      if (typeof item !== "string")
        throw new Error("fallback 必须是字符串数组");
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (!parseFallbackSpec(trimmed)) {
        throw new Error(
          `fallback 格式无效：${trimmed}（应为 agent[:model][@effort]）`,
        );
      }
      if (!normalized.includes(trimmed)) normalized.push(trimmed);
    }
    if (normalized.length > MAX_FALLBACKS) {
      throw new Error(`fallback 最多 ${MAX_FALLBACKS} 项`);
    }
    return normalized.length > 0 ? normalized : undefined;
  }

  private resolveReuseMode(mode: unknown): LocalCliScheduleReuseMode {
    if (mode === undefined || mode === null) return "fresh";
    if (
      typeof mode !== "string" ||
      !(LOCAL_CLI_SCHEDULE_REUSE_MODES as readonly string[]).includes(mode)
    ) {
      throw new Error("会话复用策略无效（fresh/shared/pinned）");
    }
    return mode as LocalCliScheduleReuseMode;
  }

  private async validatePinnedSession(
    sessionKey: unknown,
    agent: LocalCliAgent,
  ): Promise<string> {
    if (!isSafeAutomationId(sessionKey)) {
      throw new Error("pinned 策略需要提供有效的会话 ID");
    }
    let detail: Awaited<ReturnType<CliSessionManager["detail"]>>;
    try {
      detail = await this.manager.detail(sessionKey);
    } catch {
      throw new Error("绑定的本地会话不存在");
    }
    if (detail.session.agent !== agent) {
      throw new Error("绑定会话的 CLI 类型与自动化不一致");
    }
    return sessionKey;
  }

  async createSchedule(
    input: LocalCliScheduleCreateInput,
  ): Promise<LocalCliSchedule> {
    await this.ensureLoaded();
    if (!input || typeof input !== "object") {
      throw new Error("Invalid schedule input");
    }
    const kind =
      input.kind ??
      (typeof input.command === "string" && !input.prompt
        ? "command"
        : "prompt");
    if (!(LOCAL_CLI_SCHEDULE_KINDS as readonly string[]).includes(kind)) {
      throw new Error("自动化类型无效（prompt/command）");
    }
    const name = this.validateName(input.name);
    const title = this.normalizeTitle(input.title, name);
    const cron = this.requireCron(input.cron);
    const once = input.once === true;
    const enabled = input.enabled !== false;
    const nowMs = this.now().getTime();
    const timestamp = this.now().toISOString();

    if (kind === "prompt") {
      if (typeof input.prompt !== "string" || !input.prompt.trim()) {
        throw new Error("提示词不能为空");
      }
      if (input.prompt.length > MAX_PROMPT_CHARS) {
        throw new Error(`提示词不能超过 ${MAX_PROMPT_CHARS} 个字符`);
      }
      if (typeof input.cwd !== "string" || !input.cwd.trim()) {
        throw new Error("提示词自动化需要指定工作区");
      }
      await this.validateWorkspace(input.cwd);
      const agent = input.agent ?? "claude";
      if (!LOCAL_CLI_AGENTS.includes(agent)) {
        throw new Error("不支持的 CLI 类型");
      }
      const model = this.validateModel(input.model);
      const effort = this.validateEffort(input.effort);
      const fallback = this.validateFallback(input.fallback);
      await this.validateScheduleSelection(agent, model, effort, fallback);
      const reuseSession = this.resolveReuseMode(input.reuseSession);
      const sessionKey =
        reuseSession === "pinned"
          ? await this.validatePinnedSession(input.sessionKey, agent)
          : undefined;
      const schedule: LocalCliSchedule = {
        id: randomUUID(),
        name,
        title,
        kind,
        cron,
        cwd: resolve(input.cwd),
        prompt: input.prompt,
        agent,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(fallback ? { fallback } : {}),
        once,
        reuseSession,
        ...(sessionKey ? { sessionKey } : {}),
        enabled,
        archived: false,
        createdAt: timestamp,
        updatedAt: timestamp,
        nextRunAt: enabled ? this.computeNextRunAt(cron, nowMs) : null,
        runs: [],
      };
      this.schedules.push(schedule);
      await this.store.saveSchedules(this.schedules);
      this.emitSchedules();
      return cloneSchedule(schedule);
    }

    if (typeof input.command !== "string" || !input.command.trim()) {
      throw new Error("命令不能为空");
    }
    if (input.command.length > MAX_COMMAND_CHARS) {
      throw new Error(`命令不能超过 ${MAX_COMMAND_CHARS} 个字符`);
    }
    let cwd: string | undefined;
    if (typeof input.cwd === "string" && input.cwd.trim()) {
      await this.validateWorkspace(input.cwd);
      cwd = resolve(input.cwd);
    }
    const schedule: LocalCliSchedule = {
      id: randomUUID(),
      name,
      title,
      kind: "command",
      cron,
      ...(cwd ? { cwd } : {}),
      command: input.command,
      once,
      reuseSession: "fresh",
      enabled,
      archived: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      nextRunAt: enabled ? this.computeNextRunAt(cron, nowMs) : null,
      runs: [],
    };
    this.schedules.push(schedule);
    await this.store.saveSchedules(this.schedules);
    this.emitSchedules();
    return cloneSchedule(schedule);
  }

  async updateSchedule(
    id: string,
    patch: LocalCliSchedulePatch,
  ): Promise<LocalCliSchedule> {
    await this.ensureLoaded();
    if (!isSafeAutomationId(id)) throw new Error("Invalid scheduleId");
    if (!patch || typeof patch !== "object") {
      throw new Error("Invalid schedule patch");
    }
    const existing = this.schedules.find((item) => item.id === id);
    if (!existing) throw new Error("未找到指定自动化");

    const kindPatch = patch.kind;
    if (
      kindPatch !== undefined &&
      !(LOCAL_CLI_SCHEDULE_KINDS as readonly string[]).includes(kindPatch)
    ) {
      throw new Error("自动化类型无效（prompt/command）");
    }
    const kind: LocalCliScheduleKind = kindPatch ?? existing.kind;
    const name =
      patch.name !== undefined
        ? this.validateName(patch.name, id)
        : existing.name;
    const title =
      patch.title !== undefined
        ? this.normalizeTitle(patch.title, name)
        : existing.title;
    const cron =
      patch.cron !== undefined ? this.requireCron(patch.cron) : existing.cron;
    const once = patch.once !== undefined ? patch.once === true : existing.once;
    const archived = existing.archived;
    const enabled =
      patch.enabled !== undefined ? patch.enabled === true : existing.enabled;
    if (archived && enabled) {
      throw new Error("已归档的自动化需先取消归档再启用");
    }
    const nowMs = this.now().getTime();
    const timestamp = this.now().toISOString();
    const next: LocalCliSchedule = {
      ...existing,
      kind,
      name,
      title,
      cron,
      once,
      enabled,
      updatedAt: timestamp,
      runs: existing.runs,
    };

    if (kind === "prompt") {
      const prompt =
        patch.prompt !== undefined ? patch.prompt : existing.prompt;
      if (typeof prompt !== "string" || !prompt.trim()) {
        throw new Error("提示词不能为空");
      }
      if (prompt.length > MAX_PROMPT_CHARS) {
        throw new Error(`提示词不能超过 ${MAX_PROMPT_CHARS} 个字符`);
      }
      const rawCwd =
        patch.cwd !== undefined
          ? patch.cwd
          : existing.kind === "prompt"
            ? existing.cwd
            : undefined;
      if (typeof rawCwd !== "string" || !rawCwd.trim()) {
        throw new Error("提示词自动化需要指定工作区");
      }
      await this.validateWorkspace(rawCwd);
      const agent =
        patch.agent !== undefined ? patch.agent : (existing.agent ?? "claude");
      if (!LOCAL_CLI_AGENTS.includes(agent)) {
        throw new Error("不支持的 CLI 类型");
      }
      const model =
        patch.model !== undefined
          ? this.validateModel(patch.model)
          : this.validateModel(existing.model);
      const effort =
        patch.effort !== undefined
          ? this.validateEffort(patch.effort)
          : this.validateEffort(existing.effort);
      const fallback =
        patch.fallback !== undefined
          ? this.validateFallback(patch.fallback)
          : this.validateFallback(existing.fallback);
      await this.validateScheduleSelection(agent, model, effort, fallback);
      const reuseSession =
        patch.reuseSession !== undefined
          ? this.resolveReuseMode(patch.reuseSession)
          : existing.reuseSession;
      const sessionKey =
        reuseSession === "pinned"
          ? await this.validatePinnedSession(
              patch.sessionKey !== undefined
                ? patch.sessionKey
                : existing.sessionKey,
              agent,
            )
          : undefined;
      next.cwd = resolve(rawCwd);
      next.prompt = prompt;
      next.agent = agent;
      next.model = model;
      next.effort = effort;
      next.fallback = fallback;
      next.reuseSession = reuseSession;
      next.sessionKey = sessionKey;
      next.command = undefined;
      const sessionBindingChanged =
        existing.agent !== agent ||
        existing.cwd !== next.cwd ||
        existing.model !== model ||
        existing.effort !== effort ||
        existing.reuseSession !== reuseSession;
      if (reuseSession !== "shared" || sessionBindingChanged) {
        next.sharedSessionId = undefined;
      }
    } else {
      const command =
        patch.command !== undefined ? patch.command : existing.command;
      if (typeof command !== "string" || !command.trim()) {
        throw new Error("命令不能为空");
      }
      if (command.length > MAX_COMMAND_CHARS) {
        throw new Error(`命令不能超过 ${MAX_COMMAND_CHARS} 个字符`);
      }
      let cwd: string | undefined;
      if (patch.cwd !== undefined) {
        if (patch.cwd?.trim()) {
          await this.validateWorkspace(patch.cwd);
          cwd = resolve(patch.cwd);
        }
      } else if (existing.kind === "command" && existing.cwd) {
        cwd = existing.cwd;
      }
      next.command = command;
      next.cwd = cwd;
      next.prompt = undefined;
      next.agent = undefined;
      next.model = undefined;
      next.effort = undefined;
      next.fallback = undefined;
      next.reuseSession = "fresh";
      next.sessionKey = undefined;
      next.sharedSessionId = undefined;
    }

    const timingChanged =
      patch.cron !== undefined ||
      patch.enabled !== undefined ||
      patch.kind !== undefined;
    if (!next.enabled || next.archived) {
      next.nextRunAt = null;
    } else if (timingChanged || !next.nextRunAt) {
      next.nextRunAt = this.computeNextRunAt(next.cron, nowMs);
    }

    const index = this.schedules.findIndex((item) => item.id === id);
    this.schedules[index] = next;
    await this.store.saveSchedules(this.schedules);
    this.emitSchedules();
    return cloneSchedule(next);
  }

  async setScheduleState(
    id: string,
    patch: LocalCliScheduleStatePatch,
  ): Promise<LocalCliSchedule> {
    await this.ensureLoaded();
    if (!isSafeAutomationId(id)) throw new Error("Invalid scheduleId");
    if (!patch || typeof patch !== "object") {
      throw new Error("Invalid schedule state patch");
    }
    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
      throw new Error("Invalid enabled flag");
    }
    if (patch.archived !== undefined && typeof patch.archived !== "boolean") {
      throw new Error("Invalid archived flag");
    }
    const schedule = this.schedules.find((item) => item.id === id);
    if (!schedule) throw new Error("未找到指定自动化");
    const nowMs = this.now().getTime();
    if (patch.archived === true) {
      schedule.archived = true;
      schedule.enabled = false;
      schedule.nextRunAt = null;
    } else if (patch.archived === false) {
      schedule.archived = false;
      schedule.enabled = false;
      schedule.nextRunAt = null;
    } else if (patch.enabled === true) {
      if (schedule.archived) {
        throw new Error("已归档的自动化需先取消归档再启用");
      }
      if (!schedule.enabled) {
        schedule.enabled = true;
        schedule.nextRunAt = this.computeNextRunAt(schedule.cron, nowMs);
      }
    } else if (patch.enabled === false) {
      schedule.enabled = false;
      schedule.nextRunAt = null;
    }
    schedule.updatedAt = this.now().toISOString();
    await this.store.saveSchedules(this.schedules);
    this.emitSchedules();
    return cloneSchedule(schedule);
  }

  async deleteSchedule(id: string): Promise<{ id: string }> {
    await this.ensureLoaded();
    if (!isSafeAutomationId(id)) throw new Error("Invalid scheduleId");
    const index = this.schedules.findIndex((item) => item.id === id);
    if (index < 0) throw new Error("未找到指定自动化");
    if (this.runningSchedules.has(id)) {
      throw new Error("该自动化正在运行，请等待结束后再删除");
    }
    this.schedules.splice(index, 1);
    await this.store.saveSchedules(this.schedules);
    this.emitSchedules();
    return { id };
  }

  /** 立即触发一次（忽略时钟），等待执行结束并返回最终运行记录。 */
  async runScheduleNow(
    id: string,
    note?: string,
  ): Promise<LocalCliScheduleRun> {
    await this.ensureLoaded();
    if (!isSafeAutomationId(id)) throw new Error("Invalid scheduleId");
    const schedule = this.schedules.find((item) => item.id === id);
    if (!schedule) throw new Error("未找到指定自动化");
    if (schedule.archived) {
      throw new Error("已归档的自动化需先取消归档再运行");
    }
    if (this.runningSchedules.has(id)) {
      throw new Error("该自动化正在运行，请稍后再试");
    }
    let normalizedNote: string | undefined;
    if (note !== undefined && note !== null && note !== "") {
      if (typeof note !== "string") throw new Error("Invalid note");
      const trimmed = note.trim();
      if (trimmed.length > MAX_NOTE_CHARS) {
        throw new Error(`触发原因不能超过 ${MAX_NOTE_CHARS} 个字符`);
      }
      normalizedNote = trimmed || undefined;
    }
    return this.fire(schedule, "manual", normalizedNote);
  }

  /** 调度器轮询：按 nextRunAt 触发到期的 enabled 自动化。 */
  async tick(): Promise<void> {
    await this.ensureLoaded();
    if (this.shuttingDown) return;
    const nowMs = this.now().getTime();
    let dirty = false;
    for (const schedule of this.schedules) {
      if (!schedule.enabled || schedule.archived) continue;
      if (!schedule.nextRunAt) {
        schedule.nextRunAt = this.computeNextRunAt(schedule.cron, nowMs);
        dirty = true;
        continue;
      }
      if (Date.parse(schedule.nextRunAt) > nowMs) continue;
      if (this.runningSchedules.has(schedule.id)) continue;
      void this.fire(schedule, "schedule", "定时触发").catch((err) => {
        console.error("[local-cli] scheduled run failed", err);
      });
    }
    if (dirty) {
      await this.store.saveSchedules(this.schedules);
      this.emitSchedules();
    }
  }

  private fire(
    schedule: LocalCliSchedule,
    trigger: "schedule" | "manual",
    note?: string,
  ): Promise<LocalCliScheduleRun> {
    const promise = this.executeSchedule(schedule, trigger, note);
    this.runningSchedules.set(schedule.id, promise);
    void promise.finally(() => {
      if (this.runningSchedules.get(schedule.id) === promise) {
        this.runningSchedules.delete(schedule.id);
      }
    });
    return promise;
  }

  private async executeSchedule(
    schedule: LocalCliSchedule,
    trigger: "schedule" | "manual",
    note?: string,
  ): Promise<LocalCliScheduleRun> {
    const startedMs = this.now().getTime();
    const timestamp = this.now().toISOString();
    const run: LocalCliScheduleRun = {
      id: randomUUID(),
      at: timestamp,
      trigger,
      ...(note ? { note } : {}),
      status: "running",
      startedAt: timestamp,
    };
    schedule.runs.unshift(run);
    while (schedule.runs.length > MAX_SCHEDULE_RUNS) schedule.runs.pop();
    schedule.lastRunAt = timestamp;
    schedule.updatedAt = timestamp;
    if (schedule.once) {
      schedule.enabled = false;
      schedule.nextRunAt = null;
    } else if (trigger === "schedule") {
      schedule.nextRunAt = this.computeNextRunAt(schedule.cron, startedMs);
    }
    await this.store.saveSchedules(this.schedules);
    this.emitSchedules();

    let outcome: RunOutcome;
    try {
      outcome =
        schedule.kind === "command"
          ? await this.runCommandSchedule(schedule, run)
          : await this.runPromptSchedule(schedule, run);
    } catch (err) {
      outcome = {
        status: "failed",
        patch: { error: errorText(err, "自动化执行失败") },
      };
    }
    const finishedMs = this.now().getTime();
    Object.assign(run, outcome.patch, {
      status: outcome.status,
      finishedAt: new Date(finishedMs).toISOString(),
      durationMs: Math.max(0, finishedMs - startedMs),
    });
    schedule.updatedAt = new Date(finishedMs).toISOString();
    await this.store.saveSchedules(this.schedules);
    this.emitSchedules();
    return { ...run };
  }

  private async runPromptSchedule(
    schedule: LocalCliSchedule,
    run: LocalCliScheduleRun,
  ): Promise<RunOutcome> {
    const prompt = schedule.prompt ?? "";
    const primary: FallbackAttempt = {
      agent: schedule.agent ?? "claude",
      ...(schedule.model ? { model: schedule.model } : {}),
      ...(schedule.effort ? { effort: schedule.effort } : {}),
    };
    const attempts: FallbackAttempt[] = [primary];
    for (const spec of schedule.fallback ?? []) {
      const parsed = parseFallbackSpec(spec);
      if (parsed) attempts.push(parsed);
    }
    let lastError = "提示词自动化执行失败";
    for (let index = 0; index < attempts.length; index += 1) {
      const attempt = attempts[index];
      try {
        let sessionId: string;
        if (
          index === 0 &&
          schedule.reuseSession === "pinned" &&
          schedule.sessionKey
        ) {
          const target = await this.manager.detail(schedule.sessionKey);
          if (target.session.agent !== attempt.agent) {
            throw new Error("绑定会话的 CLI 类型与自动化不一致");
          }
          sessionId = schedule.sessionKey;
        } else if (index === 0 && schedule.reuseSession === "shared") {
          sessionId = await this.resolveSharedSession(schedule, attempt);
        } else {
          const created = await this.manager.create({
            agent: attempt.agent,
            cwd: schedule.cwd ?? homedir(),
            ...(attempt.model ? { model: attempt.model } : {}),
            ...(attempt.effort ? { effort: attempt.effort } : {}),
          });
          sessionId = created.session.id;
        }
        run.sessionId = sessionId;
        run.agent = attempt.agent;
        if (attempt.model) run.model = attempt.model;
        if (attempt.effort) run.effort = attempt.effort;
        const sent = await this.manager.send(sessionId, prompt);
        run.turnId = sent.turnId;
        const outcome = await this.waitForTurnOutcome(sessionId, sent.turnId);
        if (outcome.status === "completed") {
          return {
            status: "completed",
            patch: { result: tailText(outcome.text, MAX_RESULT_CHARS) },
          };
        }
        if (outcome.status === "stopped") {
          return {
            status: "stopped",
            patch: {
              result: tailText(outcome.text, MAX_RESULT_CHARS),
              error: outcome.error ?? "轮次已停止",
            },
          };
        }
        lastError = outcome.error ?? "本地 CLI 会话失败。";
      } catch (err) {
        lastError = errorText(err, "提示词自动化执行失败");
      }
    }
    return { status: "failed", patch: { error: lastError } };
  }

  private async resolveSharedSession(
    schedule: LocalCliSchedule,
    attempt: FallbackAttempt,
  ): Promise<string> {
    if (schedule.sharedSessionId) {
      try {
        const detail = await this.manager.detail(schedule.sharedSessionId);
        if (detail.session.agent === attempt.agent) {
          return schedule.sharedSessionId;
        }
      } catch {
        // 共享会话已不存在，重新创建。
      }
    }
    const created = await this.manager.create({
      agent: attempt.agent,
      cwd: schedule.cwd ?? homedir(),
      ...(attempt.model ? { model: attempt.model } : {}),
      ...(attempt.effort ? { effort: attempt.effort } : {}),
    });
    schedule.sharedSessionId = created.session.id;
    return created.session.id;
  }

  private async runCommandSchedule(
    schedule: LocalCliSchedule,
    run: LocalCliScheduleRun,
  ): Promise<RunOutcome> {
    const cwd = schedule.cwd ?? homedir();
    const command = schedule.command ?? "";
    const controller = new AbortController();
    this.activeCommands.set(run.id, controller);
    let timedOut = false;
    const timeoutMs = this.commandTimeoutMs;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();
    try {
      const result = await this.runCommand(command, cwd, controller.signal);
      const patch: Partial<LocalCliScheduleRun> = {
        output: tailText(result.output, MAX_OUTPUT_CHARS),
        ...(typeof result.exitCode === "number"
          ? { exitCode: result.exitCode }
          : {}),
      };
      if (timedOut || result.timedOut) {
        return {
          status: "failed",
          patch: {
            ...patch,
            error: `命令执行超时（超过 ${Math.max(1, Math.round(timeoutMs / 60_000))} 分钟）`,
          },
        };
      }
      if (result.stopped || this.shuttingDown) {
        return { status: "stopped", patch: { ...patch, error: "命令已中止" } };
      }
      if (result.error) {
        return { status: "failed", patch: { ...patch, error: result.error } };
      }
      if (result.exitCode === 0) {
        return { status: "completed", patch };
      }
      return {
        status: "failed",
        patch: {
          ...patch,
          error:
            typeof result.exitCode === "number"
              ? `命令退出码 ${result.exitCode}`
              : "命令未正常退出",
        },
      };
    } finally {
      clearTimeout(timer);
      this.activeCommands.delete(run.id);
    }
  }

  // ------------------------------------------------------- turn waiters

  private onCliEvent(record: LocalCliEventRecord): void {
    if (record.type === "message_end") {
      const key = `${record.session_id}#${record.turn_id}`;
      const waiters = this.turnWaiters.get(key);
      if (waiters) {
        this.turnWaiters.delete(key);
        for (const resolve of waiters) resolve();
      }
    }
    if (record.type === "message_start") {
      const key = `${record.session_id}#${record.turn_id}`;
      const taskId = this.taskTurnIndex.get(key);
      if (taskId) {
        const task = this.tasks.find((item) => item.id === taskId);
        if (task && task.status === "queued") {
          task.status = "running";
          task.startedAt = this.now().toISOString();
          void this.store
            .saveTasks(this.tasks)
            .then(() => this.emitTask(task))
            .catch((err) => {
              console.error("[local-cli] task persist failed", err);
            });
        }
      }
    }
  }

  private async waitForTurnOutcome(
    sessionId: string,
    turnId: string,
  ): Promise<TurnOutcome> {
    const hasEnd = (events: readonly LocalCliEventRecord[]) =>
      events.some(
        (event) => event.type === "message_end" && event.turn_id === turnId,
      );
    const detail = await this.manager.detail(sessionId);
    if (!hasEnd(detail.events)) {
      const key = `${sessionId}#${turnId}`;
      await new Promise<void>((resolve, reject) => {
        const set = this.turnWaiters.get(key) ?? new Set<() => void>();
        set.add(resolve);
        this.turnWaiters.set(key, set);
        // 注册后再查一次，关闭「事件刚结束」的竞态（JSONL 先于广播落盘）。
        this.manager
          .detail(sessionId)
          .then((latest) => {
            if (hasEnd(latest.events)) {
              const current = this.turnWaiters.get(key);
              current?.delete(resolve);
              resolve();
            }
          })
          .catch(reject);
      });
    }
    const latest = await this.manager.detail(sessionId);
    return extractTurnOutcome(latest.events, turnId);
  }

  // ---------------------------------------------------------------- tasks

  private async requireSession(
    sessionId: string,
    label: string,
  ): Promise<void> {
    try {
      await this.manager.detail(sessionId);
    } catch {
      throw new Error(`${label}不存在`);
    }
  }

  private isTaskSettled(task: LocalCliTask): boolean {
    if (!task.finishedAt) return false;
    if (task.deliverResult && !task.delivered && !task.deliveryError) {
      return false;
    }
    return true;
  }

  async dispatchTask(input: LocalCliDispatchTaskInput): Promise<LocalCliTask> {
    await this.ensureLoaded();
    if (!input || typeof input !== "object") {
      throw new Error("Invalid task input");
    }
    const { fromSessionId, toSessionId, prompt } = input;
    if (!isSafeAutomationId(fromSessionId)) {
      throw new Error("Invalid fromSessionId");
    }
    if (!isSafeAutomationId(toSessionId)) {
      throw new Error("Invalid toSessionId");
    }
    if (fromSessionId === toSessionId) {
      throw new Error("不能把任务派发给来源会话自己");
    }
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("任务内容不能为空");
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      throw new Error(`任务内容不能超过 ${MAX_PROMPT_CHARS} 个字符`);
    }
    if (
      input.deliverResult !== undefined &&
      typeof input.deliverResult !== "boolean"
    ) {
      throw new Error("Invalid deliverResult flag");
    }
    const deliverResult = input.deliverResult !== false;
    await this.requireSession(fromSessionId, "来源会话");
    await this.requireSession(toSessionId, "目标会话");
    const sent = await this.manager.send(toSessionId, prompt);
    const timestamp = this.now().toISOString();
    const task: LocalCliTask = {
      id: randomUUID(),
      fromSessionId,
      toSessionId,
      prompt,
      status: sent.queued ? "queued" : "running",
      createdAt: timestamp,
      ...(sent.queued ? {} : { startedAt: timestamp }),
      turnId: sent.turnId,
      queueId: sent.queueId,
      deliverResult,
      delivered: false,
    };
    this.tasks.unshift(task);
    while (this.tasks.length > MAX_TASKS) this.tasks.pop();
    this.taskTurnIndex.set(`${toSessionId}#${sent.turnId}`, task.id);
    await this.store.saveTasks(this.tasks);
    this.emitTask(task);
    void this.completeTask(task.id).catch((err) => {
      console.error("[local-cli] task completion failed", err);
    });
    return cloneTask(task);
  }

  private async completeTask(taskId: string): Promise<void> {
    const task = this.tasks.find((item) => item.id === taskId);
    if (!task) return;
    let outcome: TurnOutcome;
    try {
      outcome = await this.waitForTurnOutcome(task.toSessionId, task.turnId);
    } catch (err) {
      outcome = {
        status: "failed",
        text: "",
        error: errorText(err, "目标会话执行失败"),
      };
    }
    const finishedIso = this.now().toISOString();
    task.status = outcome.status satisfies LocalCliTaskStatus;
    task.finishedAt = finishedIso;
    if (outcome.text) task.result = tailText(outcome.text, MAX_RESULT_CHARS);
    if (outcome.status !== "completed") {
      task.error = outcome.error ?? "目标会话执行失败";
    }
    await this.store.saveTasks(this.tasks);
    this.emitTask(task);

    if (task.deliverResult && !this.shuttingDown) {
      const statusLabel =
        task.status === "completed"
          ? "已完成"
          : task.status === "stopped"
            ? "已停止"
            : "失败";
      const body =
        task.result && task.error
          ? `${task.result}\n（错误：${task.error}）`
          : (task.result ?? task.error ?? "（无文本输出）");
      const message = [
        LOCAL_CLI_TASK_DELIVERY_HEADER,
        `任务：${task.id}`,
        `来源会话：${task.fromSessionId}`,
        `目标会话：${task.toSessionId}`,
        `状态：${statusLabel}`,
        "结果：",
        body,
      ].join("\n");
      try {
        const sent = await this.manager.send(task.fromSessionId, message);
        task.deliveryTurnId = sent.turnId;
        // 等回传轮结束，调用方（waitForTask / UI）看到 delivered 时结果已完整落盘。
        await this.waitForTurnOutcome(task.fromSessionId, sent.turnId);
        task.delivered = true;
      } catch (err) {
        task.deliveryError = errorText(err, "结果回传失败");
      }
      await this.store.saveTasks(this.tasks);
      this.emitTask(task);
    }
  }

  async listTasks(sessionId?: string): Promise<LocalCliTask[]> {
    await this.ensureLoaded();
    if (sessionId !== undefined && !isSafeAutomationId(sessionId)) {
      throw new Error("Invalid sessionId");
    }
    return this.tasks
      .filter(
        (task) =>
          !sessionId ||
          task.fromSessionId === sessionId ||
          task.toSessionId === sessionId,
      )
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(cloneTask);
  }

  /** 等待任务终态与结果回传落定（测试与验证脚本用）。 */
  async waitForTask(taskId: string): Promise<LocalCliTask> {
    await this.ensureLoaded();
    if (!isSafeAutomationId(taskId)) throw new Error("Invalid taskId");
    const current = this.tasks.find((item) => item.id === taskId);
    if (!current) throw new Error("未找到指定任务");
    if (this.isTaskSettled(current)) return cloneTask(current);
    await new Promise<void>((resolve) => {
      const set = this.taskSettledWaiters.get(taskId) ?? new Set<() => void>();
      set.add(resolve);
      this.taskSettledWaiters.set(taskId, set);
    });
    const settled = this.tasks.find((item) => item.id === taskId);
    if (!settled) throw new Error("未找到指定任务");
    return cloneTask(settled);
  }

  /** 等待指定自动化的运行结束（测试用）。 */
  async waitForScheduleRun(scheduleId: string): Promise<void> {
    const running = this.runningSchedules.get(scheduleId);
    if (running) await running.catch(() => undefined);
  }

  shutdown(): void {
    this.shuttingDown = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const controller of this.activeCommands.values()) {
      controller.abort();
    }
    this.activeCommands.clear();
    this.unsubscribeSink();
  }
}
