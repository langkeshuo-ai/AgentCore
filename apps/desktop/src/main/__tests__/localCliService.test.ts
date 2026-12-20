import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  validateAuthorizedWorktreePath,
} from "../local-cli-service";
import { fakeMagpie, testModel } from "./magpieTestKit";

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

describe("validateAuthorizedWorktreePath", () => {
  it("允许默认 worktree 根目录与已授权工作区，拒绝根目录、主目录与未授权路径", async () => {
    const worktreeRoot = join(rootDir, "worktrees");
    await expect(
      validateAuthorizedWorktreePath(
        join(worktreeRoot, "session-1"),
        worktreeRoot,
      ),
    ).resolves.toBeUndefined();
    await expect(
      validateAuthorizedWorktreePath(join(workspace, "wt-1"), worktreeRoot),
    ).resolves.toBeUndefined();
    await expect(
      validateAuthorizedWorktreePath("relative/wt", worktreeRoot),
    ).rejects.toThrow(/绝对路径/);
    await expect(
      validateAuthorizedWorktreePath(parse(workspace).root, worktreeRoot),
    ).rejects.toThrow(/磁盘根目录/);
    await expect(
      validateAuthorizedWorktreePath(homedir(), worktreeRoot),
    ).rejects.toThrow(/用户主目录/);
    await expect(
      validateAuthorizedWorktreePath(
        join(rootDir, "elsewhere", "wt"),
        worktreeRoot,
      ),
    ).rejects.toThrow(/尚未在桌面端授权/);
  });
});

describe("registerLocalCliIpc", () => {
  it("注册 IPC 通道并校验入参，退出时清理", async () => {
    const magpie = fakeMagpie({ models: [testModel("test/model")] });
    registerLocalCliIpc({ magpie });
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

    await expect(
      invoke(LOCAL_CLI_CHANNELS.createSession, {
        agent: "claude",
        cwd: workspace,
        model: "",
      }),
    ).rejects.toThrow(/请从 Magpie 当前目录选择聊天模型/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.createSession, {
        agent: "claude",
        cwd: workspace,
        model: "missing/model",
      }),
    ).rejects.toThrow(/请从 Magpie 当前目录重新选择聊天模型/);

    const status = (await invoke(LOCAL_CLI_CHANNELS.magpieStatus)) as {
      state: string;
      origin: string | null;
    };
    expect(status).toMatchObject({
      state: "ready",
      origin: "http://127.0.0.1:3425",
    });
    const catalog = (await invoke(LOCAL_CLI_CHANNELS.listModels)) as {
      models: Array<{ id: string }>;
    };
    expect(catalog.models.map((model) => model.id)).toEqual(["test/model"]);
    const refreshed = (await invoke(LOCAL_CLI_CHANNELS.refreshMagpie)) as {
      status: { state: string };
    };
    expect(refreshed.status.state).toBe("ready");
    const settings = (await invoke(LOCAL_CLI_CHANNELS.getSettings)) as {
      maxRunning: number;
    };
    expect(settings.maxRunning).toBe(4);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.updateSettings, "not-an-object"),
    ).rejects.toThrow(/Invalid local CLI request/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.updateSettings, { maxRunning: 0 }),
    ).rejects.toThrow(/Invalid maxRunning/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.updateSettings, { maxRunning: 1.5 }),
    ).rejects.toThrow(/Invalid maxRunning/);
    const updatedSettings = (await invoke(LOCAL_CLI_CHANNELS.updateSettings, {
      maxRunning: 2,
    })) as { maxRunning: number };
    expect(updatedSettings.maxRunning).toBe(2);
    const storedSettings = JSON.parse(
      await readFile(join(rootDir, "local-cli-settings.json"), "utf-8"),
    ) as { maxRunning?: number };
    expect(storedSettings.maxRunning).toBe(2);

    const created = (await invoke(LOCAL_CLI_CHANNELS.createSession, {
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    })) as { session: { id: string; model?: string } };
    expect(created.session.model).toBe("test/model");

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
    await expect(
      invoke(LOCAL_CLI_CHANNELS.sendTurn, {
        sessionId: created.session.id,
        prompt: "hi",
        mode: "bad",
      }),
    ).rejects.toThrow(/Invalid send mode/);
    const pausedQueue = (await invoke(LOCAL_CLI_CHANNELS.pauseQueue, {
      sessionId: created.session.id,
    })) as { paused?: boolean };
    expect(pausedQueue.paused).toBe(true);
    const resumedQueue = (await invoke(LOCAL_CLI_CHANNELS.resumeQueue, {
      sessionId: created.session.id,
    })) as { paused?: boolean };
    expect(resumedQueue.paused).toBe(false);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.pauseQueue, "not-an-object"),
    ).rejects.toThrow(/Invalid local CLI request/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.resumeQueue, { sessionId: "bad" }),
    ).rejects.toThrow(/Invalid sessionId/);
    const caps = (await invoke(LOCAL_CLI_CHANNELS.capabilities)) as {
      interaction: { interact: boolean };
      steering: { supported: boolean };
    };
    expect(caps.interaction.interact).toBe(false);
    expect(caps.steering.supported).toBe(false);
    expect(
      (caps as { forking?: { supported: boolean } }).forking?.supported,
    ).toBe(true);

    // 新增通道的入参校验。
    await expect(
      invoke(LOCAL_CLI_CHANNELS.forkSession, { sessionId: created.session.id }),
    ).rejects.toThrow(/Invalid turnId/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.forkSession, "not-an-object"),
    ).rejects.toThrow(/Invalid local CLI request/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.rerunTurn, {
        sessionId: created.session.id,
        turnId: "",
      }),
    ).rejects.toThrow(/Invalid turnId/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.rewindSession, {
        sessionId: created.session.id,
        turnId: "11111111-1111-4111-8111-111111111111",
        scope: "everything",
      }),
    ).rejects.toThrow(/Invalid scope/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.rewindSession, {
        sessionId: created.session.id,
        turnId: "11111111-1111-4111-8111-111111111111",
      }),
    ).rejects.toThrow(/Invalid scope/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.deleteSession, {
        sessionId: created.session.id,
        deleteWorktree: "yes",
      }),
    ).rejects.toThrow(/Invalid deleteWorktree/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.deleteWorktree, { sessionId: "bad" }),
    ).rejects.toThrow(/Invalid sessionId/);
    await expect(
      invoke(LOCAL_CLI_CHANNELS.createSession, {
        agent: "claude",
        cwd: workspace,
        worktree: { enabled: "yes" },
      }),
    ).rejects.toThrow(/Invalid worktree.enabled/);
    // 删除会话（无 worktree）。
    const removed = (await invoke(LOCAL_CLI_CHANNELS.deleteSession, {
      sessionId: created.session.id,
    })) as { worktreeRemoved: boolean };
    expect(removed.worktreeRemoved).toBe(false);

    shutdownLocalCliSessions();
  });

  it("注册时读取已保存的并发上限设置，设置文件损坏时回落到默认值", async () => {
    await writeFile(
      join(rootDir, "local-cli-settings.json"),
      JSON.stringify({ maxRunning: 3 }),
      "utf-8",
    );
    registerLocalCliIpc({
      magpie: fakeMagpie({ models: [testModel("test/model")] }),
    });
    const handler = state.handlers.get(LOCAL_CLI_CHANNELS.getSettings);
    if (!handler) throw new Error("missing getSettings handler");
    expect((await handler({}, undefined)) as { maxRunning: number }).toEqual({
      maxRunning: 3,
    });
    shutdownLocalCliSessions();

    await writeFile(join(rootDir, "local-cli-settings.json"), "not-json");
    state.handlers.clear();
    registerLocalCliIpc({
      magpie: fakeMagpie({ models: [testModel("test/model")] }),
    });
    const fallbackHandler = state.handlers.get(LOCAL_CLI_CHANNELS.getSettings);
    if (!fallbackHandler) throw new Error("missing getSettings handler");
    expect(
      (await fallbackHandler({}, undefined)) as { maxRunning: number },
    ).toEqual({ maxRunning: 4 });
  });
});
