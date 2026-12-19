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
import { basename, dirname, isAbsolute, resolve } from "node:path";
import {
  LOCAL_CLI_AGENTS,
  LOCAL_CLI_INTERACT_FALLBACK,
  type LocalCliAgent,
  type LocalCliCapabilities,
  type LocalCliCapabilityReport,
  type LocalCliCreateSessionInput,
  type LocalCliEventRecord,
  type LocalCliSessionDetail,
  type LocalCliSessionMeta,
  type LocalCliSessionView,
  type LocalCliTurnStatus,
} from "@shared/local-cli-contract";
import { type CliEvent, type CliTurn, adapters, runCli } from "../cli-adapters";
import { LocalCliSessionStore } from "./store";

export type RunTurn = (
  agent: LocalCliAgent,
  turn: CliTurn,
) => AsyncIterable<CliEvent>;

export interface CliSessionManagerOptions {
  /** `<userData>/cli-sessions` 之类的根目录。 */
  rootDir: string;
  /** 测试 / 脚本可注入；默认走真实 `runCli`。 */
  run?: RunTurn;
  now?: () => Date;
  /** 宿主校验工作区路径（默认检查绝对路径、目录存在、非根目录/家目录）。 */
  validateWorkspace?: (cwd: string) => Promise<void> | void;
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
const modelPattern = /^[\x21-\x7e]{1,200}$/;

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

export class CliSessionManager {
  readonly sink: LocalCliEventSink;
  private readonly store: LocalCliSessionStore;
  private readonly run: RunTurn;
  private readonly now: () => Date;
  private readonly validateWorkspace: (cwd: string) => Promise<void> | void;
  private readonly active = new Map<string, ActiveTurn>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly nextSeq = new Map<string, number>();

  constructor(private readonly options: CliSessionManagerOptions) {
    this.store = new LocalCliSessionStore(options.rootDir);
    this.sink = options.sink ?? new LocalCliEventSink();
    this.now = options.now ?? (() => new Date());
    this.validateWorkspace =
      options.validateWorkspace ?? defaultValidateWorkspace;
    this.run =
      options.run ??
      ((agent, turn) =>
        runCli(agent, {
          ...turn,
          ...(options.command ? { command: options.command } : {}),
          ...(options.env ? { env: options.env } : {}),
        }));
  }

  capabilities(): LocalCliCapabilityReport {
    return {
      agents: {
        claude: defaultCapabilities("claude"),
        codex: defaultCapabilities("codex"),
      },
      interaction: {
        interact: false,
        fallback: LOCAL_CLI_INTERACT_FALLBACK,
      },
    };
  }

  async list(): Promise<LocalCliSessionView[]> {
    const sessions = await this.store.listSessions();
    return sessions
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((session) => ({
        session,
        running: this.active.has(session.id),
        capabilities: defaultCapabilities(session.agent),
      }));
  }

  async create(
    input: LocalCliCreateSessionInput,
  ): Promise<LocalCliSessionView> {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid session input");
    }
    const { agent, cwd, model } = input;
    if (!LOCAL_CLI_AGENTS.includes(agent)) {
      throw new Error("Unsupported CLI agent");
    }
    if (model !== undefined) {
      if (typeof model !== "string" || !modelPattern.test(model)) {
        throw new Error("Invalid model");
      }
    }
    await this.validateWorkspace(cwd);
    const resolvedCwd = resolve(cwd);
    const timestamp = this.now().toISOString();
    const meta: LocalCliSessionMeta = {
      id: randomUUID(),
      agent,
      cwd: resolvedCwd,
      ...(model ? { model } : {}),
      title: "",
      createdAt: timestamp,
      updatedAt: timestamp,
      turnCount: 0,
      lastStatus: null,
    };
    const created = await this.store.createSession(meta);
    return {
      session: created,
      running: false,
      capabilities: defaultCapabilities(agent),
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
    return {
      session,
      running: this.active.has(sessionId),
      capabilities: defaultCapabilities(session.agent),
      events,
    };
  }

  /**
   * 发送一轮。立即返回 turnId；同一会话的轮次经 Promise 链串行执行。
   * 参数非法 / 会话不存在时拒绝。
   */
  async send(sessionId: string, prompt: string): Promise<{ turnId: string }> {
    const session = await this.store.getSession(sessionId);
    if (!session) throw new Error("Local CLI session not found");
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("Prompt must not be empty");
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      throw new Error("Prompt is too long");
    }
    const turnId = randomUUID();
    const previous = this.chains.get(sessionId) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(() => this.executeTurn(sessionId, turnId, prompt));
    this.chains.set(sessionId, current);
    void current.finally(() => {
      if (this.chains.get(sessionId) === current) this.chains.delete(sessionId);
    });
    return { turnId };
  }

  /** 停止当前运行中的轮次；无运行中轮次返回 false。 */
  stop(sessionId: string): boolean {
    const active = this.active.get(sessionId);
    if (!active) return false;
    active.controller.abort();
    return true;
  }

  /** 退出前中止所有运行中的轮次（不等待收尾）。 */
  shutdown(): void {
    for (const active of this.active.values()) active.controller.abort();
  }

  /** 等待指定会话当前队列收尾（主要供测试与验证脚本）。 */
  async idle(sessionId: string): Promise<void> {
    await (this.chains.get(sessionId) ?? Promise.resolve());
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
    }
  }

  private async executeTurn(
    sessionId: string,
    turnId: string,
    prompt: string,
  ): Promise<void> {
    const startedAt = this.now().getTime();
    const controller = new AbortController();
    this.active.set(sessionId, { turnId, controller });
    let usage: { input_tokens: number; output_tokens: number } | null = null;
    let terminal = false;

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

      const finish = async (
        status: LocalCliTurnStatus,
        reason: "end_turn" | "cancelled" | "error",
      ) => {
        if (terminal) return;
        terminal = true;
        await this.finishTurn(
          sessionId,
          turnId,
          status,
          reason,
          startedAt,
          usage,
        );
      };

      for await (const event of this.run(session.agent, {
        cwd: session.cwd,
        prompt,
        ...(session.nativeSessionId
          ? { sessionId: session.nativeSessionId }
          : {}),
        ...(session.model ? { model: session.model } : {}),
        signal: controller.signal,
      })) {
        switch (event.type) {
          case "session": {
            if (!session.nativeSessionId) {
              session = await this.store.updateSession(sessionId, {
                nativeSessionId: event.sessionId,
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
            await this.emit(sessionId, turnId, "error", {
              code: event.code,
              message: describeCliError(event),
            });
            await finish("failed", "error");
            break;
          }
        }
      }

      if (!terminal) {
        await this.emit(sessionId, turnId, "error", {
          code: "incomplete",
          message: describeCliError({ type: "error", code: "incomplete" }),
        });
        await finish("failed", "error");
      }
    } catch (err) {
      if (!terminal) {
        const message =
          err instanceof Error && err.message
            ? `本地 CLI 会话失败：${err.message}`
            : "本地 CLI 会话失败。";
        try {
          await this.emit(sessionId, turnId, "error", {
            code: "protocol",
            message,
          });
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
  }
}

export function sessionDisplayTitle(meta: LocalCliSessionMeta): string {
  return meta.title || basename(meta.cwd) || "新会话";
}
