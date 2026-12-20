import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliEvent, CliTurn } from "../cli-adapters";
import { LocalCliAutomationService } from "../cli-sessions/automation";
import { CliSessionManager, type RunTurn } from "../cli-sessions/manager";
import { permissiveMagpie } from "./magpieTestKit";

interface RunCall {
  agent: string;
  turn: CliTurn;
}

function makeRun(calls: RunCall[]): RunTurn {
  return (agent, turn) =>
    (async function* (): AsyncGenerator<CliEvent> {
      calls.push({ agent, turn });
      yield { type: "session", sessionId: randomUUID() };
      if (turn.prompt.includes("FAIL_TASK")) {
        yield { type: "error", code: "turn" };
        return;
      }
      yield { type: "content_delta", delta: `完成：${turn.prompt}` };
      yield { type: "usage", input_tokens: 2, output_tokens: 4 };
      yield { type: "done" };
    })();
}

describe("本地 CLI 会话互联：任务派发与结果回传", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-interconnect-"));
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

  async function setup() {
    const calls: RunCall[] = [];
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run: makeRun(calls),
    });
    const service = new LocalCliAutomationService({
      manager,
      rootDir: join(rootDir, "automation"),
      autoStart: false,
    });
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
    return {
      manager,
      service,
      calls,
      fromId: from.session.id,
      toId: to.session.id,
    };
  }

  it("派发任务到目标会话，完成后默认把结果回传到来源会话", async () => {
    const { manager, service, calls, fromId, toId } = await setup();
    const task = await service.dispatchTask({
      fromSessionId: fromId,
      toSessionId: toId,
      prompt: "统计失败用例",
    });
    expect(task).toMatchObject({
      fromSessionId: fromId,
      toSessionId: toId,
      prompt: "统计失败用例",
      deliverResult: true,
      delivered: false,
    });
    expect(task.id).toBeTruthy();
    expect(task.turnId).toBeTruthy();

    const settled = await service.waitForTask(task.id);
    expect(settled).toMatchObject({
      status: "completed",
      result: "完成：统计失败用例",
      delivered: true,
    });
    expect(settled.turnId).toBe(task.turnId);
    expect(settled.deliveryTurnId).toBeTruthy();
    expect(settled.finishedAt).toBeTruthy();

    // 目标会话收到任务并产生一轮。
    const targetDetail = await manager.detail(toId);
    expect(targetDetail.events[0]).toMatchObject({
      type: "message_start",
      payload: { content: "统计失败用例" },
      turn_id: task.turnId,
    });

    // 来源会话收到回传消息（新的一轮，带队头与结果）。
    const sourceDetail = await manager.detail(fromId);
    const deliveryStart = sourceDetail.events.find(
      (event) => event.type === "message_start",
    );
    expect(deliveryStart?.turn_id).toBe(settled.deliveryTurnId);
    expect(
      deliveryStart?.type === "message_start" && deliveryStart.payload.content,
    ).toContain("【会话任务结果回传】");
    expect(
      deliveryStart?.type === "message_start" && deliveryStart.payload.content,
    ).toContain("完成：统计失败用例");
    expect(
      deliveryStart?.type === "message_start" && deliveryStart.payload.content,
    ).toContain(toId);
    const deliveryReply = sourceDetail.events
      .filter(
        (event) =>
          event.type === "content_delta" &&
          event.turn_id === settled.deliveryTurnId,
      )
      .map((event) =>
        event.type === "content_delta" ? event.payload.delta : "",
      )
      .join("");
    expect(deliveryReply).toContain("完成：统计失败用例");

    // 调用顺序：目标会话任务轮，然后来源会话回传轮。
    expect(calls.map((call) => call.agent)).toEqual(["codex", "claude"]);
    expect(calls[1].turn.prompt).toContain("【会话任务结果回传】");
  });

  it("deliverResult=false 时只落任务结果，不回传来源会话", async () => {
    const { manager, service, fromId, toId } = await setup();
    const task = await service.dispatchTask({
      fromSessionId: fromId,
      toSessionId: toId,
      prompt: "安静执行",
      deliverResult: false,
    });
    const settled = await service.waitForTask(task.id);
    expect(settled.status).toBe("completed");
    expect(settled.delivered).toBe(false);
    expect(settled.deliveryTurnId).toBeUndefined();
    const sourceDetail = await manager.detail(fromId);
    expect(sourceDetail.events).toEqual([]);
  });

  it("目标会话失败时记录错误并回传失败状态", async () => {
    const { manager, service, fromId, toId } = await setup();
    const task = await service.dispatchTask({
      fromSessionId: fromId,
      toSessionId: toId,
      prompt: "FAIL_TASK",
    });
    const settled = await service.waitForTask(task.id);
    expect(settled.status).toBe("failed");
    expect(settled.error).toBeTruthy();
    expect(settled.delivered).toBe(true);
    const sourceDetail = await manager.detail(fromId);
    const deliveryStart = sourceDetail.events.find(
      (event) => event.type === "message_start",
    );
    expect(
      deliveryStart?.type === "message_start" && deliveryStart.payload.content,
    ).toContain("状态：失败");
  });

  it("拒绝自派发、非法参数与不存在的会话", async () => {
    const { service, fromId, toId } = await setup();
    await expect(
      service.dispatchTask({
        fromSessionId: fromId,
        toSessionId: fromId,
        prompt: "自己",
      }),
    ).rejects.toThrow(/不能把任务派发给来源会话自己/);
    await expect(
      service.dispatchTask({
        fromSessionId: "not-a-uuid",
        toSessionId: toId,
        prompt: "x",
      }),
    ).rejects.toThrow(/Invalid fromSessionId/);
    await expect(
      service.dispatchTask({
        fromSessionId: fromId,
        toSessionId: "bad",
        prompt: "x",
      }),
    ).rejects.toThrow(/Invalid toSessionId/);
    await expect(
      service.dispatchTask({
        fromSessionId: fromId,
        toSessionId: toId,
        prompt: "   ",
      }),
    ).rejects.toThrow(/任务内容不能为空/);
    await expect(
      service.dispatchTask({
        fromSessionId: fromId,
        toSessionId: randomUUID(),
        prompt: "x",
      }),
    ).rejects.toThrow(/目标会话不存在/);
    await expect(
      service.dispatchTask({
        fromSessionId: randomUUID(),
        toSessionId: toId,
        prompt: "x",
      }),
    ).rejects.toThrow(/来源会话不存在/);
    await expect(
      service.dispatchTask({
        fromSessionId: fromId,
        toSessionId: toId,
        prompt: "x",
        deliverResult: "yes" as unknown as boolean,
      }),
    ).rejects.toThrow(/Invalid deliverResult/);
  });

  it("任务列表可按会话过滤、持久化重载并受上限约束", async () => {
    const { service, fromId, toId } = await setup();
    const first = await service.dispatchTask({
      fromSessionId: fromId,
      toSessionId: toId,
      prompt: "第一个任务",
      deliverResult: false,
    });
    await service.waitForTask(first.id);
    const second = await service.dispatchTask({
      fromSessionId: toId,
      toSessionId: fromId,
      prompt: "第二个任务",
      deliverResult: false,
    });
    await service.waitForTask(second.id);

    const all = await service.listTasks();
    expect(all.map((task) => task.id)).toEqual([second.id, first.id]);
    const fromOnly = await service.listTasks(fromId);
    expect(fromOnly).toHaveLength(2);
    await expect(service.listTasks("bad-id")).rejects.toThrow(
      /Invalid sessionId/,
    );
    await expect(service.waitForTask(randomUUID())).rejects.toThrow(
      /未找到指定任务/,
    );

    const reloaded = new LocalCliAutomationService({
      manager: new CliSessionManager({
        magpie: permissiveMagpie(),
        rootDir: join(rootDir, "cli-sessions"),
        run: makeRun([]),
      }),
      rootDir: join(rootDir, "automation"),
      autoStart: false,
    });
    const persisted = await reloaded.listTasks();
    expect(persisted.map((task) => task.id)).toEqual([second.id, first.id]);
    expect(persisted[0]).toMatchObject({
      prompt: "第二个任务",
      status: "completed",
    });
  });
});
