import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalCliAgent } from "@shared/local-cli-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliEvent, CliTurn } from "../cli-adapters";
import { CliSessionManager, type RunTurn } from "../cli-sessions/manager";
import { CliWorkManager } from "../cli-work/manager";
import { fakeMagpie, permissiveMagpie, testModel } from "./magpieTestKit";

const nativeId = "33333333-3333-4333-8333-333333333333";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(5);
  }
  throw new Error("Timed out waiting for condition");
}

const okRun: RunTurn = () =>
  (async function* (): AsyncGenerator<CliEvent> {
    yield { type: "session", sessionId: nativeId };
    yield { type: "content_delta", delta: "OK" };
    yield { type: "done" };
  })();

describe("本地 CLI 工作层（事项 / 助手 / 调度）", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-work-"));
    workspace = join(rootDir, "workspace");
    await mkdir(workspace, { recursive: true });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10 });
  });

  function setup(run: RunTurn = okRun) {
    const sessionRoot = join(rootDir, "cli-sessions");
    const sessions = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: sessionRoot,
      run,
      validateWorkspace: async () => undefined,
      validateWorktreePath: async () => undefined,
    });
    const work = new CliWorkManager({
      rootDir: sessionRoot,
      sessions,
      events: sessions.sink,
      validateWorkspace: async () => undefined,
    });
    return { sessions, work };
  }

  it("事项 T-n 编号、状态流转、负责人、归档原因与持久化", async () => {
    const { work } = setup();
    const first = await work.createItem({
      title: "  写 README  ",
      notes: "验收：包含运行说明",
      owner: "我",
    });
    expect(first.item.id).toBe("T-1");
    expect(first.item.title).toBe("写 README");
    expect(first.item.status).toBe("open");
    expect(first.item.owner).toBe("我");
    expect(first.progress.totalTasks).toBe(0);
    expect(first.progress.percent).toBe(0);

    const updated = await work.updateItem("T-1", {
      title: "写 README v2",
      notes: "",
      owner: null,
    });
    expect(updated.item.title).toBe("写 README v2");
    expect(updated.item.notes).toBe("");
    expect(updated.item.owner).toBeNull();

    await expect(work.archiveItem("T-1", "skip")).rejects.toThrow(
      /必须填写原因/,
    );
    const archived = await work.archiveItem("T-1", "skip", "暂不做");
    expect(archived.item.status).toBe("archived");
    expect(archived.item.archiveReason).toBe("skip");
    expect(archived.item.archiveNote).toBe("暂不做");
    await expect(work.archiveItem("T-1", "done")).rejects.toThrow(/已归档/);

    const reopened = await work.reopenItem("T-1");
    expect(reopened.item.status).toBe("open");
    expect(reopened.item.archiveReason).toBeUndefined();
    await expect(work.reopenItem("T-1")).rejects.toThrow(/尚未归档/);

    const second = await work.createItem({ title: "第二个事项" });
    expect(second.item.id).toBe("T-2");
    expect(second.item.owner).toBeNull();

    await expect(work.createItem({ title: "   " })).rejects.toThrow(/empty/);
    await expect(work.getItem("T-99")).rejects.toThrow(/不存在/);
    await expect(work.getItem("bad")).rejects.toThrow(/Invalid itemId/);
    await expect(
      work.archiveItem("T-2", "unknown-reason" as never),
    ).rejects.toThrow(/Invalid archive reason/);

    const reloaded = new CliWorkManager({
      rootDir: join(rootDir, "cli-sessions"),
      sessions: setup().sessions,
      events: setup().sessions.sink,
      validateWorkspace: async () => undefined,
    });
    const items = await reloaded.listItems();
    expect(items.map((entry) => entry.item.id)).toEqual(["T-2", "T-1"]);
    const next = await reloaded.createItem({ title: "重启后继续编号" });
    expect(next.item.id).toBe("T-3");
  });

  it("助手配置：职责、模型/推理强度、工作区、可派发范围与校验", async () => {
    const { work } = setup();
    const dev = await work.saveAssistant({
      id: "dev",
      name: "产品研发",
      job: "从需求到交付、验收与修复",
      agent: "claude",
      model: "691/deepseek/deepseek-v4.1-flash-1214-free",
      effort: "high",
      workdir: workspace,
    });
    expect(dev.enabled).toBe(true);
    expect(dev.dispatchTo).toEqual([]);

    const lead = await work.saveAssistant({
      id: "lead",
      name: "协调者",
      job: "拆分工作并派给合适的助手",
      agent: "codex",
      model: "test/model",
      dispatchTo: ["dev"],
    });
    expect(lead.dispatchTo).toEqual(["dev"]);

    const updated = await work.saveAssistant({
      id: "dev",
      name: "产品研发 v2",
      job: "负责实现与验证",
      agent: "claude",
      model: "test/model",
      dispatchTo: [],
      enabled: false,
    });
    expect(updated.name).toBe("产品研发 v2");
    expect(updated.enabled).toBe(false);
    expect(updated.model).toBe("test/model");
    expect(updated.workdir).toBeUndefined();

    await expect(
      work.saveAssistant({
        id: "Bad ID",
        name: "x",
        job: "x",
        agent: "claude",
        model: "test/model",
      }),
    ).rejects.toThrow(/助手 id/);
    await expect(
      work.saveAssistant({
        id: "lead",
        name: "协调者",
        job: "x",
        agent: "claude",
        model: "test/model",
        dispatchTo: ["ghost"],
      }),
    ).rejects.toThrow(/可派发对象不存在/);
    await expect(
      work.saveAssistant({
        id: "lead",
        name: "协调者",
        job: "x",
        agent: "claude",
        model: "test/model",
        dispatchTo: ["lead"],
      }),
    ).rejects.toThrow(/不能包含助手自身/);
    await expect(
      work.saveAssistant({
        id: "x1",
        name: "x",
        job: "x",
        agent: "unknown" as never,
        model: "test/model",
      }),
    ).rejects.toThrow(/Unsupported CLI agent/);
    await expect(
      work.saveAssistant({
        id: "x1",
        name: "x",
        job: "x",
        agent: "claude",
        model: "test/model",
        effort: "turbo!" as never,
      }),
    ).rejects.toThrow(/Invalid effort/);
    await expect(
      work.saveAssistant({
        id: "x1",
        name: "x",
        job: "x",
        agent: "claude",
        model: "bad\nmodel",
      }),
    ).rejects.toThrow(/Invalid model/);
    await expect(
      work.saveAssistant({
        id: "x1",
        name: "x",
        job: "x",
        agent: "claude",
      }),
    ).rejects.toThrow(/请从 Magpie 当前目录选择聊天模型/);
    await expect(
      work.saveAssistant({
        id: "x1",
        name: "x",
        job: "x",
        agent: "claude",
        model: "test/model",
        effort: "not-in-catalog",
      }),
    ).rejects.toThrow(/不支持推理强度/);

    const removed = await work.removeAssistant("dev");
    expect(removed.removed).toBe(true);
    const assistants = await work.listAssistants();
    expect(assistants.map((entry) => entry.id)).toEqual(["lead"]);
    expect(assistants[0].dispatchTo).toEqual([]);
    expect((await work.removeAssistant("missing")).removed).toBe(false);
  });

  it("协调者派活：创建会话、绑定任务、状态随事件流转并汇总事项进度", async () => {
    const gate = deferred();
    const calls: Array<{ agent: LocalCliAgent; turn: CliTurn }> = [];
    const run: RunTurn = (agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push({ agent, turn });
        yield { type: "session", sessionId: nativeId };
        await gate.promise;
        if (turn.signal?.aborted) {
          yield { type: "stopped" };
          return;
        }
        yield { type: "content_delta", delta: "完成" };
        yield { type: "usage", input_tokens: 10, output_tokens: 2 };
        yield { type: "done" };
      })();

    const { sessions, work } = setup(run);
    await work.saveAssistant({
      id: "dev",
      name: "产品研发",
      job: "实现与验证",
      agent: "claude",
      model: "test/model",
      effort: "high",
      workdir: workspace,
    });
    await work.saveAssistant({
      id: "lead",
      name: "协调者",
      job: "派活",
      agent: "claude",
      model: "test/model",
      dispatchTo: ["dev"],
    });
    const item = await work.createItem({ title: "实现登录页", owner: "我" });

    const dispatched = await work.dispatch({
      itemId: item.item.id,
      title: "实现登录页",
      brief: "请只回复：OK。不要使用任何工具。",
      assistantId: "dev",
      coordinatorId: "lead",
    });
    expect(dispatched.item.item.status).toBe("in_progress");
    expect(dispatched.task.coordinatorId).toBe("lead");
    expect(dispatched.task.assistantId).toBe("dev");
    expect(dispatched.task.agent).toBe("claude");
    expect(dispatched.task.model).toBe("test/model");
    expect(dispatched.task.effort).toBe("high");
    expect(dispatched.task.cwd).toBe(workspace);
    expect(dispatched.task.sessionId).toBe(dispatched.sessionId);

    await waitFor(async () => {
      const detail = await work.getItem(item.item.id);
      return detail.tasks[0]?.status === "running";
    });
    const runningDetail = await work.getItem(item.item.id);
    const runningTask = runningDetail.tasks[0];
    expect(runningTask.turnId).toBe(dispatched.turnId);
    expect(runningTask.startedAt).toBeTruthy();

    const sessionList = await sessions.list();
    expect(sessionList).toHaveLength(1);
    expect(sessionList[0].session.cwd).toBe(workspace);
    expect(sessionList[0].session.model).toBe("test/model");
    expect(sessionList[0].session.effort).toBe("high");
    expect(calls[0].agent).toBe("claude");
    expect(calls[0].turn.prompt).toBe("请只回复：OK。不要使用任何工具。");
    const sessionDetail = await sessions.detail(dispatched.sessionId);
    expect(
      sessionDetail.events.find((event) => event.type === "message_start")
        ?.turn_id,
    ).toBe(dispatched.turnId);

    gate.resolve();
    await sessions.idle(dispatched.sessionId);
    await work.settle();
    const completed = await work.getItem(item.item.id);
    expect(completed.tasks[0].status).toBe("completed");
    expect(completed.tasks[0].finishedAt).toBeTruthy();
    expect(completed.item.status).toBe("in_progress");
    expect(completed.progress).toMatchObject({
      totalTasks: 1,
      activeTasks: 0,
      completedTasks: 1,
      failedTasks: 0,
      stoppedTasks: 0,
      percent: 100,
    });

    // 不带 itemId：自动新建事项（T-2），负责人默认「我」。
    const second = await work.dispatch({
      title: "新增导出功能",
      notes: "验收：可导出 CSV",
      brief: "只回复 OK",
      assistantId: "dev",
    });
    expect(second.item.item.id).toBe("T-2");
    expect(second.item.item.title).toBe("新增导出功能");
    expect(second.item.item.owner).toBe("我");
    expect(second.item.item.status).toBe("in_progress");
    gate.resolve();
    await sessions.idle(second.sessionId);
    await work.settle();
    const allTasks = await work.listTasks();
    expect(allTasks).toHaveLength(2);
    expect(await work.listTasks("T-2")).toHaveLength(1);
    await expect(work.listTasks("bad")).rejects.toThrow(/Invalid itemId/);
  });

  it("拒绝停用助手、超出可派发范围、自派与归档事项", async () => {
    const { sessions, work } = setup();
    await work.saveAssistant({
      id: "dev",
      name: "产品研发",
      job: "实现",
      agent: "claude",
      model: "test/model",
      workdir: workspace,
    });
    await work.saveAssistant({
      id: "lead",
      name: "协调者",
      job: "派活",
      agent: "claude",
      model: "test/model",
      dispatchTo: [],
    });
    const item = await work.createItem({ title: "已归档事项" });
    await work.archiveItem(item.item.id, "done");

    await expect(
      work.dispatch({
        title: "x",
        brief: "x",
        assistantId: "dev",
        coordinatorId: "lead",
      }),
    ).rejects.toThrow(/可派发范围/);
    await expect(
      work.dispatch({
        title: "x",
        brief: "x",
        assistantId: "dev",
        coordinatorId: "dev",
      }),
    ).rejects.toThrow(/不能给自己派活/);
    await expect(
      work.dispatch({
        itemId: item.item.id,
        title: "x",
        brief: "x",
        assistantId: "dev",
      }),
    ).rejects.toThrow(/已归档/);
    await expect(
      work.dispatch({ title: "x", brief: "x", assistantId: "ghost" }),
    ).rejects.toThrow(/助手不存在/);
    await work.saveAssistant({
      id: "noworkdir",
      name: "无工作区助手",
      job: "测试默认工作区校验",
      agent: "claude",
      model: "test/model",
    });
    await expect(
      work.dispatch({ title: "x", brief: "x", assistantId: "noworkdir" }),
    ).rejects.toThrow(/默认工作区/);

    await work.saveAssistant({
      id: "dev",
      name: "产品研发",
      job: "实现",
      agent: "claude",
      model: "test/model",
      workdir: workspace,
      enabled: false,
    });
    await expect(
      work.dispatch({
        title: "x",
        brief: "x",
        assistantId: "dev",
        workdir: workspace,
      }),
    ).rejects.toThrow(/已停用/);
    const listed = await sessions.list();
    expect(listed).toHaveLength(0);
    expect(await work.listTasks()).toHaveLength(0);
  });

  it("失败与停止：任务终态失败/停止并汇总到事项进度", async () => {
    const gate = deferred();
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        yield { type: "session", sessionId: nativeId };
        if (turn.prompt.includes("STOP")) {
          await new Promise<void>((resolve) => {
            if (turn.signal?.aborted) resolve();
            else
              turn.signal?.addEventListener("abort", () => resolve(), {
                once: true,
              });
          });
          yield { type: "stopped" };
          return;
        }
        await gate.promise;
        yield { type: "error", code: "turn" };
        yield { type: "done" };
      })();

    const { sessions, work } = setup(run);
    await work.saveAssistant({
      id: "dev",
      name: "产品研发",
      job: "实现",
      agent: "claude",
      model: "test/model",
      workdir: workspace,
    });
    const item = await work.createItem({ title: "失败与停止" });

    const failed = await work.dispatch({
      itemId: item.item.id,
      title: "失败任务",
      brief: "FAIL",
      assistantId: "dev",
    });
    gate.resolve();
    await sessions.idle(failed.sessionId);
    await work.settle();
    let detail = await work.getItem(item.item.id);
    expect(
      detail.tasks.find((task) => task.id === failed.task.id)?.status,
    ).toBe("failed");
    expect(
      detail.tasks.find((task) => task.id === failed.task.id)?.error,
    ).toBeTruthy();

    const stopped = await work.dispatch({
      itemId: item.item.id,
      title: "停止任务",
      brief: "STOP",
      assistantId: "dev",
    });
    await waitFor(async () => {
      const current = await work.getItem(item.item.id);
      return current.tasks.some(
        (task) => task.id === stopped.task.id && task.status === "running",
      );
    });
    expect(sessions.stop(stopped.sessionId)).toBe(true);
    await sessions.idle(stopped.sessionId);
    await work.settle();
    detail = await work.getItem(item.item.id);
    expect(
      detail.tasks.find((task) => task.id === stopped.task.id)?.status,
    ).toBe("stopped");
    expect(detail.progress.totalTasks).toBe(2);
    expect(detail.progress.failedTasks).toBe(1);
    expect(detail.progress.stoppedTasks).toBe(1);
    expect(detail.progress.percent).toBe(0);
  });
});

describe("本地 CLI 工作层 · Magpie 模型目录校验", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-work-magpie-"));
    workspace = join(rootDir, "workspace");
    await mkdir(workspace, { recursive: true });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10 });
  });

  it("助手保存与派活按 Magpie 当前目录校验，模型移除后派活明确失败且不建会话", async () => {
    const sessionRoot = join(rootDir, "cli-sessions");
    const magpie = fakeMagpie({
      models: [
        testModel("test/model", { reasoningLevels: ["low", "high", "ultra"] }),
      ],
    });
    const calls: CliTurn[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield { type: "session", sessionId: nativeId };
        yield { type: "content_delta", delta: "完成" };
        yield { type: "done" };
      })();
    const sessions = new CliSessionManager({
      magpie,
      rootDir: sessionRoot,
      run,
      validateWorkspace: async () => undefined,
      validateWorktreePath: async () => undefined,
    });
    const work = new CliWorkManager({
      rootDir: sessionRoot,
      sessions,
      events: sessions.sink,
      validateWorkspace: async () => undefined,
    });

    await expect(
      work.saveAssistant({
        id: "dev",
        name: "研发",
        job: "实现",
        agent: "claude",
      }),
    ).rejects.toThrow(/请从 Magpie 当前目录选择聊天模型/);
    await expect(
      work.saveAssistant({
        id: "dev",
        name: "研发",
        job: "实现",
        agent: "codex",
        model: "gone/model",
      }),
    ).rejects.toThrow(/请从 Magpie 当前目录重新选择聊天模型/);
    await expect(
      work.saveAssistant({
        id: "dev",
        name: "研发",
        job: "实现",
        agent: "codex",
        model: "test/model",
        effort: "max",
      }),
    ).rejects.toThrow(/不支持推理强度/);

    const saved = await work.saveAssistant({
      id: "dev",
      name: "研发",
      job: "实现",
      agent: "codex",
      model: "test/model",
      effort: "ultra",
      workdir: workspace,
    });
    expect(saved.model).toBe("test/model");
    expect(saved.effort).toBe("ultra");

    // 模型从目录移除：派活在创建会话/任务之前失败。
    magpie.setModels([]);
    await expect(
      work.dispatch({ title: "任务", brief: "做点事", assistantId: "dev" }),
    ).rejects.toThrow(/请从 Magpie 当前目录重新选择聊天模型/);
    expect(calls).toHaveLength(0);
    expect(await work.listTasks()).toEqual([]);
    expect(await sessions.list()).toEqual([]);

    // 目录恢复后派活成功，模型/档位透传到会话内核。
    magpie.setModels([
      testModel("test/model", { reasoningLevels: ["low", "high", "ultra"] }),
    ]);
    const dispatched = await work.dispatch({
      title: "任务",
      brief: "做点事",
      assistantId: "dev",
    });
    await sessions.idle(dispatched.sessionId);
    await work.settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      model: "test/model",
      effort: "ultra",
      provider: { kind: "magpie", origin: magpie.origin },
    });
    const detail = await work.getItem(dispatched.item.item.id);
    expect(detail.tasks[0]?.status).toBe("completed");
  }, 30000);

  it("默认工作区校验拒绝用户主目录", async () => {
    const sessionRoot = join(rootDir, "cli-sessions");
    const sessions = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: sessionRoot,
      run: okRun,
      validateWorkspace: async () => undefined,
      validateWorktreePath: async () => undefined,
    });
    const work = new CliWorkManager({
      rootDir: sessionRoot,
      sessions,
      events: sessions.sink,
    });

    await expect(
      work.saveAssistant({
        id: "home",
        name: "主目录助手",
        job: "校验默认工作区",
        agent: "claude",
        model: "test/model",
        workdir: homedir(),
      }),
    ).rejects.toThrow(/用户主目录/);

    await work.saveAssistant({
      id: "dev",
      name: "研发",
      job: "实现",
      agent: "claude",
      model: "test/model",
    });
    await expect(
      work.dispatch({
        title: "任务",
        brief: "做点事",
        assistantId: "dev",
        workdir: homedir(),
      }),
    ).rejects.toThrow(/用户主目录/);
    expect(await work.listTasks()).toEqual([]);
    expect(await sessions.list()).toEqual([]);
  });
});
