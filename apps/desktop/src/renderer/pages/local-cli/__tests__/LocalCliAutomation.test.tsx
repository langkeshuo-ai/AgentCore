import { LOCAL_CLI_PANE_STORAGE_KEY } from "@/lib/localCliPanes";
import { uiRemove } from "@/lib/uiStorage";
import type { FsRoot } from "@shared/ipc-contract";
import type {
  LocalCliAutomationApi,
  LocalCliSchedule,
  LocalCliTask,
} from "@shared/local-cli-automation-contract";
import type {
  LocalCliCapabilities,
  LocalCliCapabilityReport,
  LocalCliSessionDetail,
  LocalCliSessionView,
} from "@shared/local-cli-contract";
import {
  LOCAL_CLI_FORK_RECONSTRUCTED_NOTE,
  LOCAL_CLI_INTERACT_FALLBACK,
  LOCAL_CLI_REWIND_NOTE,
  LOCAL_CLI_STEER_FALLBACK,
  type LocalCliMagpieCatalog,
  MAGPIE_MESSAGES,
  MAGPIE_MODEL_MESSAGES,
} from "@shared/local-cli-contract";
import type { LocalCliApi } from "@shared/local-cli-contract";
// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalCliPage } from "../LocalCliPage";

const CAPS: LocalCliCapabilities = {
  steer: false,
  interact: false,
  resume: true,
  fork: false,
  rewind: false,
  importHistory: false,
  contextBreakdown: false,
};

const REPORT: LocalCliCapabilityReport = {
  agents: { claude: CAPS, codex: CAPS },
  interaction: { interact: false, fallback: LOCAL_CLI_INTERACT_FALLBACK },
  steering: { supported: false, fallback: LOCAL_CLI_STEER_FALLBACK },
  forking: {
    supported: true,
    nativeByAgent: { claude: true, codex: true },
    fallback: LOCAL_CLI_FORK_RECONSTRUCTED_NOTE,
  },
  rewinding: { conversation: true, code: true, note: LOCAL_CLI_REWIND_NOTE },
};

const ROOTS: FsRoot[] = [
  {
    id: "root-1",
    name: "demo",
    absPath: "C:\\work\\demo",
    addedAt: "2026-12-19T00:00:00.000Z",
  } as FsRoot,
];

function sessionView(id: string, title: string): LocalCliSessionView {
  return {
    session: {
      id,
      agent: "claude",
      cwd: "C:\\work\\demo",
      title,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
      turnCount: 1,
      lastStatus: "completed",
    },
    running: false,
    queuedCount: 0,
    capabilities: CAPS,
  };
}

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
      reasoningLevels: ["low", "high", "max", "ultra"],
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

function makeCliApi(
  sessions: LocalCliSessionView[],
  overrides: Partial<LocalCliApi> = {},
): LocalCliApi {
  return {
    magpieStatus: vi.fn().mockResolvedValue(MAGPIE_READY.status),
    listModels: vi.fn().mockResolvedValue(MAGPIE_READY),
    refreshMagpie: vi.fn().mockResolvedValue(MAGPIE_READY),
    getSettings: vi.fn().mockResolvedValue({ maxRunning: 4 }),
    updateSettings: vi.fn((input) => Promise.resolve(input)),
    listSessions: vi.fn().mockResolvedValue(sessions),
    createSession: vi.fn(),
    getSession: vi.fn(),
    sendTurn: vi.fn().mockResolvedValue({
      turnId: "t2",
      queueId: "q2",
      queued: false,
    }),
    stopTurn: vi.fn().mockResolvedValue(true),
    cancelQueued: vi.fn().mockResolvedValue(null),
    pauseQueue: vi.fn(),
    resumeQueue: vi.fn(),
    forkSession: vi.fn(),
    rerunTurn: vi.fn(),
    rewindSession: vi.fn(),
    deleteSession: vi.fn(),
    deleteWorktree: vi.fn(),
    capabilities: vi.fn().mockResolvedValue(REPORT),
    onEvent: vi.fn(() => () => {}),
    onQueue: vi.fn(() => () => {}),
    ...overrides,
  };
}

function schedule(overrides: Partial<LocalCliSchedule> = {}): LocalCliSchedule {
  return {
    id: "sched-1",
    name: "cmd-weekly",
    title: "cmd-weekly",
    kind: "command",
    cron: "* * * * *",
    command: "echo hi",
    once: false,
    reuseSession: "fresh",
    enabled: true,
    archived: false,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    nextRunAt: "2026-12-20T01:00:00.000Z",
    runs: [],
    ...overrides,
  };
}

function task(overrides: Partial<LocalCliTask> = {}): LocalCliTask {
  return {
    id: "task-1",
    fromSessionId: "from-1",
    toSessionId: "to-2",
    prompt: "做点事",
    status: "queued",
    createdAt: "2026-12-20T00:00:00.000Z",
    turnId: "turn-1",
    queueId: "queue-1",
    deliverResult: true,
    delivered: false,
    ...overrides,
  };
}

function makeAutomationApi(
  overrides: Partial<LocalCliAutomationApi> = {},
): LocalCliAutomationApi {
  return {
    listSchedules: vi.fn().mockResolvedValue([]),
    createSchedule: vi.fn(),
    updateSchedule: vi.fn(),
    deleteSchedule: vi.fn().mockResolvedValue({ id: "sched-1" }),
    setScheduleState: vi.fn(),
    runScheduleNow: vi.fn(),
    dispatchTask: vi.fn(),
    listTasks: vi.fn().mockResolvedValue([]),
    onSchedule: vi.fn(() => () => {}),
    onTask: vi.fn(() => () => {}),
    ...overrides,
  };
}

function renderPage(entry = "/local-cli") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/local-cli" element={<LocalCliPage />} />
        <Route path="/local-cli/:sessionId" element={<LocalCliPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  uiRemove(LOCAL_CLI_PANE_STORAGE_KEY);
});

describe("本地 CLI 自动化与会话互联页签", () => {
  it("默认展示会话窗格，可切换到自动化页签", async () => {
    vi.stubGlobal("localCliApi", makeCliApi([]));
    vi.stubGlobal("localCliAutomationApi", makeAutomationApi());
    renderPage();
    expect(screen.getByTestId("local-cli-pane-grid")).toBeTruthy();
    expect(
      screen
        .getByTestId("local-cli-tab-sessions")
        .getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(screen.getByTestId("local-cli-tab-automation"));
    expect(await screen.findByTestId("automation-panel")).toBeTruthy();
    expect(
      screen
        .getByTestId("local-cli-tab-automation")
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("创建命令自动化、立即运行、查看运行记录并归档", async () => {
    const created = schedule();
    const run = {
      id: "run-1",
      at: "2026-12-20T00:30:00.000Z",
      trigger: "manual" as const,
      status: "completed" as const,
      startedAt: "2026-12-20T00:30:00.000Z",
      finishedAt: "2026-12-20T00:30:01.000Z",
      durationMs: 1000,
      exitCode: 0,
      output: "AUTO_CMD_OK",
    };
    const withRun = schedule({ runs: [run], lastRunAt: run.at });
    const archived = schedule({
      archived: true,
      enabled: false,
      nextRunAt: null,
      runs: [run],
    });
    const listSchedules = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([withRun]);
    const createSchedule = vi.fn().mockResolvedValue(created);
    const runScheduleNow = vi.fn().mockResolvedValue(run);
    const setScheduleState = vi.fn().mockResolvedValue(archived);
    const api = makeAutomationApi({
      listSchedules,
      createSchedule,
      runScheduleNow,
      setScheduleState,
    });
    vi.stubGlobal("localCliApi", makeCliApi([]));
    vi.stubGlobal("localCliAutomationApi", api);
    vi.stubGlobal("fsApi", {
      listRoots: vi.fn().mockResolvedValue(ROOTS),
    });
    renderPage();
    fireEvent.click(screen.getByTestId("local-cli-tab-automation"));
    await screen.findByTestId("automation-panel");
    await waitFor(() => expect(listSchedules).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("automation-new"));
    fireEvent.change(screen.getByTestId("automation-name"), {
      target: { value: "cmd-weekly" },
    });
    fireEvent.change(screen.getByTestId("automation-kind"), {
      target: { value: "command" },
    });
    fireEvent.change(screen.getByTestId("automation-cron"), {
      target: { value: "* * * * *" },
    });
    fireEvent.change(screen.getByTestId("automation-command"), {
      target: { value: "echo hi" },
    });
    fireEvent.click(screen.getByTestId("automation-submit"));
    await waitFor(() =>
      expect(createSchedule).toHaveBeenCalledWith({
        name: "cmd-weekly",
        cron: "* * * * *",
        kind: "command",
        once: false,
        enabled: true,
        cwd: "C:\\work\\demo",
        command: "echo hi",
      }),
    );
    const row = await screen.findByTestId("automation-row");
    expect(within(row).getByText("cmd-weekly")).toBeTruthy();
    expect(within(row).getByText("命令")).toBeTruthy();
    expect(within(row).getByText("已启用")).toBeTruthy();

    fireEvent.click(within(row).getByTestId("automation-run"));
    await waitFor(() => expect(runScheduleNow).toHaveBeenCalledWith("sched-1"));
    expect(await screen.findByText(/已运行自动化/)).toBeTruthy();
    const runEl = await screen.findByTestId("schedule-run");
    expect(runEl.getAttribute("data-status")).toBe("completed");
    expect(within(runEl).getByText("手动")).toBeTruthy();
    expect(within(runEl).getByText("AUTO_CMD_OK")).toBeTruthy();

    const rowAfter = await screen.findByTestId("automation-row");
    fireEvent.click(within(rowAfter).getByTestId("automation-archive"));
    await waitFor(() =>
      expect(setScheduleState).toHaveBeenCalledWith("sched-1", {
        archived: true,
      }),
    );
    const archivedToggle = await screen.findByTestId(
      "automation-archived-toggle",
    );
    expect(archivedToggle.textContent).toContain("已归档 (1)");
  });

  it("创建提示词自动化（使用工作区与 pinned 会话引用）", async () => {
    const pinned = sessionView("session-pin-1", "固定会话");
    const created = schedule({
      id: "sched-prompt",
      name: "daily-brief",
      title: "每日简报",
      kind: "prompt",
      cron: "0 9 * * 1-5",
      cwd: "C:\\work\\demo",
      prompt: "总结今天",
      agent: "claude",
      model: "test/claude-model",
      reuseSession: "pinned",
      sessionKey: "session-pin-1",
      fallback: ["codex:test/model@low"],
    });
    const createSchedule = vi.fn().mockResolvedValue(created);
    const api = makeAutomationApi({ createSchedule });
    vi.stubGlobal("localCliApi", makeCliApi([pinned]));
    vi.stubGlobal("localCliAutomationApi", api);
    vi.stubGlobal("fsApi", {
      listRoots: vi.fn().mockResolvedValue(ROOTS),
    });
    renderPage();
    fireEvent.click(screen.getByTestId("local-cli-tab-automation"));
    await screen.findByTestId("automation-panel");
    fireEvent.click(screen.getByTestId("automation-new"));
    await waitFor(() =>
      expect(
        (screen.getByTestId("automation-cwd") as HTMLSelectElement).value,
      ).toBe("C:\\work\\demo"),
    );
    fireEvent.change(screen.getByTestId("automation-name"), {
      target: { value: "daily-brief" },
    });
    fireEvent.change(screen.getByTestId("automation-title"), {
      target: { value: "每日简报" },
    });
    fireEvent.change(screen.getByTestId("automation-cron"), {
      target: { value: "0 9 * * 1-5" },
    });
    fireEvent.change(screen.getByTestId("automation-prompt"), {
      target: { value: "总结今天" },
    });
    await waitFor(() =>
      expect(
        (screen.getByTestId("automation-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    fireEvent.change(screen.getByTestId("automation-model"), {
      target: { value: "test/claude-model" },
    });
    fireEvent.change(screen.getByTestId("automation-fallback"), {
      target: { value: "codex:test/model@low" },
    });
    fireEvent.change(screen.getByTestId("automation-reuse"), {
      target: { value: "pinned" },
    });
    fireEvent.change(screen.getByTestId("automation-session-key"), {
      target: { value: "session-pin-1" },
    });
    fireEvent.click(screen.getByTestId("automation-submit"));
    await waitFor(() =>
      expect(createSchedule).toHaveBeenCalledWith({
        name: "daily-brief",
        title: "每日简报",
        cron: "0 9 * * 1-5",
        kind: "prompt",
        once: false,
        enabled: true,
        cwd: "C:\\work\\demo",
        prompt: "总结今天",
        agent: "claude",
        model: "test/claude-model",
        fallback: ["codex:test/model@low"],
        reuseSession: "pinned",
        sessionKey: "session-pin-1",
      }),
    );
  });

  it("提示词自动化使用 Magpie 目录模型与档位，离线或旧选择不可提交", async () => {
    const createSchedule = vi.fn().mockResolvedValue(
      schedule({
        id: "sched-prompt-2",
        name: "codex-job",
        kind: "prompt",
        model: "test/codex-model",
        effort: "ultra",
      }),
    );
    const api = makeAutomationApi({ createSchedule });
    vi.stubGlobal("localCliApi", makeCliApi([]));
    vi.stubGlobal("localCliAutomationApi", api);
    vi.stubGlobal("fsApi", {
      listRoots: vi.fn().mockResolvedValue(ROOTS),
    });
    renderPage();
    fireEvent.click(screen.getByTestId("local-cli-tab-automation"));
    await screen.findByTestId("automation-panel");
    fireEvent.click(screen.getByTestId("automation-new"));
    await waitFor(() =>
      expect(
        (screen.getByTestId("automation-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    expect(
      screen.getByTestId("magpie-status-card").getAttribute("data-state"),
    ).toBe("ready");
    expect(screen.getByTestId("magpie-version").textContent).toContain(
      "0.1.6651",
    );
    fireEvent.change(screen.getByTestId("automation-name"), {
      target: { value: "codex-job" },
    });
    fireEvent.change(screen.getByTestId("automation-prompt"), {
      target: { value: "巡检" },
    });
    fireEvent.change(screen.getByTestId("automation-agent"), {
      target: { value: "codex" },
    });

    // 未选模型提交给出明确提示且不调用 IPC。
    fireEvent.click(screen.getByTestId("automation-submit"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      MAGPIE_MODEL_MESSAGES.required,
    );
    expect(createSchedule).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("automation-model"), {
      target: { value: "test/codex-model" },
    });
    const effortSelect = screen.getByTestId(
      "automation-effort",
    ) as HTMLSelectElement;
    const effortLabels = [...effortSelect.options].map((o) => o.value);
    expect(effortLabels).toContain("ultra");
    fireEvent.change(effortSelect, { target: { value: "ultra" } });
    fireEvent.click(screen.getByTestId("automation-submit"));
    await waitFor(() =>
      expect(createSchedule).toHaveBeenCalledWith({
        name: "codex-job",
        cron: "0 9 * * 1-5",
        kind: "prompt",
        once: false,
        enabled: true,
        cwd: "C:\\work\\demo",
        prompt: "巡检",
        agent: "codex",
        model: "test/codex-model",
        effort: "ultra",
        reuseSession: "fresh",
      }),
    );
    cleanup();

    // 离线：状态卡片展示错误文案，提示词提交按钮禁用；命令模式不受影响。
    const offlineCreate = vi
      .fn()
      .mockResolvedValue(
        schedule({ id: "sched-cmd-2", name: "cmd-2", kind: "command" }),
      );
    const offlineApi = makeAutomationApi({ createSchedule: offlineCreate });
    vi.stubGlobal(
      "localCliApi",
      makeCliApi([], {
        listModels: vi.fn().mockResolvedValue(MAGPIE_OFFLINE),
        magpieStatus: vi.fn().mockResolvedValue(MAGPIE_OFFLINE.status),
      }),
    );
    vi.stubGlobal("localCliAutomationApi", offlineApi);
    vi.stubGlobal("fsApi", {
      listRoots: vi.fn().mockResolvedValue(ROOTS),
    });
    renderPage();
    fireEvent.click(screen.getByTestId("local-cli-tab-automation"));
    await screen.findByTestId("automation-panel");
    fireEvent.click(screen.getByTestId("automation-new"));
    await waitFor(() =>
      expect(
        screen.getByTestId("magpie-status-card").getAttribute("data-state"),
      ).toBe("unavailable"),
    );
    expect(screen.getByTestId("magpie-status-message").textContent).toBe(
      MAGPIE_MESSAGES.unavailable,
    );
    expect(
      (screen.getByTestId("automation-submit") as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.change(screen.getByTestId("automation-kind"), {
      target: { value: "command" },
    });
    expect(
      (screen.getByTestId("automation-submit") as HTMLButtonElement).disabled,
    ).toBe(false);
    cleanup();

    // 编辑已保存但不在当前目录的模型：保留旧选择并标出，提交时报明确错误。
    const stale = schedule({
      id: "sched-stale",
      name: "stale-job",
      kind: "prompt",
      cwd: "C:\\work\\demo",
      model: "old/model",
    });
    const updateSchedule = vi.fn();
    const staleApi = makeAutomationApi({
      listSchedules: vi.fn().mockResolvedValue([stale]),
      updateSchedule,
    });
    vi.stubGlobal("localCliApi", makeCliApi([]));
    vi.stubGlobal("localCliAutomationApi", staleApi);
    vi.stubGlobal("fsApi", {
      listRoots: vi.fn().mockResolvedValue(ROOTS),
    });
    renderPage();
    fireEvent.click(screen.getByTestId("local-cli-tab-automation"));
    const row = await screen.findByTestId("automation-row");
    fireEvent.click(within(row).getByTestId("automation-edit"));
    await screen.findByTestId("automation-model-stale");
    const staleSelect = screen.getByTestId(
      "automation-model",
    ) as HTMLSelectElement;
    expect(staleSelect.value).toBe("old/model");
    expect(
      [...staleSelect.options].some(
        (option) =>
          option.value === "old/model" &&
          option.textContent?.includes("不在当前目录"),
      ),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("automation-submit"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      MAGPIE_MODEL_MESSAGES.missing,
    );
    expect(updateSchedule).not.toHaveBeenCalled();
  }, 20000);

  it("会话互联：列出会话与引用、派发任务、接收结果回传并打开来源会话", async () => {
    const sessions = [
      sessionView("from-1", "来源会话"),
      sessionView("to-2", "目标会话"),
    ];
    let taskListener: ((next: LocalCliTask) => void) | null = null;
    const dispatchTask = vi.fn().mockResolvedValue(task());
    const api = makeAutomationApi({
      listTasks: vi.fn().mockResolvedValue([]),
      dispatchTask,
      onTask: vi.fn((cb) => {
        taskListener = cb;
        return () => {};
      }),
    });
    vi.stubGlobal(
      "localCliApi",
      makeCliApi(sessions, {
        getSession: vi.fn(
          (): Promise<LocalCliSessionDetail> => new Promise(() => {}),
        ),
      }),
    );
    vi.stubGlobal("localCliAutomationApi", api);
    renderPage();
    fireEvent.click(screen.getByTestId("local-cli-tab-interconnect"));
    await screen.findByTestId("interconnect-panel");

    const sessionRows = await screen.findAllByTestId("interconnect-session");
    expect(sessionRows).toHaveLength(2);
    expect(within(sessionRows[0]).getByText(/来源会话/)).toBeTruthy();
    expect(within(sessionRows[1]).getByText(/目标会话/)).toBeTruthy();

    const fromSelect = screen.getByTestId(
      "interconnect-from",
    ) as HTMLSelectElement;
    const toSelect = screen.getByTestId("interconnect-to") as HTMLSelectElement;
    await waitFor(() => {
      expect(fromSelect.value).toBe("from-1");
      expect(toSelect.value).toBe("to-2");
    });
    fireEvent.change(screen.getByTestId("interconnect-prompt"), {
      target: { value: "做点事" },
    });
    fireEvent.click(screen.getByTestId("interconnect-submit"));
    await waitFor(() =>
      expect(dispatchTask).toHaveBeenCalledWith({
        fromSessionId: "from-1",
        toSessionId: "to-2",
        prompt: "做点事",
        deliverResult: true,
      }),
    );
    const taskRow = await screen.findByTestId("interconnect-task");
    expect(taskRow.getAttribute("data-status")).toBe("queued");
    expect(within(taskRow).getByText("排队中")).toBeTruthy();
    expect(within(taskRow).getByText("等待回传")).toBeTruthy();

    act(() => {
      taskListener?.(
        task({
          status: "completed",
          finishedAt: "2026-12-20T00:01:00.000Z",
          result: "目标结果",
          delivered: true,
          deliveryTurnId: "delivery-1",
        }),
      );
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("interconnect-task").getAttribute("data-status"),
      ).toBe("completed"),
    );
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.getByText(/结果：目标结果/)).toBeTruthy();
    expect(screen.getByText("结果已回传")).toBeTruthy();

    fireEvent.click(screen.getByTestId("interconnect-open-from"));
    await waitFor(() =>
      expect(screen.getByTestId("local-cli-pane-grid")).toBeTruthy(),
    );
    expect(
      screen
        .getByTestId("local-cli-tab-sessions")
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("缺少自动化 API 时页签给出提示而不影响会话窗格", async () => {
    vi.stubGlobal("localCliApi", makeCliApi([]));
    renderPage();
    fireEvent.click(screen.getByTestId("local-cli-tab-automation"));
    expect(await screen.findByText("自动化仅在桌面端可用")).toBeTruthy();
    fireEvent.click(screen.getByTestId("local-cli-tab-interconnect"));
    expect(await screen.findByText("会话互联仅在桌面端可用")).toBeTruthy();
  });
});
