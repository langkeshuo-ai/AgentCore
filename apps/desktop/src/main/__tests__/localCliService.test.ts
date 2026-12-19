import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { LOCAL_CLI_CHANNELS } from "@shared/local-cli-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rootDir: "",
  roots: [] as Array<{ absPath: string }>,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; args: unknown[] }>,
}));

vi.mock("electron", () => ({
  app: { getPath: () => state.rootDir },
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

vi.mock("../fs/roots", () => ({
  ensureReady: vi.fn(async () => {}),
  getAllRoots: () => state.roots,
}));

import {
  registerLocalCliIpc,
  shutdownLocalCliSessions,
  validateAuthorizedWorkspace,
} from "../local-cli-service";

let rootDir: string;
let workspace: string;

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-ipc-"));
  workspace = join(rootDir, "workspace");
  await mkdir(workspace, { recursive: true });
  state.rootDir = rootDir;
  state.roots = [{ absPath: workspace }];
  state.handlers.clear();
  state.sent.length = 0;
});

afterEach(async () => {
  shutdownLocalCliSessions();
  await rm(rootDir, { recursive: true, force: true });
});

describe("validateAuthorizedWorkspace", () => {
  it("只允许已授权本地根目录及其子目录", async () => {
    const nested = join(workspace, "nested");
    await mkdir(nested, { recursive: true });
    await expect(
      validateAuthorizedWorkspace(workspace),
    ).resolves.toBeUndefined();
    await expect(validateAuthorizedWorkspace(nested)).resolves.toBeUndefined();

    const outside = join(rootDir, "outside");
    await mkdir(outside, { recursive: true });
    await expect(validateAuthorizedWorkspace(outside)).rejects.toThrow(
      /尚未在桌面端授权/,
    );
  });

  it("拒绝相对路径、磁盘根、用户主目录与非目录", async () => {
    await expect(validateAuthorizedWorkspace("relative/path")).rejects.toThrow(
      /绝对路径/,
    );
    await expect(
      validateAuthorizedWorkspace(parse(workspace).root),
    ).rejects.toThrow(/磁盘根目录/);
    await expect(validateAuthorizedWorkspace(homedir())).rejects.toThrow(
      /用户主目录/,
    );
    const file = join(rootDir, "file.txt");
    await writeFile(file, "x");
    await expect(validateAuthorizedWorkspace(file)).rejects.toThrow(/目录/);
    await expect(
      validateAuthorizedWorkspace(join(rootDir, "missing")),
    ).rejects.toThrow(/不存在/);
  });
});

describe("registerLocalCliIpc", () => {
  it("注册 IPC 通道并校验入参，退出时清理", async () => {
    registerLocalCliIpc();
    for (const channel of Object.values(LOCAL_CLI_CHANNELS)) {
      if (
        channel === LOCAL_CLI_CHANNELS.event ||
        channel === LOCAL_CLI_CHANNELS.queue
      ) {
        continue;
      }
      expect(state.handlers.has(channel)).toBe(true);
    }
    const invoke = async (channel: string, raw?: unknown) => {
      const handler = state.handlers.get(channel);
      if (!handler) throw new Error(`missing handler ${channel}`);
      return (await handler({}, raw)) as unknown;
    };

    await expect(
      invoke(LOCAL_CLI_CHANNELS.createSession, "not-an-object"),
    ).rejects.toThrow(/Invalid local CLI request/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.createSession, { agent: "claude", cwd: "" }),
    ).rejects.toThrow(/Invalid cwd/);

    const created = (await invoke(LOCAL_CLI_CHANNELS.createSession, {
      agent: "claude",
      cwd: workspace,
      model: "",
    })) as { session: { id: string; model?: string } };
    expect(created.session.model).toBeUndefined();

    const listed = (await invoke(LOCAL_CLI_CHANNELS.listSessions)) as unknown[];
    expect(listed).toHaveLength(1);
    const detail = (await invoke(LOCAL_CLI_CHANNELS.getSession, {
      sessionId: created.session.id,
    })) as { events: unknown[] };
    expect(detail.events).toEqual([]);
    expect(
      await invoke(LOCAL_CLI_CHANNELS.stopTurn, {
        sessionId: created.session.id,
      }),
    ).toBe(false);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.cancelQueued, {
        sessionId: created.session.id,
        queueId: "not-a-uuid",
      }),
    ).rejects.toThrow(/Invalid queueId/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.cancelQueued, {
        sessionId: created.session.id,
      }),
    ).rejects.toThrow(/Invalid queueId/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.cancelQueued, "not-an-object"),
    ).rejects.toThrow(/Invalid local CLI request/);
    const caps = (await invoke(LOCAL_CLI_CHANNELS.capabilities)) as {
      interaction: { interact: boolean };
      steering: { supported: boolean };
    };
    expect(caps.interaction.interact).toBe(false);
    expect(caps.steering.supported).toBe(false);

    shutdownLocalCliSessions();
  });
});
