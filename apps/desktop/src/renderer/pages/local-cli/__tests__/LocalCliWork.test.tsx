// @vitest-environment jsdom
import type { FsRoot } from "@shared/ipc-contract";
import {
  type LocalCliMagpieCatalog,
  MAGPIE_MESSAGES,
  MAGPIE_MODEL_MESSAGES,
} from "@shared/local-cli-contract";
import type {
  LocalWorkApi,
  LocalWorkArchiveReason,
  LocalWorkAssistant,
  LocalWorkDispatchInput,
  LocalWorkItem,
  LocalWorkItemDetail,
  LocalWorkItemProgress,
  LocalWorkItemView,
  LocalWorkSaveAssistantInput,
  LocalWorkTask,
} from "@shared/local-work-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalCliAssistantsPage } from "../LocalCliAssistantsPage";
import { LocalCliItemsPage } from "../LocalCliItemsPage";

const ROOTS: FsRoot[] = [
  {
    id: "root-1",
    name: "demo",
    absPath: "C:\\work\\demo",
    addedAt: "2026-12-19T00:00:00.000Z",
  } as FsRoot,
];

const MAGPIE_READY: LocalCliMagpieCatalog = {
  status: {
    origin: "http://127.0.0.1:3425",
    state: "ready",
    version: "0.1.6651",
    message: MAGPIE_MESSAGES.ready,
  },
  models: [
    {
      id: "test/claude-model",
      displayName: "Claude Test",
      vendor: "test",
      contextLength: 200_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, reasoning: true, vision: false },
      reasoningLevels: ["low", "high", "max"],
      nativeEndpoints: ["/v1/chat/completions"],
      pricing: null,
    },
    {
      id: "test/codex-model",
      displayName: "Codex Test",
      vendor: "test",
      contextLength: 128_000,
      maxOutputTokens: 8_192,
      capabilities: { tools: true, reasoning: true, vision: false },
      reasoningLevels: ["low", "high", "ultra"],
      nativeEndpoints: ["/v1/chat/completions"],
      pricing: null,
    },
  ],
};

const MAGPIE_OFFLINE: LocalCliMagpieCatalog = {
  status: {
    origin: null,
    state: "unavailable",
    version: null,
    message: MAGPIE_MESSAGES.unavailable,
  },
  models: [],
};

function stubMagpie(catalog: LocalCliMagpieCatalog = MAGPIE_READY) {
  vi.stubGlobal("localCliApi", {
    magpieStatus: vi.fn().mockResolvedValue(catalog.status),
    listModels: vi.fn().mockResolvedValue(catalog),
    refreshMagpie: vi.fn().mockResolvedValue(catalog),
    getSettings: vi.fn().mockResolvedValue({ maxRunning: 4 }),
    updateSettings: vi.fn((input) => Promise.resolve(input)),
    listSessions: vi.fn().mockResolvedValue([]),
  });
}

const EMPTY_PROGRESS: LocalWorkItemProgress = {
  totalTasks: 0,
  activeTasks: 0,
  completedTasks: 0,
  failedTasks: 0,
  stoppedTasks: 0,
  percent: 0,
  latestActivityAt: null,
};

function makeItem(overrides: Partial<LocalWorkItem> = {}): LocalWorkItem {
  return {
    id: "T-1",
    title: "交付文档",
    notes: "验收：README",
    status: "open",
    owner: "我",
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

function makeTask(overrides: Partial<LocalWorkTask> = {}): LocalWorkTask {
  return {
    id: "task-1",
    itemId: "T-1",
    title: "交付文档",
    brief: "请只回复 OK",
    assistantId: "dev",
    coordinatorId: "lead",
    sessionId: "sess-1",
    turnId: "turn-1",
    status: "completed",
    agent: "claude",
    cwd: "C:\\work\\demo",
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

function assistant(
  overrides: Partial<LocalWorkAssistant> = {},
): LocalWorkAssistant {
  return {
    id: "dev",
    name: "产品研发",
    job: "实现与验证",
    agent: "claude",
    workdir: "C:\\work\\demo",
    enabled: true,
    dispatchTo: [],
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

interface WorkFixture {
  items: LocalWorkItemView[];
  assistants: LocalWorkAssistant[];
  details: Record<string, LocalWorkItemDetail>;
  api: LocalWorkApi;
}

function makeWorkFixture(): WorkFixture {
  const fixture: WorkFixture = {
    items: [],
    assistants: [
      assistant(),
      assistant({
        id: "lead",
        name: "协调者",
        job: "派活",
        dispatchTo: ["dev"],
      }),
    ],
    details: {},
    api: null as unknown as LocalWorkApi,
  };

  fixture.api = {
    listItems: vi.fn(async () => fixture.items),
    createItem: vi.fn(async (input) => {
      const item = makeItem({
        id: "T-1",
        title: input.title,
        notes: input.notes ?? "",
        owner: input.owner ?? null,
        status: "open",
      });
      fixture.items = [{ item, progress: EMPTY_PROGRESS }];
      fixture.details[item.id] = {
        item,
        progress: EMPTY_PROGRESS,
        tasks: [],
      };
      return fixture.items[0];
    }),
    getItem: vi.fn(async (itemId) => {
      const detail = fixture.details[itemId];
      if (!detail) throw new Error("not found");
      return {
        ...detail,
        item: detail.item,
        tasks: [...detail.tasks],
      };
    }),
    updateItem: vi.fn(async (itemId, patch) => {
      const detail = fixture.details[itemId];
      detail.item = {
        ...detail.item,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.owner !== undefined ? { owner: patch.owner } : {}),
      };
      fixture.items = fixture.items.map((entry) =>
        entry.item.id === itemId
          ? { item: detail.item, progress: detail.progress }
          : entry,
      );
      return { item: detail.item, progress: detail.progress };
    }),
    archiveItem: vi.fn(async (itemId, reason: LocalWorkArchiveReason) => {
      const detail = fixture.details[itemId];
      detail.item = {
        ...detail.item,
        status: "archived",
        archiveReason: reason,
      };
      fixture.items = fixture.items.map((entry) =>
        entry.item.id === itemId
          ? { item: detail.item, progress: detail.progress }
          : entry,
      );
      return { item: detail.item, progress: detail.progress };
    }),
    reopenItem: vi.fn(async (itemId) => {
      const detail = fixture.details[itemId];
      detail.item = { ...detail.item, status: "open" };
      fixture.items = fixture.items.map((entry) =>
        entry.item.id === itemId
          ? { item: detail.item, progress: detail.progress }
          : entry,
      );
      return { item: detail.item, progress: detail.progress };
    }),
    listAssistants: vi.fn(async () => fixture.assistants),
    saveAssistant: vi.fn(async (input: LocalWorkSaveAssistantInput) => {
      const saved = assistant({
        id: input.id,
        name: input.name,
        job: input.job,
        agent: input.agent,
        model: input.model || undefined,
        effort: input.effort,
        workdir: input.workdir || undefined,
        enabled: input.enabled ?? true,
        dispatchTo: input.dispatchTo ?? [],
      });
      const index = fixture.assistants.findIndex((a) => a.id === saved.id);
      if (index >= 0) fixture.assistants[index] = saved;
      else fixture.assistants = [...fixture.assistants, saved];
      return saved;
    }),
    removeAssistant: vi.fn(async (assistantId) => {
      fixture.assistants = fixture.assistants.filter(
        (a) => a.id !== assistantId,
      );
      return { removed: true };
    }),
    listTasks: vi.fn(async () => []),
    dispatch: vi.fn(async (input: LocalWorkDispatchInput) => {
      const detail = fixture.details[input.itemId ?? "T-1"];
      const task = makeTask({
        id: "task-9",
        itemId: detail.item.id,
        title: input.title,
        brief: input.brief,
        assistantId: input.assistantId,
        coordinatorId: input.coordinatorId,
        sessionId: "sess-9",
        turnId: "turn-9",
        status: "queued",
      });
      detail.tasks = [...detail.tasks, task];
      detail.item = { ...detail.item, status: "in_progress" };
      detail.progress = {
        ...EMPTY_PROGRESS,
        totalTasks: detail.tasks.length,
        activeTasks: 1,
        latestActivityAt: task.updatedAt,
      };
      fixture.items = fixture.items.map((entry) =>
        entry.item.id === detail.item.id
          ? { item: detail.item, progress: detail.progress }
          : entry,
      );
      return {
        task,
        item: { item: detail.item, progress: detail.progress },
        sessionId: task.sessionId,
        turnId: task.turnId,
        queued: true,
      };
    }),
    onChanged: vi.fn(() => () => {}),
  };
  return fixture;
}

function seedItems(fixture: WorkFixture) {
  const open = makeItem({ id: "T-1", title: "交付文档", owner: "我" });
  const archived = makeItem({
    id: "T-2",
    title: "旧事项",
    status: "archived",
    owner: "产品研发",
    archiveReason: "done",
  });
  const task = makeTask();
  fixture.details[open.id] = {
    item: open,
    progress: {
      ...EMPTY_PROGRESS,
      totalTasks: 1,
      completedTasks: 1,
      percent: 100,
      latestActivityAt: task.updatedAt,
    },
    tasks: [task],
  };
  fixture.details[archived.id] = {
    item: archived,
    progress: EMPTY_PROGRESS,
    tasks: [],
  };
  fixture.items = [open, archived].map((item) => ({
    item,
    progress: fixture.details[item.id].progress,
  }));
}

function renderItems() {
  return render(
    <MemoryRouter initialEntries={["/local-cli/items"]}>
      <Routes>
        <Route path="/local-cli/items" element={<LocalCliItemsPage />} />
        <Route
          path="/local-cli/:sessionId"
          element={<div data-testid="session-route" />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

function renderAssistants() {
  return render(
    <MemoryRouter initialEntries={["/local-cli/assistants"]}>
      <Routes>
        <Route
          path="/local-cli/assistants"
          element={<LocalCliAssistantsPage />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("LocalCliItemsPage", () => {
  it("展示看板 / 列表与视图过滤，并支持新建事项", async () => {
    const fixture = makeWorkFixture();
    seedItems(fixture);
    vi.stubGlobal("localWorkApi", fixture.api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderItems();

    await screen.findByTestId("item-card-T-1");
    expect(screen.getByTestId("item-board-column-open")).toBeTruthy();
    expect(
      within(screen.getByTestId("item-board-column-archived")).getByText(
        "旧事项",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("item-layout-list"));
    expect(screen.getByTestId("item-list")).toBeTruthy();

    fireEvent.click(screen.getByTestId("item-view-archived"));
    expect(screen.queryByTestId("item-card-T-1")).toBeNull();
    expect(screen.getByTestId("item-card-T-2")).toBeTruthy();

    fireEvent.click(screen.getByTestId("item-view-all"));
    fireEvent.click(screen.getByTestId("item-new-toggle"));
    fireEvent.change(screen.getByLabelText("事项标题"), {
      target: { value: "新事项" },
    });
    fireEvent.change(screen.getByLabelText("事项说明"), {
      target: { value: "验收：可运行" },
    });
    fireEvent.click(screen.getByText("创建事项"));

    await waitFor(() => {
      expect(fixture.api.createItem).toHaveBeenCalledWith({
        title: "新事项",
        notes: "验收：可运行",
        owner: "我",
      });
    });
    expect(await screen.findByTestId("item-detail")).toBeTruthy();
  });

  it("详情支持改负责人、归档 / 重开、派活与打开会话", async () => {
    const fixture = makeWorkFixture();
    seedItems(fixture);
    vi.stubGlobal("localWorkApi", fixture.api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderItems();

    fireEvent.click(await screen.findByTestId("item-card-T-1"));
    const detail = await screen.findByTestId("item-detail");
    expect(within(detail).getByText(/任务 1\/1 完成/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("编辑事项标题"), {
      target: { value: "交付文档 v2" },
    });
    fireEvent.click(screen.getByTestId("item-save"));
    await waitFor(() => {
      expect(fixture.api.updateItem).toHaveBeenCalledWith("T-1", {
        title: "交付文档 v2",
        notes: "验收：README",
      });
    });

    fireEvent.change(within(detail).getByLabelText("事项负责人"), {
      target: { value: "产品研发" },
    });
    await waitFor(() => {
      expect(fixture.api.updateItem).toHaveBeenCalledWith("T-1", {
        owner: "产品研发",
      });
    });

    fireEvent.change(screen.getByLabelText("协调者"), {
      target: { value: "lead" },
    });
    expect((screen.getByLabelText("目标助手") as HTMLSelectElement).value).toBe(
      "dev",
    );
    fireEvent.change(screen.getByLabelText("派活说明"), {
      target: { value: "请只回复 OK" },
    });
    fireEvent.click(screen.getByTestId("item-dispatch-submit"));
    await waitFor(() => {
      expect(fixture.api.dispatch).toHaveBeenCalledWith({
        itemId: "T-1",
        title: "交付文档 v2",
        brief: "请只回复 OK",
        assistantId: "dev",
        coordinatorId: "lead",
        workdir: "C:\\work\\demo",
      });
    });
    expect(await screen.findByTestId("item-dispatch-notice")).toBeTruthy();
    const newTask = await screen.findByTestId("item-task-task-9");
    fireEvent.click(within(newTask).getByText("打开会话"));
    expect(await screen.findByTestId("session-route")).toBeTruthy();

    // 返回并归档 / 重开
    cleanup();
    renderItems();
    fireEvent.click(await screen.findByTestId("item-card-T-1"));
    await screen.findByTestId("item-detail");
    fireEvent.click(screen.getByTestId("item-archive"));
    await waitFor(() => {
      expect(fixture.api.archiveItem).toHaveBeenCalledWith(
        "T-1",
        "done",
        undefined,
      );
    });
    expect(await screen.findByTestId("item-reopen")).toBeTruthy();
    fireEvent.click(screen.getByTestId("item-reopen"));
    await waitFor(() => {
      expect(fixture.api.reopenItem).toHaveBeenCalledWith("T-1");
    });
  });

  it("派活缺少必填项时在详情内报错且不调用 IPC", async () => {
    const fixture = makeWorkFixture();
    seedItems(fixture);
    vi.stubGlobal("localWorkApi", fixture.api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderItems();

    fireEvent.click(await screen.findByTestId("item-card-T-1"));
    await screen.findByTestId("item-detail");
    fireEvent.click(screen.getByTestId("item-dispatch-submit"));
    expect(
      (await screen.findByTestId("item-detail-error")).textContent,
    ).toContain("请选择要派活的助手");
    expect(fixture.api.dispatch).not.toHaveBeenCalled();
  });
});

describe("LocalCliAssistantsPage", () => {
  it("新建助手并配置可派发范围，支持编辑与删除", async () => {
    const fixture = makeWorkFixture();
    vi.stubGlobal("localWorkApi", fixture.api);
    stubMagpie();
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderAssistants();

    expect(await screen.findByTestId("assistant-row-dev")).toBeTruthy();
    fireEvent.click(screen.getByTestId("assistant-new"));
    fireEvent.change(screen.getByLabelText("助手 ID"), {
      target: { value: "lead" },
    });
    fireEvent.change(screen.getByLabelText("助手名称"), {
      target: { value: "协调者" },
    });
    fireEvent.change(screen.getByLabelText("助手职责"), {
      target: { value: "拆解并派活" },
    });
    await waitFor(() =>
      expect(
        (screen.getByTestId("assistant-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    fireEvent.change(screen.getByTestId("assistant-model"), {
      target: { value: "test/claude-model" },
    });
    fireEvent.change(screen.getByLabelText("默认工作区"), {
      target: { value: "C:\\work\\demo" },
    });
    fireEvent.click(screen.getByTestId("assistant-dispatch-to-dev"));
    fireEvent.click(screen.getByTestId("assistant-save"));

    await waitFor(() => {
      expect(fixture.api.saveAssistant).toHaveBeenCalledWith({
        id: "lead",
        name: "协调者",
        job: "拆解并派活",
        agent: "claude",
        model: "test/claude-model",
        effort: undefined,
        workdir: "C:\\work\\demo",
        enabled: true,
        dispatchTo: ["dev"],
      });
    });
    expect(await screen.findByTestId("assistant-row-lead")).toBeTruthy();

    fireEvent.click(screen.getByTestId("assistant-delete-dev"));
    await waitFor(() => {
      expect(fixture.api.removeAssistant).toHaveBeenCalledWith("dev");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("assistant-row-dev")).toBeNull();
    });
  });

  it("必填校验失败时展示错误", async () => {
    const fixture = makeWorkFixture();
    vi.stubGlobal("localWorkApi", fixture.api);
    stubMagpie();
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderAssistants();

    await screen.findByTestId("assistant-row-dev");
    fireEvent.click(screen.getByTestId("assistant-new"));
    await waitFor(() =>
      expect(
        (screen.getByTestId("assistant-save") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByTestId("assistant-save"));
    expect(
      (await screen.findByTestId("assistant-error")).textContent,
    ).toContain("请填写助手 ID、名称与职责");
    expect(fixture.api.saveAssistant).not.toHaveBeenCalled();

    // 填好必填项但未选模型时给出明确提示且不调用 IPC。
    fireEvent.change(screen.getByLabelText("助手 ID"), {
      target: { value: "assistant-9" },
    });
    fireEvent.change(screen.getByLabelText("助手名称"), {
      target: { value: "新助手" },
    });
    fireEvent.change(screen.getByLabelText("助手职责"), {
      target: { value: "做点事" },
    });
    fireEvent.click(screen.getByTestId("assistant-save"));
    expect(
      (await screen.findByTestId("assistant-error")).textContent,
    ).toContain(MAGPIE_MODEL_MESSAGES.required);
    expect(fixture.api.saveAssistant).not.toHaveBeenCalled();
  });

  it("助手模型与推理强度来自 Magpie 目录，离线禁用保存，旧模型不自动替换", async () => {
    const fixture = makeWorkFixture();
    vi.stubGlobal("localWorkApi", fixture.api);
    stubMagpie();
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderAssistants();
    await screen.findByTestId("assistant-row-dev");
    fireEvent.click(screen.getByTestId("assistant-new"));
    fireEvent.change(screen.getByLabelText("助手 ID"), {
      target: { value: "codex-dev" },
    });
    fireEvent.change(screen.getByLabelText("助手名称"), {
      target: { value: "Codex 助手" },
    });
    fireEvent.change(screen.getByLabelText("助手职责"), {
      target: { value: "写代码" },
    });
    await waitFor(() =>
      expect(
        (screen.getByTestId("assistant-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    expect(
      screen.getByTestId("magpie-status-card").getAttribute("data-state"),
    ).toBe("ready");
    expect(screen.getByTestId("magpie-version").textContent).toContain(
      "0.1.6651",
    );
    fireEvent.change(screen.getByLabelText("CLI 类型"), {
      target: { value: "codex" },
    });
    fireEvent.change(screen.getByTestId("assistant-model"), {
      target: { value: "test/codex-model" },
    });
    const effort = screen.getByTestId("assistant-effort") as HTMLSelectElement;
    expect([...effort.options].map((o) => o.value)).toContain("ultra");
    fireEvent.change(effort, { target: { value: "ultra" } });
    // Claude 不接受 ultra 档位：切换 CLI 后清掉不支持的旧档位。
    fireEvent.change(screen.getByLabelText("CLI 类型"), {
      target: { value: "claude" },
    });
    await waitFor(() => expect(effort.value).toBe(""));
    expect([...effort.options].map((o) => o.value)).not.toContain("ultra");
    fireEvent.change(screen.getByLabelText("CLI 类型"), {
      target: { value: "codex" },
    });
    fireEvent.change(effort, { target: { value: "ultra" } });
    fireEvent.click(screen.getByTestId("assistant-save"));
    await waitFor(() =>
      expect(fixture.api.saveAssistant).toHaveBeenCalledWith({
        id: "codex-dev",
        name: "Codex 助手",
        job: "写代码",
        agent: "codex",
        model: "test/codex-model",
        effort: "ultra",
        workdir: "",
        enabled: true,
        dispatchTo: [],
      }),
    );
    cleanup();

    // 离线：状态卡片展示错误文案，保存按钮禁用。
    const offlineFixture = makeWorkFixture();
    vi.stubGlobal("localWorkApi", offlineFixture.api);
    stubMagpie(MAGPIE_OFFLINE);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderAssistants();
    await screen.findByTestId("assistant-row-dev");
    fireEvent.click(screen.getByTestId("assistant-new"));
    await waitFor(() =>
      expect(
        screen.getByTestId("magpie-status-card").getAttribute("data-state"),
      ).toBe("unavailable"),
    );
    expect(screen.getByTestId("magpie-status-message").textContent).toBe(
      MAGPIE_MESSAGES.unavailable,
    );
    expect(
      (screen.getByTestId("assistant-save") as HTMLButtonElement).disabled,
    ).toBe(true);
    cleanup();

    // 已保存助手模型不在当前目录：保留旧选择并标出，保存时报明确错误。
    const staleFixture = makeWorkFixture();
    staleFixture.assistants[0] = assistant({
      id: "dev",
      name: "产品研发",
      job: "实现与验证",
      model: "old/model",
      workdir: "C:\\work\\demo",
      enabled: true,
      dispatchTo: [],
    });
    vi.stubGlobal("localWorkApi", staleFixture.api);
    stubMagpie();
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderAssistants();
    const row = await screen.findByTestId("assistant-row-dev");
    fireEvent.click(within(row).getByTestId("assistant-edit-dev"));
    await screen.findByTestId("assistant-model-stale");
    const staleSelect = screen.getByTestId(
      "assistant-model",
    ) as HTMLSelectElement;
    expect(staleSelect.value).toBe("old/model");
    expect(
      [...staleSelect.options].some(
        (option) =>
          option.value === "old/model" &&
          option.textContent?.includes("不在当前目录"),
      ),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("assistant-save"));
    expect(
      (await screen.findByTestId("assistant-error")).textContent,
    ).toContain(MAGPIE_MODEL_MESSAGES.missing);
    expect(staleFixture.api.saveAssistant).not.toHaveBeenCalled();
  });
});
