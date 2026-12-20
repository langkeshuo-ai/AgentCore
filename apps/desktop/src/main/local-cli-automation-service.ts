/**
 * 本地 CLI 自动化与会话互联 IPC 服务（主进程）。
 *
 * 由 local-cli-service 在注册本地 CLI IPC 时一并注册：共享同一个 CliSessionManager，
 * 自动化数据落在 `<userData>/cli-sessions/automation/`；调度器与任务状态只在主进程，
 * 变更经 `localCliAutomation:scheduleChanged` / `taskChanged` 广播到所有窗口。
 */
import { join } from "node:path";
import {
  LOCAL_CLI_AUTOMATION_CHANNELS,
  type LocalCliDispatchTaskInput,
  type LocalCliScheduleCreateInput,
  type LocalCliScheduleKind,
  type LocalCliSchedulePatch,
  type LocalCliScheduleReuseMode,
} from "@shared/local-cli-automation-contract";
import type { LocalCliAgent } from "@shared/local-cli-contract";
import { BrowserWindow, app, ipcMain } from "electron";
import { LocalCliAutomationService } from "./cli-sessions/automation";
import type { CliSessionManager } from "./cli-sessions/manager";

let service: LocalCliAutomationService | null = null;
let unsubscribeSchedules: (() => void) | null = null;
let unsubscribeTasks: (() => void) | null = null;
let registered = false;

export interface RegisterLocalCliAutomationOptions {
  rootDir?: string;
  validateWorkspace?: (cwd: string) => Promise<void> | void;
}

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch (err) {
      console.error("[local-cli] automation broadcast failed", err);
    }
  }
}

function requireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid local CLI automation request");
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  return value;
}

function optionalNullableString(
  value: unknown,
  name: string,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  return value;
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`Invalid ${name}`);
  return value;
}

function optionalFallback(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("Invalid fallback");
  }
  return value as string[];
}

function parseCreateInput(raw: unknown): LocalCliScheduleCreateInput {
  const args = requireObject(raw);
  const kind = optionalString(args.kind, "kind");
  const agent = optionalString(args.agent, "agent");
  const reuseSession = optionalString(args.reuseSession, "reuseSession");
  const fallback = optionalFallback(args.fallback);
  return {
    name: requireString(args.name, "name"),
    cron: requireString(args.cron, "cron"),
    ...(optionalString(args.title, "title") !== undefined
      ? { title: optionalString(args.title, "title") }
      : {}),
    ...(kind !== undefined ? { kind: kind as LocalCliScheduleKind } : {}),
    ...(optionalString(args.cwd, "cwd") !== undefined
      ? { cwd: optionalString(args.cwd, "cwd") }
      : {}),
    ...(optionalString(args.prompt, "prompt") !== undefined
      ? { prompt: optionalString(args.prompt, "prompt") }
      : {}),
    ...(optionalString(args.command, "command") !== undefined
      ? { command: optionalString(args.command, "command") }
      : {}),
    ...(agent !== undefined ? { agent: agent as LocalCliAgent } : {}),
    ...(optionalString(args.model, "model") !== undefined
      ? { model: optionalString(args.model, "model") }
      : {}),
    ...(optionalString(args.effort, "effort") !== undefined
      ? { effort: optionalString(args.effort, "effort") }
      : {}),
    ...(Array.isArray(fallback) ? { fallback } : {}),
    ...(optionalBoolean(args.once, "once") !== undefined
      ? { once: optionalBoolean(args.once, "once") }
      : {}),
    ...(reuseSession !== undefined
      ? { reuseSession: reuseSession as LocalCliScheduleReuseMode }
      : {}),
    ...(optionalString(args.sessionKey, "sessionKey") !== undefined
      ? { sessionKey: optionalString(args.sessionKey, "sessionKey") }
      : {}),
    ...(optionalBoolean(args.enabled, "enabled") !== undefined
      ? { enabled: optionalBoolean(args.enabled, "enabled") }
      : {}),
  };
}

function parsePatch(raw: unknown): LocalCliSchedulePatch {
  const args = requireObject(raw);
  const patch: LocalCliSchedulePatch = {};
  const name = optionalString(args.name, "name");
  if (name !== undefined) patch.name = name;
  const title = optionalString(args.title, "title");
  if (title !== undefined) patch.title = title;
  const kind = optionalString(args.kind, "kind");
  if (kind !== undefined) patch.kind = kind as LocalCliScheduleKind;
  const cron = optionalString(args.cron, "cron");
  if (cron !== undefined) patch.cron = cron;
  const cwd = optionalNullableString(args.cwd, "cwd");
  if (cwd !== undefined) patch.cwd = cwd;
  const prompt = optionalString(args.prompt, "prompt");
  if (prompt !== undefined) patch.prompt = prompt;
  const command = optionalString(args.command, "command");
  if (command !== undefined) patch.command = command;
  const agent = optionalString(args.agent, "agent");
  if (agent !== undefined) patch.agent = agent as LocalCliAgent;
  const model = optionalNullableString(args.model, "model");
  if (model !== undefined) patch.model = model;
  const effort = optionalNullableString(args.effort, "effort");
  if (effort !== undefined) patch.effort = effort;
  const fallback = optionalFallback(args.fallback);
  if (fallback !== undefined) patch.fallback = fallback;
  const once = optionalBoolean(args.once, "once");
  if (once !== undefined) patch.once = once;
  const reuseSession = optionalString(args.reuseSession, "reuseSession");
  if (reuseSession !== undefined) {
    patch.reuseSession = reuseSession as LocalCliScheduleReuseMode;
  }
  const sessionKey = optionalNullableString(args.sessionKey, "sessionKey");
  if (sessionKey !== undefined) patch.sessionKey = sessionKey;
  const enabled = optionalBoolean(args.enabled, "enabled");
  if (enabled !== undefined) patch.enabled = enabled;
  return patch;
}

function parseDispatchInput(raw: unknown): LocalCliDispatchTaskInput {
  const args = requireObject(raw);
  const deliverResult = optionalBoolean(args.deliverResult, "deliverResult");
  return {
    fromSessionId: requireString(args.fromSessionId, "fromSessionId"),
    toSessionId: requireString(args.toSessionId, "toSessionId"),
    prompt: requireString(args.prompt, "prompt"),
    ...(deliverResult !== undefined ? { deliverResult } : {}),
  };
}

/** 注册自动化与会话互联 IPC；须在 app ready 且本地 CLI IPC 已注册后调用。 */
export function registerLocalCliAutomationIpc(
  manager: CliSessionManager,
  options: RegisterLocalCliAutomationOptions = {},
): LocalCliAutomationService {
  if (registered && service) return service;
  registered = true;
  const rootDir =
    options.rootDir ??
    join(app.getPath("userData"), "cli-sessions", "automation");
  const current = new LocalCliAutomationService({
    manager,
    rootDir,
    ...(options.validateWorkspace
      ? { validateWorkspace: options.validateWorkspace }
      : {}),
  });
  service = current;
  unsubscribeSchedules = current.subscribeSchedules((schedules) => {
    broadcastToWindows(
      LOCAL_CLI_AUTOMATION_CHANNELS.scheduleChanged,
      schedules,
    );
  });
  unsubscribeTasks = current.subscribeTasks((task) => {
    broadcastToWindows(LOCAL_CLI_AUTOMATION_CHANNELS.taskChanged, task);
  });

  ipcMain.handle(LOCAL_CLI_AUTOMATION_CHANNELS.listSchedules, () =>
    current.listSchedules(),
  );

  ipcMain.handle(
    LOCAL_CLI_AUTOMATION_CHANNELS.createSchedule,
    (_e, raw: unknown) => current.createSchedule(parseCreateInput(raw)),
  );

  ipcMain.handle(
    LOCAL_CLI_AUTOMATION_CHANNELS.updateSchedule,
    (_e, raw: unknown) => {
      const args = requireObject(raw);
      return current.updateSchedule(
        requireString(args.id, "id"),
        parsePatch(args.patch),
      );
    },
  );

  ipcMain.handle(
    LOCAL_CLI_AUTOMATION_CHANNELS.deleteSchedule,
    (_e, raw: unknown) => {
      const args = requireObject(raw);
      return current.deleteSchedule(requireString(args.id, "id"));
    },
  );

  ipcMain.handle(
    LOCAL_CLI_AUTOMATION_CHANNELS.setScheduleState,
    (_e, raw: unknown) => {
      const args = requireObject(raw);
      const patch = requireObject(args.patch);
      const enabled = optionalBoolean(patch.enabled, "enabled");
      const archived = optionalBoolean(patch.archived, "archived");
      return current.setScheduleState(requireString(args.id, "id"), {
        ...(enabled !== undefined ? { enabled } : {}),
        ...(archived !== undefined ? { archived } : {}),
      });
    },
  );

  ipcMain.handle(
    LOCAL_CLI_AUTOMATION_CHANNELS.runScheduleNow,
    (_e, raw: unknown) => {
      const args = requireObject(raw);
      const note = optionalString(args.note, "note");
      return current.runScheduleNow(requireString(args.id, "id"), note);
    },
  );

  ipcMain.handle(
    LOCAL_CLI_AUTOMATION_CHANNELS.dispatchTask,
    (_e, raw: unknown) => current.dispatchTask(parseDispatchInput(raw)),
  );

  ipcMain.handle(
    LOCAL_CLI_AUTOMATION_CHANNELS.listTasks,
    (_e, raw: unknown) => {
      if (raw === undefined || raw === null) return current.listTasks();
      const args = requireObject(raw);
      const sessionId = optionalString(args.sessionId, "sessionId");
      return current.listTasks(sessionId);
    },
  );

  return current;
}

/** 退出前停止调度器与运行中的命令任务并移除广播订阅。 */
export function shutdownLocalCliAutomation(): void {
  service?.shutdown();
  unsubscribeSchedules?.();
  unsubscribeSchedules = null;
  unsubscribeTasks?.();
  unsubscribeTasks = null;
  service = null;
  registered = false;
}

/** 供测试 / 验证读取当前服务实例。 */
export function getLocalCliAutomationService(): LocalCliAutomationService | null {
  return service;
}
