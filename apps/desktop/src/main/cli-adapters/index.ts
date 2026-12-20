import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { isValidModelId, MAGPIE_APPLICATION_KEY } from "../magpie-discovery";
import { killProcessTree, treeSpawnOptions } from "../proc-tree";
import { type CliEvent, type CliProvider, adapters, object } from "./protocol";

export {
  adapters,
  type CliAdapter,
  type CliEvent,
  type CliProvider,
} from "./protocol";
type Agent = keyof typeof adapters;
export interface CliTurn {
  cwd: string;
  prompt: string;
  sessionId?: string;
  /** 可选。显式传给 CLI，覆盖原生配置里的默认模型。 */
  model?: string;
  /** 可选推理强度：Claude `--effort`，Codex `model_reasoning_effort`。 */
  effort?: string;
  /** 模型链路：Magpie 模式显式注入端点与凭据，不继承用户原生配置里的凭据。 */
  provider?: CliProvider;
  /** 配合 `sessionId`：请求 CLI 原生 fork 出新会话（返回的新会话 ID 必须与源不同）。 */
  forkSession?: boolean;
  signal?: AbortSignal;
  /** 仅限主进程受信配置，禁止从 IPC 原样透传。 */
  command?: readonly [string, ...string[]];
  env?: NodeJS.ProcessEnv;
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function executable(agent: Agent) {
  // Windows 的 npm .cmd 需要 shell，直接找原生二进制，避免命令行插值。
  const names =
    process.platform === "win32"
      ? [
          `${agent}.exe`,
          agent === "claude"
            ? "node_modules/@anthropic-ai/claude-code/bin/claude.exe"
            : `node_modules/@openai/codex/node_modules/@openai/codex-win32-${process.arch}/vendor/${process.arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc/bin/codex.exe`,
        ]
      : [agent];
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    for (const name of names) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
  }
}

function environment(agent: Agent, provider?: CliProvider) {
  const keys = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "APPDATA",
    "LOCALAPPDATA",
    "LANG",
    "LC_ALL",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
    "XDG_CONFIG_HOME",
  ];
  if (provider) {
    // Magpie 模式：继承用户 CLI 配置目录（保留 MCP、技能、hooks），
    // 但不透传任何旧凭据 env；Claude 的端点/凭据通过 env 与 --settings 注入。
    if (agent === "claude")
      keys.push("CLAUDE_CONFIG_DIR", "CLAUDE_CODE_GIT_BASH_PATH");
    else keys.push("CODEX_HOME");
    const env = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    if (agent === "claude") {
      env.ANTHROPIC_BASE_URL = provider.origin;
      env.ANTHROPIC_AUTH_TOKEN = MAGPIE_APPLICATION_KEY;
    }
    return env;
  }
  if (agent === "claude")
    keys.push(
      "CLAUDE_CONFIG_DIR",
      "CLAUDE_CODE_GIT_BASH_PATH",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_MODEL",
    );
  else
    keys.push(
      "CODEX_HOME",
      "OPENAI_API_KEY",
      "OPENAI_BASE_URL",
      "CODEX_API_KEY",
    );
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}
export async function* runCli(
  agent: Agent,
  turn: CliTurn,
): AsyncGenerator<CliEvent> {
  const { sessionId, signal, cwd } = turn;
  if (sessionId !== undefined && !uuid.test(sessionId))
    throw new Error("Invalid session ID");
  if (turn.forkSession && !sessionId)
    throw new Error("Fork requires a source session ID");
  if (turn.model !== undefined) {
    // 数据库存原始 Magpie ID；Claude 的 `[1m]` 仅作为传参装饰。
    const base =
      agent === "claude" && turn.model.endsWith("[1m]")
        ? turn.model.slice(0, -4)
        : turn.model;
    if (!isValidModelId(base)) throw new Error("Invalid model");
  }
  // 档位是否属于所选模型由目录校验（manager）；这里只校验安全参数语法。
  if (
    turn.effort !== undefined &&
    !/^[a-z][a-z0-9_-]{0,31}$/.test(turn.effort)
  )
    throw new Error("Invalid effort");
  if (!isAbsolute(cwd) || !turn.prompt.trim())
    throw new Error("Expected absolute cwd and prompt");
  if (signal?.aborted) return yield { type: "stopped" };
  const [bin, ...prefix] = turn.command ?? [executable(agent)];
  if (!bin) return yield { type: "error", code: "spawn" };
  const adapter = adapters[agent];
  const decode = adapter.decoder();
  const child = spawn(
    bin,
    [
      ...prefix,
      ...adapter.args(sessionId, turn.model, {
        ...(turn.forkSession ? { fork: true } : {}),
        ...(turn.effort ? { effort: turn.effort } : {}),
        ...(turn.provider ? { provider: turn.provider } : {}),
      }),
    ],
    {
      cwd,
      windowsHide: true,
      env: turn.env ?? environment(agent, turn.provider),
      ...treeSpawnOptions(),
    },
  );
  let failure: CliEvent | undefined;
  const closed = new Promise<number | null>((resolve) => {
    child.once("error", () => {
      failure = { type: "error", code: "spawn" };
    });
    child.once("close", resolve);
  });
  let killing: Promise<void> | undefined;
  const stop = () => {
    killing ??= killProcessTree(child);
  };
  signal?.addEventListener("abort", stop, { once: true });
  child.stderr.resume();
  child.stdin.on("error", () => {
    failure ??= { type: "error", code: "turn" };
    stop();
  });
  const lines = createInterface({
    input: child.stdout,
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  child.stdin.end(turn.prompt);
  let started = false;
  let finished = false;
  try {
    for await (const line of lines) {
      if (signal?.aborted || failure) break;
      if (!line.trim()) continue;
      const frame = object(JSON.parse(line));
      if (typeof frame.type !== "string") throw new Error("Missing event type");
      for (const event of decode(frame)) {
        if (event.type === "error") {
          failure = event;
          break;
        }
        if (finished) throw new Error("Event after terminal");
        if (event.type === "session") {
          if (
            started ||
            !uuid.test(event.sessionId) ||
            (sessionId && !turn.forkSession && sessionId !== event.sessionId) ||
            (turn.forkSession && sessionId && sessionId === event.sessionId)
          )
            throw new Error("Session mismatch");
          started = true;
        }
        if (!started) throw new Error("Missing session ID");
        if (event.type === "done") finished = true;
        else yield event;
      }
      if (failure) break;
    }
  } catch {
    failure = { type: "error", code: "protocol" };
  } finally {
    lines.close();
    if (failure || !finished || signal?.aborted) stop();
    await closed;
    await killing;
    signal?.removeEventListener("abort", stop);
  }
  const exitCode = await closed;
  if (signal?.aborted) yield { type: "stopped" };
  else if (failure) yield failure;
  else if (exitCode !== 0) yield { type: "error", code: "exit", exitCode };
  else if (!started || !finished) yield { type: "error", code: "incomplete" };
  else yield { type: "done" };
}
