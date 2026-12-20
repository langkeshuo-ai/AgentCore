import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliEvent, CliTurn } from "../cli-adapters";
import { LocalCliAutomationService } from "../cli-sessions/automation";
import { CliSessionManager, type RunTurn } from "../cli-sessions/manager";
import { fakeMagpie, permissiveMagpie, testModel } from "./magpieTestKit";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 10_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error("Timed out waiting for condition");
}

interface RunCall {
  agent: string;
  turn: CliTurn;
}

function echoRun(
  calls: RunCall[],
  behavior?: (agent: string, turn: CliTurn) => "error" | "ok",
): RunTurn {
  return (agent, turn) =>
    (async function* (): AsyncGenerator<CliEvent> {
      calls.push({ agent, turn });
      yield { type: "session", sessionId: randomUUID() };
      const mode = behavior?.(agent, turn) ?? "ok";
      if (mode === "error") {
        yield { type: "error", code: "turn" };
        return;
      }
      yield { type: "content_delta", delta: `回复：${turn.prompt}` };
      yield { type: "usage", input_tokens: 3, output_tokens: 5 };
      yield { type: "done" };
    })();
}

describe("本地 CLI 自动化：定义校验、触发与执行记录", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-schedules-"));
    workspace = join(rootDir, "workspace");
    await mkdir(workspace, { recursive: true });
  });

  afterEach(async () => {
    await rm(rootDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  type RunCommand = (
    command: string,
    cwd: string,
    signal: AbortSignal,
  ) => Promise<{
    exitCode: number | null;
    output: string;
    timedOut?: boolean;
    stopped?: boolean;
    error?: string;
  }>;

  function setup(
    options: {
      calls?: RunCall[];
      behavior?: (agent: string, turn: CliTurn) => "error" | "ok";
      now?: () => Date;
      runCommand?: RunCommand;
      commandTimeoutMs?: number;
    } = {},
  ) {
    const calls = options.calls ?? [];
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run: echoRun(calls, options.behavior),
    });
    const service = new LocalCliAutomationService({
      manager,
      rootDir: join(rootDir, "automation"),
      now: options.now ?? (() => new Date()),
      autoStart: false,
      ...(options.runCommand ? { runCommand: options.runCommand } : {}),
      ...(options.commandTimeoutMs !== undefined
        ? { commandTimeoutMs: options.commandTimeoutMs }
        : {}),
    });
    return { manager, service, calls };
  }

  it("创建提示词自动化并校验名称、cron、工作区、fallback 与 pinned 会话", async () => {
    const { manager, service } = setup();
    const created = await service.createSchedule({
      name: "daily",
      title: "每日巡检",
      cron: "0 9 * * 1-5",
      cwd: workspace,
      prompt: "检查仓库状态",
      agent: "claude",
      model: "test/model",
      effort: "high",
      fallback: ["codex:test/fallback@low"],
    });
    expect(created).toMatchObject({
      name: "daily",
      title: "每日巡检",
      kind: "prompt",
      cron: "0 9 * * 1-5",
      cwd: workspace,
      prompt: "检查仓库状态",
      agent: "claude",
      model: "test/model",
      effort: "high",
      fallback: ["codex:test/fallback@low"],
      once: false,
      reuseSession: "fresh",
      enabled: true,
      archived: false,
      runs: [],
    });
    expect(new Date(created.nextRunAt ?? "").getTime()).toBeGreaterThan(
      Date.now(),
    );

    await expect(
      service.createSchedule({
        name: "DAILY",
        cron: "0 9 * * *",
        cwd: workspace,
        model: "test/model",
        prompt: "重复名称",
      }),
    ).rejects.toThrow(/同名自动化已存在/);
    await expect(
      service.createSchedule({
        name: "bad-cron",
        cron: "61 * * * *",
        cwd: workspace,
        model: "test/model",
        prompt: "x",
      }),
    ).rejects.toThrow(/cron/);
    await expect(
      service.createSchedule({
        name: "no-cwd",
        cron: "0 9 * * *",
        prompt: "x",
        model: "test/model",
      }),
    ).rejects.toThrow(/工作区/);
    await expect(
      service.createSchedule({
        name: "no-prompt",
        cron: "0 9 * * *",
        cwd: workspace,
        model: "test/model",
        prompt: "   ",
      }),
    ).rejects.toThrow(/提示词不能为空/);
    await expect(
      service.createSchedule({
        name: "bad-fallback",
        cron: "0 9 * * *",
        cwd: workspace,
        model: "test/model",
        prompt: "x",
        fallback: ["gpt-4"],
      }),
    ).rejects.toThrow(/fallback 格式无效/);
    await expect(
      service.createSchedule({
        name: "bad-pin",
        cron: "0 9 * * *",
        cwd: workspace,
        model: "test/model",
        prompt: "x",
        reuseSession: "pinned",
        sessionKey: randomUUID(),
      }),
    ).rejects.toThrow(/绑定的本地会话不存在/);

    const codexPinned = await manager.create({
      agent: "codex",
      model: "test/model",
      cwd: workspace,
    });
    await expect(
      service.createSchedule({
        name: "mismatch-pin",
        cron: "0 9 * * *",
        cwd: workspace,
        model: "test/model",
        prompt: "x",
        agent: "claude",
        reuseSession: "pinned",
        sessionKey: codexPinned.session.id,
      }),
    ).rejects.toThrow(/CLI 类型与自动化不一致/);

    const pinned = await service.createSchedule({
      name: "pinned-ok",
      cron: "0 9 * * *",
      cwd: workspace,
      model: "test/model",
      prompt: "x",
      agent: "codex",
      reuseSession: "pinned",
      sessionKey: codexPinned.session.id,
    });
    expect(pinned.sessionKey).toBe(codexPinned.session.id);

    const command = await service.createSchedule({
      name: "cmd",
      cron: "* * * * *",
      command: "echo hi",
    });
    expect(command.kind).toBe("command");
    expect(command.cwd).toBeUndefined();
    expect(command.agent).toBeUndefined();
  });

  it("立即运行提示词任务（fresh）：结果回到新建会话并落运行记录", async () => {
    const calls: RunCall[] = [];
    const { manager, service } = setup({ calls });
    const schedule = await service.createSchedule({
      name: "fresh-run",
      cron: "0 9 * * *",
      cwd: workspace,
      prompt: "你好自动化",
      agent: "claude",
      model: "test/model",
    });
    const originalNext = schedule.nextRunAt;
    const run = await service.runScheduleNow(schedule.id, "手动验证");
    expect(run).toMatchObject({
      trigger: "manual",
      note: "手动验证",
      status: "completed",
      result: "回复：你好自动化",
      agent: "claude",
      model: "test/model",
    });
    expect(run.sessionId).toBeTruthy();
    expect(run.turnId).toBeTruthy();
    expect(run.exitCode).toBeUndefined();
    expect(typeof run.durationMs).toBe("number");

    const detail = await manager.detail(run.sessionId ?? "");
    expect(detail.session.title).toBe("你好自动化");
    expect(detail.events[0]).toMatchObject({
      type: "message_start",
      payload: { content: "你好自动化" },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].turn).toMatchObject({
      cwd: workspace,
      prompt: "你好自动化",
      model: "test/model",
    });

    const listed = await service.listSchedules();
    expect(listed[0].runs).toHaveLength(1);
    expect(listed[0].runs[0].id).toBe(run.id);
    // 手动运行不改变下一次定时触发时间。
    expect(listed[0].nextRunAt).toBe(originalNext);
  });

  it("shared 复用同一会话，pinned 固定发送到指定会话", async () => {
    const calls: RunCall[] = [];
    const { manager, service } = setup({ calls });
    const shared = await service.createSchedule({
      name: "shared-run",
      cron: "0 9 * * *",
      cwd: workspace,
      model: "test/model",
      prompt: "共享一",
      reuseSession: "shared",
    });
    const first = await service.runScheduleNow(shared.id);
    const second = await service.runScheduleNow(shared.id);
    expect(first.sessionId).toBeTruthy();
    expect(second.sessionId).toBe(first.sessionId);
    const sharedDetail = await manager.detail(first.sessionId ?? "");
    expect(sharedDetail.session.turnCount).toBe(2);
    expect(
      sharedDetail.events.filter((e) => e.type === "message_start"),
    ).toHaveLength(2);
    const sharedAfter = await service.listSchedules();
    expect(
      sharedAfter.find((item) => item.id === shared.id)?.sharedSessionId,
    ).toBe(first.sessionId);

    const pinnedSession = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
    });
    const pinned = await service.createSchedule({
      name: "pinned-run",
      cron: "0 9 * * *",
      cwd: workspace,
      model: "test/model",
      prompt: "固定会话问题",
      reuseSession: "pinned",
      sessionKey: pinnedSession.session.id,
    });
    const pinnedRun = await service.runScheduleNow(pinned.id);
    expect(pinnedRun.status).toBe("completed");
    expect(pinnedRun.sessionId).toBe(pinnedSession.session.id);
    const pinnedDetail = await manager.detail(pinnedSession.session.id);
    expect(pinnedDetail.session.turnCount).toBe(1);
    expect(pinnedDetail.events[0]).toMatchObject({
      type: "message_start",
      payload: { content: "固定会话问题" },
    });
  });

  it("定时触发：到期自动执行一次，once 触发后停用，停用任务不触发", async () => {
    let current = new Date(2026, 11, 20, 8, 0, 0);
    const { service } = setup({ now: () => current });
    const once = await service.createSchedule({
      name: "once-job",
      cron: "* * * * *",
      cwd: workspace,
      model: "test/model",
      prompt: "只跑一次",
      once: true,
    });
    const disabled = await service.createSchedule({
      name: "disabled-job",
      cron: "* * * * *",
      cwd: workspace,
      model: "test/model",
      prompt: "不应触发",
      enabled: false,
    });
    expect(disabled.nextRunAt).toBeNull();

    // 尚未到期不触发。
    await service.tick();
    await sleep(20);
    let schedules = await service.listSchedules();
    expect(schedules.find((s) => s.id === once.id)?.runs).toHaveLength(0);

    current = new Date(2026, 11, 20, 8, 1, 5);
    await service.tick();
    await waitFor(async () => {
      const list = await service.listSchedules();
      const item = list.find((s) => s.id === once.id);
      return (
        (item?.runs.length ?? 0) === 1 && item?.runs[0].status === "completed"
      );
    });
    schedules = await service.listSchedules();
    const onceAfter = schedules.find((s) => s.id === once.id);
    expect(onceAfter).toMatchObject({ enabled: false, nextRunAt: null });
    expect(onceAfter?.runs[0]).toMatchObject({
      trigger: "schedule",
      note: "定时触发",
      status: "completed",
      result: "回复：只跑一次",
    });
    const disabledAfter = schedules.find((s) => s.id === disabled.id);
    expect(disabledAfter?.runs).toHaveLength(0);

    // 再过一分钟也不再触发 once；disabled 仍不触发。
    current = new Date(2026, 11, 20, 8, 2, 5);
    await service.tick();
    await sleep(30);
    schedules = await service.listSchedules();
    expect(schedules.find((s) => s.id === once.id)?.runs).toHaveLength(1);
    expect(schedules.find((s) => s.id === disabled.id)?.runs).toHaveLength(0);
  });

  it("主任务失败时按 fallback 顺序切换 agent / model / effort 并记录实际尝试", async () => {
    const calls: RunCall[] = [];
    const { service } = setup({
      calls,
      behavior: (agent) => (agent === "claude" ? "error" : "ok"),
    });
    const schedule = await service.createSchedule({
      name: "fallback-job",
      cron: "0 9 * * *",
      cwd: workspace,
      model: "test/model",
      prompt: "回退测试",
      agent: "claude",
      fallback: ["codex:test/fallback@high"],
    });
    const run = await service.runScheduleNow(schedule.id);
    expect(calls.map((call) => call.agent)).toEqual(["claude", "codex"]);
    expect(calls[1].turn).toMatchObject({
      cwd: workspace,
      prompt: "回退测试",
      model: "test/fallback",
      effort: "high",
    });
    expect(run).toMatchObject({
      status: "completed",
      agent: "codex",
      model: "test/fallback",
      effort: "high",
      result: "回复：回退测试",
    });
    const detail = await service.listSchedules();
    expect(detail[0].runs).toHaveLength(1);
  });

  it("命令自动化：执行 shell 命令并记录退出码与输出；失败/超时可追踪", async () => {
    const { service } = setup({
      runCommand: async (command) => {
        if (command.includes("fail"))
          return { exitCode: 2, output: "bad thing" };
        if (command.includes("hang")) {
          return await new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({ exitCode: null, output: "partial", stopped: true }),
              50,
            );
          });
        }
        return { exitCode: 0, output: `ran ${command}` };
      },
      commandTimeoutMs: 20,
    });
    const ok = await service.createSchedule({
      name: "cmd-ok",
      cron: "0 9 * * *",
      command: "echo ok",
    });
    const okRun = await service.runScheduleNow(ok.id);
    expect(okRun).toMatchObject({
      status: "completed",
      exitCode: 0,
      output: "ran echo ok",
    });
    expect(okRun.sessionId).toBeUndefined();

    const fail = await service.createSchedule({
      name: "cmd-fail",
      cron: "0 9 * * *",
      command: "run-fail",
    });
    const failRun = await service.runScheduleNow(fail.id);
    expect(failRun).toMatchObject({
      status: "failed",
      exitCode: 2,
      output: "bad thing",
    });
    expect(failRun.error).toContain("退出码 2");

    const hang = await service.createSchedule({
      name: "cmd-hang",
      cron: "0 9 * * *",
      command: "run-hang",
    });
    const hangRun = await service.runScheduleNow(hang.id);
    expect(hangRun.status).toBe("failed");
    expect(hangRun.error).toContain("超时");
  });

  it("默认命令执行器可真实执行 shell 命令", async () => {
    const { service } = setup();
    const schedule = await service.createSchedule({
      name: "real-echo",
      cron: "0 9 * * *",
      command: "echo AUTO_CMD_OK",
      cwd: workspace,
    });
    const run = await service.runScheduleNow(schedule.id);
    expect(run.status).toBe("completed");
    expect(run.exitCode).toBe(0);
    expect(run.output).toContain("AUTO_CMD_OK");
  });

  it("启停、归档、编辑、删除与持久化重载", async () => {
    let current = new Date(2026, 11, 20, 8, 0, 0);
    const { service } = setup({ now: () => current });
    const created = await service.createSchedule({
      name: "state-job",
      cron: "0 9 * * *",
      cwd: workspace,
      model: "test/model",
      prompt: "原始提示",
    });

    const updated = await service.updateSchedule(created.id, {
      title: "新标题",
      prompt: "更新后的提示",
      cron: "30 10 * * *",
      fallback: ["codex:test/fallback"],
      model: "test/model-2",
    });
    expect(updated).toMatchObject({
      title: "新标题",
      prompt: "更新后的提示",
      cron: "30 10 * * *",
      fallback: ["codex:test/fallback"],
      model: "test/model-2",
    });
    expect(updated.nextRunAt).not.toBe(created.nextRunAt);

    const archived = await service.setScheduleState(created.id, {
      archived: true,
    });
    expect(archived).toMatchObject({
      archived: true,
      enabled: false,
      nextRunAt: null,
    });
    await expect(
      service.setScheduleState(created.id, { enabled: true }),
    ).rejects.toThrow(/先取消归档/);
    await expect(service.runScheduleNow(created.id)).rejects.toThrow(/已归档/);

    const unarchived = await service.setScheduleState(created.id, {
      archived: false,
    });
    expect(unarchived).toMatchObject({ archived: false, enabled: false });
    const enabled = await service.setScheduleState(created.id, {
      enabled: true,
    });
    expect(enabled.enabled).toBe(true);
    expect(enabled.nextRunAt).toBeTruthy();

    // 持久化后重载：定义与状态保留。
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run: echoRun([]),
    });
    const reloaded = new LocalCliAutomationService({
      manager,
      rootDir: join(rootDir, "automation"),
      now: () => current,
      autoStart: false,
    });
    const list = await reloaded.listSchedules();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: created.id,
      title: "新标题",
      prompt: "更新后的提示",
      cron: "30 10 * * *",
      enabled: true,
    });

    // 过期 nextRunAt 在重载时按当前时间重算，不补跑。
    current = new Date(2026, 11, 25, 12, 0, 0);
    const manager2 = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run: echoRun([]),
    });
    const restarted = new LocalCliAutomationService({
      manager: manager2,
      rootDir: join(rootDir, "automation"),
      now: () => current,
      autoStart: false,
    });
    const afterRestart = await restarted.listSchedules();
    expect(afterRestart[0].runs).toHaveLength(0);
    expect(new Date(afterRestart[0].nextRunAt ?? "").getTime()).toBeGreaterThan(
      current.getTime(),
    );

    await expect(restarted.deleteSchedule(created.id)).resolves.toEqual({
      id: created.id,
    });
    expect(await restarted.listSchedules()).toEqual([]);
    await expect(restarted.deleteSchedule(created.id)).rejects.toThrow(
      /未找到指定自动化/,
    );
  });
});

describe("本地 CLI 自动化 · Magpie 模型目录校验", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-schedules-magpie-"));
    workspace = join(rootDir, "workspace");
    await mkdir(workspace, { recursive: true });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10 });
  });

  it("主模型与 fallback 的模型部分按 Magpie 当前目录校验，触发时主任务失败按 fallback 继续", async () => {
    const magpie = fakeMagpie({
      models: [
        testModel("test/model"),
        testModel("test/fallback", { reasoningLevels: ["low", "high"] }),
      ],
    });
    const calls: RunCall[] = [];
    const manager = new CliSessionManager({
      magpie,
      rootDir: join(rootDir, "cli-sessions"),
      run: echoRun(calls),
    });
    const service = new LocalCliAutomationService({
      manager,
      rootDir: join(rootDir, "automation"),
      autoStart: false,
    });
    const base = {
      name: "magpie-job",
      cron: "0 9 * * *",
      cwd: workspace,
      prompt: "巡检",
      agent: "claude" as const,
    };
    await expect(
      service.createSchedule({ ...base, name: "no-model" }),
    ).rejects.toThrow(/请从 Magpie 当前目录选择聊天模型/);
    await expect(
      service.createSchedule({
        ...base,
        name: "gone-model",
        model: "gone/model",
      }),
    ).rejects.toThrow(/请从 Magpie 当前目录重新选择聊天模型/);
    await expect(
      service.createSchedule({
        ...base,
        name: "no-fallback-model",
        model: "test/model",
        fallback: ["codex"],
      }),
    ).rejects.toThrow(/fallback 必须指定 Magpie 模型/);
    await expect(
      service.createSchedule({
        ...base,
        name: "bad-fallback-model",
        model: "test/model",
        fallback: ["codex:gone/model"],
      }),
    ).rejects.toThrow(/请从 Magpie 当前目录重新选择聊天模型/);
    await expect(
      service.createSchedule({
        ...base,
        name: "bad-effort",
        model: "test/model",
        fallback: ["codex:test/fallback@max"],
      }),
    ).rejects.toThrow(/不支持推理强度/);

    const schedule = await service.createSchedule({
      ...base,
      model: "test/model",
      fallback: ["codex:test/fallback@high"],
    });
    // fallback 模型保留但主模型被移除：触发时主任务 create 失败，按 fallback 完成。
    magpie.setModels([
      testModel("test/fallback", { reasoningLevels: ["low", "high"] }),
    ]);
    const fallbackRun = await service.runScheduleNow(schedule.id);
    expect(fallbackRun).toMatchObject({
      status: "completed",
      agent: "codex",
      model: "test/fallback",
      effort: "high",
    });
    // 全部模型移除：触发失败并记录明确错误，不 spawn。
    const callsBefore = calls.length;
    magpie.setModels([]);
    const failedRun = await service.runScheduleNow(schedule.id);
    expect(failedRun.status).toBe("failed");
    expect(failedRun.error).toContain("请从 Magpie 当前目录重新选择聊天模型");
    expect(calls).toHaveLength(callsBefore);
    // 目录恢复后重试成功。
    magpie.setModels([testModel("test/model"), testModel("test/fallback")]);
    const retried = await service.runScheduleNow(schedule.id);
    expect(retried.status).toBe("completed");
    expect(retried.agent).toBe("claude");
    expect(retried.model).toBe("test/model");
  }, 30000);
});
