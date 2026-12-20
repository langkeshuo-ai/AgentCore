import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_CLI_AUTOMATION_CHANNELS } from "@shared/local-cli-automation-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; args: unknown[] }>,
}));

vi.mock("electron", () => ({
  app: { getPath: () => "" },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      state.handlers.set(channel, handler);
    },
  },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, ...args: unknown[]) =>
            state.sent.push({ channel, args }),
        },
      },
    ],
  },
}));

import type { CliEvent } from "../cli-adapters";
import { CliSessionManager, type RunTurn } from "../cli-sessions/manager";
import {
  registerLocalCliAutomationIpc,
  shutdownLocalCliAutomation,
} from "../local-cli-automation-service";
import { permissiveMagpie } from "./magpieTestKit";

let rootDir: string;
let workspace: string;

const run: RunTurn = (_agent, turn) =>
  (async function* (): AsyncGenerator<CliEvent> {
    yield { type: "session", sessionId: randomUUID() };
    yield { type: "content_delta", delta: `ok:${turn.prompt}` };
    yield { type: "done" };
  })();

function invoke<T = unknown>(channel: string, payload?: unknown): Promise<T> {
  const handler = state.handlers.get(channel);
  if (!handler) throw new Error(`missing handler: ${channel}`);
  return Promise.resolve().then(() => handler({}, payload)) as Promise<T>;
}

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-automation-ipc-"));
  workspace = join(rootDir, "workspace");
  await mkdir(workspace, { recursive: true });
  state.handlers.clear();
  state.sent.length = 0;
});

afterEach(async () => {
  shutdownLocalCliAutomation();
  await rm(rootDir, { recursive: true, force: true });
});

describe("本地 CLI 自动化 IPC 服务", () => {
  it("注册全部通道并校验入参，创建/广播自动化与任务", async () => {
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const service = registerLocalCliAutomationIpc(manager, {
      rootDir: join(rootDir, "automation"),
    });
    for (const channel of [
      LOCAL_CLI_AUTOMATION_CHANNELS.listSchedules,
      LOCAL_CLI_AUTOMATION_CHANNELS.createSchedule,
      LOCAL_CLI_AUTOMATION_CHANNELS.updateSchedule,
      LOCAL_CLI_AUTOMATION_CHANNELS.deleteSchedule,
      LOCAL_CLI_AUTOMATION_CHANNELS.setScheduleState,
      LOCAL_CLI_AUTOMATION_CHANNELS.runScheduleNow,
      LOCAL_CLI_AUTOMATION_CHANNELS.dispatchTask,
      LOCAL_CLI_AUTOMATION_CHANNELS.listTasks,
    ]) {
      expect(state.handlers.has(channel)).toBe(true);
    }

    await expect(
      invoke(LOCAL_CLI_AUTOMATION_CHANNELS.createSchedule, null),
    ).rejects.toThrow(/Invalid local CLI automation request/);
    await expect(
      invoke(LOCAL_CLI_AUTOMATION_CHANNELS.createSchedule, {
        name: "bad",
        cron: "bad cron",
        cwd: workspace,
        prompt: "x",
      }),
    ).rejects.toThrow(/cron/);
    await expect(
      invoke(LOCAL_CLI_AUTOMATION_CHANNELS.updateSchedule, {
        id: randomUUID(),
        patch: { name: 123 },
      }),
    ).rejects.toThrow(/Invalid name/);

    const created = await invoke<{ id: string; title: string }>(
      LOCAL_CLI_AUTOMATION_CHANNELS.createSchedule,
      {
        name: "ipc-job",
        cron: "0 9 * * *",
        cwd: workspace,
        model: "test/model",
        prompt: "hello ipc",
        fallback: ["codex:test/fallback"],
        once: true,
        reuseSession: "fresh",
      },
    );
    expect(created.title).toBe("ipc-job");
    expect(
      state.sent.some(
        (entry) =>
          entry.channel === LOCAL_CLI_AUTOMATION_CHANNELS.scheduleChanged,
      ),
    ).toBe(true);

    const updated = await invoke<{ title: string }>(
      LOCAL_CLI_AUTOMATION_CHANNELS.updateSchedule,
      {
        id: created.id,
        patch: { title: "IPC 标题", fallback: null },
      },
    );
    expect(updated.title).toBe("IPC 标题");

    const runResult = await invoke<{ status: string; trigger: string }>(
      LOCAL_CLI_AUTOMATION_CHANNELS.runScheduleNow,
      { id: created.id, note: "手动" },
    );
    expect(runResult).toMatchObject({ status: "completed", trigger: "manual" });

    const archived = await invoke<{ archived: boolean; enabled: boolean }>(
      LOCAL_CLI_AUTOMATION_CHANNELS.setScheduleState,
      { id: created.id, patch: { archived: true } },
    );
    expect(archived).toMatchObject({ archived: true, enabled: false });

    const listed = await invoke<Array<{ id: string }>>(
      LOCAL_CLI_AUTOMATION_CHANNELS.listSchedules,
    );
    expect(listed.map((item) => item.id)).toEqual([created.id]);

    const from = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const to = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });
    const task = await invoke<{ id: string; status: string }>(
      LOCAL_CLI_AUTOMATION_CHANNELS.dispatchTask,
      {
        fromSessionId: from.session.id,
        toSessionId: to.session.id,
        prompt: "ipc 派发",
      },
    );
    expect(task.id).toBeTruthy();
    const settled = await service.waitForTask(task.id);
    expect(settled).toMatchObject({
      status: "completed",
      delivered: true,
      result: "ok:ipc 派发",
    });
    expect(
      state.sent.some(
        (entry) => entry.channel === LOCAL_CLI_AUTOMATION_CHANNELS.taskChanged,
      ),
    ).toBe(true);

    const tasks = await invoke<Array<{ id: string }>>(
      LOCAL_CLI_AUTOMATION_CHANNELS.listTasks,
      { sessionId: to.session.id },
    );
    expect(tasks.map((item) => item.id)).toEqual([task.id]);
    const allTasks = await invoke<Array<{ id: string }>>(
      LOCAL_CLI_AUTOMATION_CHANNELS.listTasks,
    );
    expect(allTasks).toHaveLength(1);

    await expect(
      invoke(LOCAL_CLI_AUTOMATION_CHANNELS.deleteSchedule, { id: created.id }),
    ).resolves.toEqual({ id: created.id });
    await expect(
      invoke(LOCAL_CLI_AUTOMATION_CHANNELS.deleteSchedule, { id: "bad" }),
    ).rejects.toThrow(/Invalid scheduleId/);
  });

  it("shutdown 后重新注册可再次工作", async () => {
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    registerLocalCliAutomationIpc(manager, {
      rootDir: join(rootDir, "automation"),
    });
    shutdownLocalCliAutomation();
    const again = registerLocalCliAutomationIpc(manager, {
      rootDir: join(rootDir, "automation"),
    });
    expect(await again.listSchedules()).toEqual([]);
  });
});
