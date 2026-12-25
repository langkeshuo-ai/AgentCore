import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
/**
 * 主进程安全网：吞掉 Chromium / Node 网络瞬态错误，避免 Electron 默认弹出
 * “A JavaScript error occurred in the main process”（打包态 electron-updater /
 * net.fetch 对端关连接时常见）。非网络未捕获异常记日志后退出——主进程未知
 * 异常后继续跑不安全（Electron 文档建议）。
 *
 * 本模块在 index 中必须作为**首个** import，并在加载时自注册。
 */
import { app } from "electron";

const NET_ERR_RE = /net::ERR_[A-Z0-9_]+/i;

const NODE_TRANSIENT_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EPIPE",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EAI_AGAIN",
  "ENETDOWN",
]);

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error == null) return "";
  try {
    return String(error);
  } catch {
    return "";
  }
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  if (!("code" in error)) return "";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" || typeof code === "number"
    ? String(code)
    : "";
}

/** Chromium `net::ERR_*` 或常见 Node 网络 errno —— 可恢复，不弹框、不退出。 */
export function isTransientNetworkError(error: unknown): boolean {
  const text = errorText(error);
  if (NET_ERR_RE.test(text)) return true;
  // 少数路径只抛裸 `ERR_CONNECTION_CLOSED`（无 net:: 前缀）
  if (
    /\bERR_(CONNECTION_|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|TIMED_OUT|NETWORK_CHANGED|ADDRESS_UNREACHABLE|CONNECTION_RESET|CONNECTION_REFUSED|CONNECTION_TIMED_OUT|EMPTY_RESPONSE|SSL_PROTOCOL_ERROR)/i.test(
      text,
    )
  ) {
    return true;
  }
  return NODE_TRANSIENT_CODES.has(errorCode(error));
}

let installed = false;
let exiting = false;

/** Graceful quit first; hard-exit if the process is still alive after this. */
const FATAL_QUIT_GRACE_MS = 2500;
const TRANSIENT_LOG_LIMIT = 20;
const TRANSIENT_LOG_WINDOW_MS = 60_000;
let transientWindowStartedAt = 0;
let transientLogged = 0;
let transientSuppressed = 0;

/**
 * The last-resort logger must never write to the broken stream that caused
 * the failure. A pipe-less GUI launch (or a closed parent terminal) makes
 * console.error throw/write EPIPE; calling it from an uncaughtException
 * handler turns one transient error into an infinite CPU-burning loop.
 */
function appendSafetyLog(line: string): void {
  try {
    const logsDir = join(app.getPath("userData"), "logs");
    mkdirSync(logsDir, { recursive: true });
    appendFileSync(join(logsDir, "main-errors.log"), `${line}\n`, "utf-8");
  } catch {
    // Diagnostics are best-effort. Never throw from the last-resort handler.
  }
}

function formatError(error: unknown): string {
  try {
    if (error instanceof Error) return error.stack || error.message;
    return typeof error === "string" ? error : JSON.stringify(error);
  } catch {
    return "<unprintable error>";
  }
}

function logTransient(kind: string, error: unknown): void {
  const now = Date.now();
  if (now - transientWindowStartedAt >= TRANSIENT_LOG_WINDOW_MS) {
    if (transientSuppressed > 0) {
      appendSafetyLog(
        `[main] transient log window: ${transientSuppressed} further events suppressed`,
      );
    }
    transientWindowStartedAt = now;
    transientLogged = 0;
    transientSuppressed = 0;
  }
  if (transientLogged >= TRANSIENT_LOG_LIMIT) {
    transientSuppressed += 1;
    return;
  }
  transientLogged += 1;
  appendSafetyLog(`[main] ${kind} (ignored): ${formatError(error)}`);
}

/** Exported for the regression test that models a broken stderr pipe. */
export function handleSafetyNetError(
  kind: "uncaughtException" | "unhandledRejection",
  error: unknown,
): void {
  if (isTransientNetworkError(error)) {
    logTransient(kind, error);
    return;
  }
  exitAfterFatal(kind, error);
}

function hardExit(): void {
  try {
    app.exit(1);
  } catch {
    process.exit(1);
  }
}

function exitAfterFatal(kind: string, error: unknown): void {
  if (exiting) return;
  exiting = true;
  appendSafetyLog(`[main] ${kind}: ${formatError(error)}`);
  try {
    app.quit();
  } catch {
    // quit unavailable / throws — still schedule hard exit below
  }
  const timer = setTimeout(hardExit, FATAL_QUIT_GRACE_MS);
  // Don't keep the process alive solely for the grace timer.
  timer.unref?.();
}

export function installProcessSafetyNet(): void {
  if (installed) return;
  installed = true;

  // A detached GUI / closed parent console can close these pipes. Consume
  // their EPIPE events here instead of letting them become uncaught errors.
  const ignoreBrokenPipe = (error: unknown) => {
    if (errorCode(error) !== "EPIPE") {
      appendSafetyLog(`[main] stdio error: ${formatError(error)}`);
    }
  };
  process.stdout?.on?.("error", ignoreBrokenPipe);
  process.stderr?.on?.("error", ignoreBrokenPipe);

  process.on("uncaughtException", (error) => {
    handleSafetyNetError("uncaughtException", error);
  });

  process.on("unhandledRejection", (reason) => {
    handleSafetyNetError("unhandledRejection", reason);
  });
}

installProcessSafetyNet();
