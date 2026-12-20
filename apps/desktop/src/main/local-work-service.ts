/**
 * 本地 CLI 工作层 IPC 服务（主进程）：事项、助手角色与调度。
 *
 * 与会话内核共用同一个 CliSessionManager（由 local-cli-service 注册）：
 * 派活调用其 create/send 创建并启动本地 CLI 会话，工作层订阅同一事件流更新任务状态。
 */
import { join } from "node:path";
import {
  LOCAL_WORK_CHANNELS,
  type LocalWorkArchiveReason,
  type LocalWorkChange,
  type LocalWorkCreateItemInput,
  type LocalWorkDispatchInput,
  type LocalWorkEffort,
  type LocalWorkSaveAssistantInput,
  type LocalWorkUpdateItemInput,
} from "@shared/local-work-contract";
import { BrowserWindow, app, ipcMain } from "electron";
import { CliWorkManager } from "./cli-work/manager";
import {
  getLocalCliSessionManager,
  validateAuthorizedWorkspace,
} from "./local-cli-service";

let manager: CliWorkManager | null = null;
let unsubscribeChanges: (() => void) | null = null;
let registered = false;

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch (err) {
      console.error("[local-work] broadcast failed", err);
    }
  }
}

function requireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid local work request");
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

function optionalString(
  raw: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = raw[name];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  return value;
}

/** 注册本地 CLI 工作层 IPC。须在 registerLocalCliIpc 之后调用。 */
export function registerLocalWorkIpc(): void {
  if (registered) return;
  const sessionManager = getLocalCliSessionManager();
  if (!sessionManager) {
    throw new Error("本地 CLI 会话服务尚未注册");
  }
  registered = true;
  const rootDir = join(app.getPath("userData"), "cli-sessions");
  manager = new CliWorkManager({
    rootDir,
    sessions: {
      create: (input) => sessionManager.create(input),
      send: (sessionId, prompt) => sessionManager.send(sessionId, prompt),
      validateSelection: (agent, model, effort) =>
        sessionManager.validateSelection(agent, model, effort),
    },
    events: sessionManager.sink,
    validateWorkspace: validateAuthorizedWorkspace,
  });
  const current = manager;
  unsubscribeChanges = current.subscribe((change: LocalWorkChange) =>
    broadcastToWindows(LOCAL_WORK_CHANNELS.changed, change),
  );

  ipcMain.handle(LOCAL_WORK_CHANNELS.listItems, () => current.listItems());

  ipcMain.handle(LOCAL_WORK_CHANNELS.createItem, (_e, raw: unknown) => {
    const args = requireObject(raw);
    const input: LocalWorkCreateItemInput = {
      title: requireString(args.title, "title"),
      ...(args.notes === undefined
        ? {}
        : { notes: optionalString(args, "notes") ?? "" }),
      ...(args.owner === undefined || args.owner === null
        ? {}
        : { owner: requireString(args.owner, "owner") }),
    };
    return current.createItem(input);
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.getItem, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.getItem(requireString(args.itemId, "itemId"));
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.updateItem, (_e, raw: unknown) => {
    const args = requireObject(raw);
    const itemId = requireString(args.itemId, "itemId");
    const patchRaw = requireObject(args.patch);
    const patch: LocalWorkUpdateItemInput = {};
    if (patchRaw.title !== undefined) {
      patch.title = requireString(patchRaw.title, "title");
    }
    if (patchRaw.notes !== undefined) {
      if (typeof patchRaw.notes !== "string") throw new Error("Invalid notes");
      patch.notes = patchRaw.notes;
    }
    if (Object.prototype.hasOwnProperty.call(patchRaw, "owner")) {
      if (patchRaw.owner !== null && typeof patchRaw.owner !== "string") {
        throw new Error("Invalid owner");
      }
      patch.owner = patchRaw.owner === null ? null : (patchRaw.owner as string);
    }
    return current.updateItem(itemId, patch);
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.archiveItem, (_e, raw: unknown) => {
    const args = requireObject(raw);
    const note =
      args.note === undefined
        ? undefined
        : typeof args.note === "string"
          ? args.note
          : (() => {
              throw new Error("Invalid note");
            })();
    return current.archiveItem(
      requireString(args.itemId, "itemId"),
      requireString(args.reason, "reason") as LocalWorkArchiveReason,
      note,
    );
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.reopenItem, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.reopenItem(requireString(args.itemId, "itemId"));
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.listAssistants, () =>
    current.listAssistants(),
  );

  ipcMain.handle(LOCAL_WORK_CHANNELS.saveAssistant, (_e, raw: unknown) => {
    const args = requireObject(raw);
    if (args.enabled !== undefined && typeof args.enabled !== "boolean") {
      throw new Error("Invalid enabled");
    }
    let dispatchTo: string[] | undefined;
    if (args.dispatchTo !== undefined) {
      if (
        !Array.isArray(args.dispatchTo) ||
        args.dispatchTo.some((entry) => typeof entry !== "string")
      ) {
        throw new Error("Invalid dispatchTo");
      }
      dispatchTo = args.dispatchTo as string[];
    }
    const input: LocalWorkSaveAssistantInput = {
      id: requireString(args.id, "id"),
      name: requireString(args.name, "name"),
      job: requireString(args.job, "job"),
      agent: requireString(
        args.agent,
        "agent",
      ) as LocalWorkSaveAssistantInput["agent"],
      ...(args.model === undefined
        ? {}
        : { model: optionalString(args, "model") ?? "" }),
      ...(args.effort === undefined
        ? {}
        : {
            effort: optionalString(args, "effort") as
              | LocalWorkEffort
              | undefined,
          }),
      ...(args.workdir === undefined
        ? {}
        : { workdir: optionalString(args, "workdir") ?? "" }),
      ...(args.enabled === undefined
        ? {}
        : { enabled: args.enabled as boolean }),
      ...(dispatchTo === undefined ? {} : { dispatchTo }),
    };
    return current.saveAssistant(input);
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.removeAssistant, (_e, raw: unknown) => {
    const args = requireObject(raw);
    return current.removeAssistant(
      requireString(args.assistantId, "assistantId"),
    );
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.listTasks, (_e, raw: unknown) => {
    if (raw === undefined || raw === null) return current.listTasks();
    const args = requireObject(raw);
    if (args.itemId === undefined || args.itemId === "") {
      return current.listTasks();
    }
    return current.listTasks(requireString(args.itemId, "itemId"));
  });

  ipcMain.handle(LOCAL_WORK_CHANNELS.dispatch, (_e, raw: unknown) => {
    const args = requireObject(raw);
    const input: LocalWorkDispatchInput = {
      title: requireString(args.title, "title"),
      brief: requireString(args.brief, "brief"),
      assistantId: requireString(args.assistantId, "assistantId"),
      ...(args.itemId === undefined || args.itemId === ""
        ? {}
        : { itemId: requireString(args.itemId, "itemId") }),
      ...(args.notes === undefined
        ? {}
        : { notes: optionalString(args, "notes") ?? "" }),
      ...(args.coordinatorId === undefined || args.coordinatorId === ""
        ? {}
        : {
            coordinatorId: requireString(args.coordinatorId, "coordinatorId"),
          }),
      ...(args.workdir === undefined
        ? {}
        : { workdir: optionalString(args, "workdir") ?? "" }),
    };
    return current.dispatch(input);
  });
}

/** 退出前移除工作层事件订阅。 */
export function shutdownLocalWork(): void {
  manager?.dispose();
  manager = null;
  unsubscribeChanges?.();
  unsubscribeChanges = null;
  registered = false;
}
