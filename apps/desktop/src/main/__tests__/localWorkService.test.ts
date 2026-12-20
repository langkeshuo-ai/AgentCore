import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_WORK_CHANNELS } from "@shared/local-work-contract";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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

vi.mock("../cli-adapters", () => {
  const capabilities = {
    steer: false,
    interact: false,
    resume: true,
    fork: true,
    rewind: false,
    importHistory: false,
    contextBreakdown: false,
  };
  return {
    adapters: {
      claude: { capabilities },
      codex: { capabilities },
    },
    runCli: async function* runCli() {
      yield {
        type: "session",
        sessionId: "44444444-4444-4444-8444-444444444444",
      };
      yield { type: "content_delta", delta: "OK" };
      yield { type: "done" };
    },
  };
});

import {
  registerLocalCliIpc,
  shutdownLocalCliSessions,
} from "../local-cli-service";
import { registerLocalWorkIpc, shutdownLocalWork } from "../local-work-service";
import { fakeMagpie, testModel } from "./magpieTestKit";

let rootDir: string;
let workspace: string;

beforeAll(async () => {
  rootDir = await mkdtemp(join(tmpdir(), "agentcore-work-ipc-"));
  workspace = join(rootDir, "workspace");
  await mkdir(workspace, { recursive: true });
  state.rootDir = rootDir;
  state.roots = [{ absPath: workspace }];
  registerLocalCliIpc({
    magpie: fakeMagpie({ models: [testModel("test/model")] }),
  });
  registerLocalWorkIpc();
});

afterAll(async () => {
  shutdownLocalWork();
  shutdownLocalCliSessions();
  await rm(rootDir, { recursive: true, force: true });
});

beforeEach(() => {
  state.sent.length = 0;
});

async function invoke(channel: string, raw?: unknown) {
  const handler = state.handlers.get(channel);
  if (!handler) throw new Error(`missing handler ${channel}`);
  return (await handler({}, raw)) as unknown;
}

describe("registerLocalWorkIpc", () => {
  it("注册全部工作层通道并校验入参", async () => {
    for (const channel of Object.values(LOCAL_WORK_CHANNELS)) {
      if (channel === LOCAL_WORK_CHANNELS.changed) continue;
      expect(state.handlers.has(channel)).toBe(true);
    }
    await expect(
      invoke(LOCAL_WORK_CHANNELS.listAssistants, "bad"),
    ).resolves.toEqual([]);
    await expect(
      invoke(LOCAL_WORK_CHANNELS.createItem, "not-an-object"),
    ).rejects.toThrow(/Invalid local work request/);
    await expect(
      invoke(LOCAL_WORK_CHANNELS.createItem, { title: "" }),
    ).rejects.toThrow(/Invalid title/);
    await expect(
      invoke(LOCAL_WORK_CHANNELS.getItem, { itemId: "bad" }),
    ).rejects.toThrow(/Invalid itemId/);
    await expect(
      invoke(LOCAL_WORK_CHANNELS.archiveItem, {
        itemId: "T-1",
        reason: "done",
        note: 42,
      }),
    ).rejects.toThrow(/Invalid note/);
    await expect(
      invoke(LOCAL_WORK_CHANNELS.saveAssistant, {
        id: "dev",
        name: "研发",
        job: "实现",
        agent: "claude",
        enabled: "yes",
      }),
    ).rejects.toThrow(/Invalid enabled/);
    await expect(
      invoke(LOCAL_WORK_CHANNELS.saveAssistant, {
        id: "dev",
        name: "研发",
        job: "实现",
        agent: "claude",
        dispatchTo: [1],
      }),
    ).rejects.toThrow(/Invalid dispatchTo/);
    await expect(
      invoke(LOCAL_WORK_CHANNELS.dispatch, {
        title: "x",
        brief: "x",
        assistantId: "dev",
        itemId: "bad",
      }),
    ).rejects.toThrow(/Invalid itemId/);
  });

  it("事项、助手与派活的完整 IPC 流程", async () => {
    const item = (await invoke(LOCAL_WORK_CHANNELS.createItem, {
      title: "交付文档",
      notes: "验收：README",
      owner: "我",
    })) as { item: { id: string; title: string; owner: string | null } };
    expect(item.item.id).toBe("T-1");

    const updated = (await invoke(LOCAL_WORK_CHANNELS.updateItem, {
      itemId: "T-1",
      patch: { title: "交付文档 v2", owner: null },
    })) as { item: { title: string; owner: string | null } };
    expect(updated.item.title).toBe("交付文档 v2");
    expect(updated.item.owner).toBeNull();

    const archived = (await invoke(LOCAL_WORK_CHANNELS.archiveItem, {
      itemId: "T-1",
      reason: "done",
      note: "已验收",
    })) as { item: { status: string; archiveReason: string } };
    expect(archived.item.status).toBe("archived");
    expect(archived.item.archiveReason).toBe("done");
    const reopened = (await invoke(LOCAL_WORK_CHANNELS.reopenItem, {
      itemId: "T-1",
    })) as { item: { status: string } };
    expect(reopened.item.status).toBe("open");

    await invoke(LOCAL_WORK_CHANNELS.saveAssistant, {
      id: "dev",
      name: "产品研发",
      job: "实现与验证",
      agent: "claude",
      model: "test/model",
      effort: "high",
      workdir: workspace,
      dispatchTo: [],
    });
    await invoke(LOCAL_WORK_CHANNELS.saveAssistant, {
      id: "lead",
      name: "协调者",
      job: "派活",
      agent: "codex",
      model: "test/model",
      dispatchTo: [],
    });
    const assistants = (await invoke(
      LOCAL_WORK_CHANNELS.listAssistants,
    )) as Array<{ id: string }>;
    expect(assistants.map((entry) => entry.id)).toEqual(["dev", "lead"]);

    await expect(
      invoke(LOCAL_WORK_CHANNELS.dispatch, {
        itemId: "T-1",
        title: "交付文档 v2",
        brief: "请只回复 OK",
        assistantId: "dev",
        coordinatorId: "lead",
        workdir: workspace,
      }),
    ).rejects.toThrow(/可派发范围/);

    await invoke(LOCAL_WORK_CHANNELS.saveAssistant, {
      id: "lead",
      name: "协调者",
      job: "派活",
      agent: "codex",
      model: "test/model",
      dispatchTo: ["dev"],
    });
    await invoke(LOCAL_WORK_CHANNELS.saveAssistant, {
      id: "dev",
      name: "产品研发",
      job: "实现与验证",
      agent: "claude",
      model: "test/model",
      effort: "high",
      workdir: workspace,
      dispatchTo: [],
    });

    const dispatched = (await invoke(LOCAL_WORK_CHANNELS.dispatch, {
      itemId: "T-1",
      title: "交付文档 v2",
      brief: "请只回复 OK",
      assistantId: "dev",
      coordinatorId: "lead",
    })) as {
      task: { id: string; sessionId: string; status: string };
      item: { item: { status: string } };
    };
    expect(dispatched.item.item.status).toBe("in_progress");
    expect(dispatched.task.sessionId).toBeTruthy();

    type Detail = {
      tasks: Array<{ id: string; status: string; sessionId: string }>;
      progress: { completedTasks: number; percent: number };
    };
    let detail = (await invoke(LOCAL_WORK_CHANNELS.getItem, {
      itemId: "T-1",
    })) as Detail;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && detail.tasks[0]?.status !== "completed") {
      await new Promise((resolve) => setTimeout(resolve, 10));
      detail = (await invoke(LOCAL_WORK_CHANNELS.getItem, {
        itemId: "T-1",
      })) as Detail;
    }
    expect(detail.tasks[0].status).toBe("completed");
    expect(detail.progress.completedTasks).toBe(1);
    expect(detail.progress.percent).toBe(100);

    const tasks = (await invoke(LOCAL_WORK_CHANNELS.listTasks, {
      itemId: "T-1",
    })) as Array<{ id: string }>;
    expect(tasks).toHaveLength(1);
    expect(
      state.sent.some((entry) => entry.channel === LOCAL_WORK_CHANNELS.changed),
    ).toBe(true);

    const removed = (await invoke(LOCAL_WORK_CHANNELS.removeAssistant, {
      assistantId: "dev",
    })) as { removed: boolean };
    expect(removed.removed).toBe(true);
  });
});
