/**
 * 本地 CLI 会话 IPC 服务（主进程）。
 *
 * 会话内核留在桌面主进程：可信宿主校验工作区（仅允许已授权本地根目录及其子目录），
 * 流式事件追加落 JSONL 后经 LocalCliEventSink 广播到所有窗口；窗口关闭 / 刷新只移除
 * 订阅，不关闭主进程持有的 CLI 轮次。
 */
import type { Stats } from "node:fs";
import { readFileSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  LocalCliCreateSessionInput,
  LocalCliEventRecord,
  LocalCliQueueSnapshot,
  LocalCliRewindScope,
  LocalCliSendMode,
  LocalCliSettings,
} from "@shared/local-cli-contract";
import {
  LOCAL_CLI_CHANNELS,
  LOCAL_CLI_DEFAULT_MAX_RUNNING,
  isValidMaxRunning,
} from "@shared/local-cli-contract";
import { BrowserWindow, app, ipcMain } from "electron";
import { CliSessionManager } from "./cli-sessions/manager";
import { ensureReady, getAllRoots } from "./fs/roots";
import {
  registerLocalCliAutomationIpc,
  shutdownLocalCliAutomation,
} from "./local-cli-automation-service";
import {
  type MagpieCatalogProvider,
  MagpieDiscovery,
} from "./magpie-discovery";

function normalizedPath(value: string): string {
  const resolved = resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * 工作区必须在桌面端已授权的本地根目录内，且不能是磁盘根目录或用户主目录。
 */
export async function validateAuthorizedWorkspace(cwd: unknown): Promise<void> {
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
  let info: Stats;
  try {
    info = await stat(resolved);
  } catch {
    throw new Error("工作区目录不存在或无法访问");
  }
  if (!info.isDirectory()) {
    throw new Error("工作区必须是目录");
  }
  await ensureReady();
  const target = normalizedPath(resolved);
  const authorized = getAllRoots().some((root) => {
    const base = normalizedPath(root.absPath);
    const rel = relative(base, target);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
  if (!authorized) {
    throw new Error(
      "工作区尚未在桌面端授权，请先在「本地 CLI」中选择或添加文件夹",
    );
  }
}

/**
 * worktree 检出目标路径校验：沿用工作区授权思路，只允许放在宿主默认 worktree 根目录
 * 或已授权本地根目录内，并拒绝磁盘根与用户主目录。
 */
export async function validateAuthorizedWorktreePath(
  target: unknown,
  worktreeRootDir: string,
): Promise<void> {
  if (typeof target !== "string" || !isAbsolute(target)) {
    throw new Error("worktree 路径必须是绝对路径");
  }
  const resolved = resolve(target);
  if (dirname(resolved) === resolved) {
    throw new Error("worktree 路径不能是磁盘根目录");
  }
  if (resolved === resolve(homedir())) {
    throw new Error("worktree 路径不能是用户主目录");
  }
  await ensureReady();
  const normalized = normalizedPath(resolved);
  const inside = (basePath: string) => {
    const base = normalizedPath(basePath);
    const rel = relative(base, normalized);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  if (
    inside(worktreeRootDir) ||
    getAllRoots().some((root) => inside(root.absPath))
  ) {
    return;
  }
  throw new Error(
    "worktree 路径尚未在桌面端授权，请放在已授权工作区或默认工作树目录内",
  );
}

let manager: CliSessionManager | null = null;
let discovery: MagpieDiscovery | null = null;
let unsubscribeSink: (() => void) | null = null;
let unsubscribeQueue: (() => void) | null = null;
let registered = false;

/** 供工作层（事项 / 助手 / 调度）复用同一会话内核；未注册时返回 null。 */
export function getLocalCliSessionManager(): CliSessionManager | null {
  return manager;
}

/** 供主进程其他服务复用同一 Magpie 发现器（缓存共享）；未注册时返回 null。 */
export function getMagpieDiscovery(): MagpieDiscovery | null {
  return discovery;
}

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch (err) {
      console.error("[local-cli] broadcast failed", err);
    }
  }
}

function broadcast(record: LocalCliEventRecord): void {
  broadcastToWindows(LOCAL_CLI_CHANNELS.event, record);
}

function broadcastQueue(snapshot: LocalCliQueueSnapshot): void {
  broadcastToWindows(LOCAL_CLI_CHANNELS.queue, snapshot);
}

function requireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid local CLI request");
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

export interface RegisterLocalCliIpcOptions {
  /** 测试可注入目录替身；默认真实只读发现器。 */
  magpie?: MagpieCatalogProvider;
}

function readLocalCliSettings(filePath: string): LocalCliSettings {
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf-8")) as {
      maxRunning?: unknown;
    };
    if (isValidMaxRunning(raw.maxRunning)) {
      return { maxRunning: raw.maxRunning };
    }
  } catch {
    // 首次启动或文件损坏时回落到默认设置。
  }
  return { maxRunning: LOCAL_CLI_DEFAULT_MAX_RUNNING };
}

function writeLocalCliSettings(
  filePath: string,
  settings: LocalCliSettings,
): void {
  writeFileSync(filePath, JSON.stringify(settings, null, 2), "utf-8");
}

/** 注册本地 CLI 会话 IPC。须在 app ready 后调用。 */
export function registerLocalCliIpc(
  options: RegisterLocalCliIpcOptions = {},
): void {
  if (registered) return;
  registered = true;
  const rootDir = join(app.getPath("userData"), "cli-sessions");
  const worktreeRootDir = join(app.getPath("userData"), "worktrees");
  const settingsPath = join(app.getPath("userData"), "local-cli-settings.json");
  const savedSettings = readLocalCliSettings(settingsPath);
  const magpieDiscovery = new MagpieDiscovery();
  discovery = magpieDiscovery;
  manager = new CliSessionManager({
    rootDir,
    worktreeRootDir,
    maxRunning: savedSettings.maxRunning,
    magpie: options.magpie ?? magpieDiscovery,
    validateWorkspace: validateAuthorizedWorkspace,
    validateWorktreePath: (target) =>
      validateAuthorizedWorktreePath(target, worktreeRootDir),
  });
  unsubscribeSink = manager.sink.subscribe(broadcast);
  unsubscribeQueue = manager.subscribeQueue(broadcastQueue);
  const current = manager;
  registerLocalCliAutomationIpc(current, {
    rootDir: join(rootDir, "automation"),
    validateWorkspace: validateAuthorizedWorkspace,
  });

  ipcMain.handle(
    LOCAL_CLI_CHANNELS.magpieStatus,
    async () => (await (options.magpie ?? magpieDiscovery).getCatalog()).status,
  );
  ipcMain.handle(LOCAL_CLI_CHANNELS.listModels, () =>
    (options.magpie ?? magpieDiscovery).getCatalog(),
  );
  ipcMain.handle(LOCAL_CLI_CHANNELS.refreshMagpie, () =>
    options.magpie ? options.magpie.getCatalog() : magpieDiscovery.refresh(),
  );
  ipcMain.handle(LOCAL_CLI_CHANNELS.listSessions, () => current.list());
  ipcMain.handle(
    LOCAL_CLI_CHANNELS.getSettings,
    (): LocalCliSettings => ({ maxRunning: current.getMaxRunning() }),
  );
  ipcMain.handle(
    LOCAL_CLI_CHANNELS.updateSettings,
    (_e, raw: unknown): LocalCliSettings => {
      const args = requireObject(raw);
      if (!isValidMaxRunning(args.maxRunning)) {
        throw new Error("Invalid maxRunning");
      }
      const next: LocalCliSettings = { maxRunning: args.maxRunning };
      writeLocalCliSettings(settingsPath, next);
      current.setMaxRunning(next.maxRunning);
      return { maxRunning: current.getMaxRunning() };
    },
  );

  ipcMain.handle(LOCAL_CLI_CHANNELS.createSession, (_e, raw: unknown) => {
    const args = requireObject(raw);
    let worktree: LocalCliCreateSessionInput["worktree"];
    if (args.worktree !== undefined) {
      const rawWorktree = args.worktree;
      if (
        !rawWorktree ||
        typeof rawWorktree !== "object" ||
        Array.isArray(rawWorktree)
      ) {
        throw new Error("Invalid worktree");
      }
      const w = rawWorktree as Record<string, unknown>;
      if (typeof w.enabled !== "boolean") {
        throw new Error("Invalid worktree.enabled");
      }
      worktree = {
        enabled: w.enabled,
        ...(w.branch === undefined || w.branch === ""
          ? {}
          : { branch: requireString(w.branch, "worktree.branch") }),
        ...(w.path === undefined || w.path === ""
          ? {}
          : { path: requireString(w.path, "worktree.path") }),
      };
    }
    const input: LocalCliCreateSessionInput = {
      agent: requireString(
        args.agent,
        "agent",
      ) as LocalCliCreateSessionInput["agent"],
      cwd: requireString(args.cwd, "cwd"),
      ...(args.model === undefined || args.model === ""
        ? {}
        : { model: requireString(args.model, "model") }),
      ...(args.effort === undefined || args.effort === ""
        ? {}
        : { effort: requireString(args.effort, "effort") }),
      ...(worktree ? { worktree } : {}),
    };
    return current.create(input);
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.getSession, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.detail(requireString(args.sessionId, "sessionId"));
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.sendTurn, (_e, raw: unknown) => {
    const args = requireObject(raw);
    const mode =
      args.mode === undefined ? "send" : requireString(args.mode, "mode");
    if (mode !== "send" && mode !== "steer" && mode !== "jump") {
      throw new Error("Invalid send mode");
    }
    return current.send(
      requireString(args.sessionId, "sessionId"),
      requireString(args.prompt, "prompt"),
      mode as LocalCliSendMode,
    );
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.stopTurn, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.stop(requireString(args.sessionId, "sessionId"));
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.cancelQueued, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.cancelQueued(
      requireString(args.sessionId, "sessionId"),
      requireString(args.queueId, "queueId"),
    );
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.pauseQueue, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.pauseQueue(requireString(args.sessionId, "sessionId"));
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.resumeQueue, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.resumeQueue(requireString(args.sessionId, "sessionId"));
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.forkSession, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.forkSession(
      requireString(args.sessionId, "sessionId"),
      requireString(args.turnId, "turnId"),
    );
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.rerunTurn, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.rerunTurn(
      requireString(args.sessionId, "sessionId"),
      requireString(args.turnId, "turnId"),
    );
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.rewindSession, (_e, raw: unknown) => {
    const args = requireObject(raw);
    const scope = requireString(args.scope, "scope");
    if (scope !== "conversation" && scope !== "code" && scope !== "both") {
      throw new Error("Invalid scope");
    }
    return current.rewindSession(
      requireString(args.sessionId, "sessionId"),
      requireString(args.turnId, "turnId"),
      scope as LocalCliRewindScope,
    );
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.deleteSession, (_e, raw: unknown) => {
    const args = requireObject(raw);
    if (
      args.deleteWorktree !== undefined &&
      typeof args.deleteWorktree !== "boolean"
    ) {
      throw new Error("Invalid deleteWorktree");
    }
    return current.deleteSession(requireString(args.sessionId, "sessionId"), {
      ...(args.deleteWorktree === true ? { deleteWorktree: true } : {}),
    });
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.deleteWorktree, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.deleteWorktree(requireString(args.sessionId, "sessionId"));
  });

  ipcMain.handle(LOCAL_CLI_CHANNELS.capabilities, () => current.capabilities());
}

/** 退出前中止运行中的本地 CLI 轮次并移除广播订阅。 */
export function shutdownLocalCliSessions(): void {
  shutdownLocalCliAutomation();
  manager?.shutdown();
  manager = null;
  registered = false;
  unsubscribeSink?.();
  unsubscribeSink = null;
  unsubscribeQueue?.();
  unsubscribeQueue = null;
  discovery = null;
}
