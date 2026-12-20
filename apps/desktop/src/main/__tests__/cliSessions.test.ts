import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  LocalCliAgent,
  LocalCliEventRecord,
  LocalCliQueueSnapshot,
} from "@shared/local-cli-contract";
import {
  LOCAL_CLI_INTERACT_FALLBACK,
  LOCAL_CLI_QUEUE_PAUSED_FAILED,
  LOCAL_CLI_STEER_FALLBACK,
} from "@shared/local-cli-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliEvent, CliTurn } from "../cli-adapters";
import {
  CliSessionManager,
  LocalCliEventSink,
  type RunTurn,
} from "../cli-sessions/manager";
import { isSafeCliSessionId } from "../cli-sessions/store";
import { fakeMagpie, permissiveMagpie, testModel } from "./magpieTestKit";

const nativeId = "22222222-2222-4222-8222-222222222222";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 10000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error("Timed out waiting for condition");
}

describe("本地 CLI 会话内核", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-sessions-"));
    workspace = join(rootDir, "workspace");
    await import("node:fs/promises").then((fs) =>
      fs.mkdir(workspace, { recursive: true }),
    );
  });

  afterEach(async () => {
    await rm(rootDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  it("新建会话、首轮事件映射 SSE 形状并落 JSONL，可回看与绑定原生 UUID", async () => {
    const calls: Array<{ agent: LocalCliAgent; turn: CliTurn }> = [];
    const run: RunTurn = (agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push({ agent, turn });
        yield { type: "session", sessionId: nativeId };
        yield { type: "content_delta", delta: "你" };
        yield { type: "content_delta", delta: "好" };
        yield {
          type: "tool_use_start",
          tool_call_id: "tool-1",
          tool_name: "Read",
          arguments: {},
        };
        yield {
          type: "tool_use_end",
          tool_call_id: "tool-1",
          tool_name: "Read",
          result: "",
          status: "success",
        };
        yield { type: "usage", input_tokens: 11, output_tokens: 4 };
        yield { type: "done" };
      })();

    const sink = new LocalCliEventSink();
    const delivered: LocalCliEventRecord[] = [];
    sink.subscribe((record) => delivered.push(record));
    const storeRoot = join(rootDir, "cli-sessions");
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: storeRoot,
      run,
      sink,
    });

    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    expect(created.session.title).toBe("");
    expect(created.running).toBe(false);
    expect(created.capabilities.resume).toBe(true);
    expect(created.capabilities.interact).toBe(false);

    const { turnId } = await manager.send(created.session.id, "你好\n世界");
    await manager.idle(created.session.id);

    const detail = await manager.detail(created.session.id);
    expect(detail.events.map((event) => event.type)).toEqual([
      "message_start",
      "content_delta",
      "content_delta",
      "tool_use_start",
      "tool_use_end",
      "message_end",
    ]);
    expect(detail.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      detail.events.every(
        (event) =>
          event.session_id === created.session.id && event.turn_id === turnId,
      ),
    ).toBe(true);
    expect(detail.events[0]).toMatchObject({
      type: "message_start",
      payload: {
        message_id: turnId,
        conversation_id: created.session.id,
        content: "你好\n世界",
      },
    });
    expect(detail.events[1]).toMatchObject({
      type: "content_delta",
      payload: { delta: "你" },
    });
    expect(detail.events[3].payload).toMatchObject({
      tool_call_id: "tool-1",
      tool_name: "Read",
      arguments: {},
    });
    expect(detail.events[5]).toMatchObject({
      type: "message_end",
      payload: {
        finish_reason: "end_turn",
        outcome: "ok",
        usage: {
          input_tokens: 11,
          output_tokens: 4,
          reasoning_tokens: 0,
          cache_hit_tokens: 0,
          cache_miss_tokens: 0,
        },
      },
    });
    expect(delivered).toEqual(detail.events);

    expect(detail.session).toMatchObject({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
      nativeSessionId: nativeId,
      title: "你好 世界",
      turnCount: 1,
      lastStatus: "completed",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].agent).toBe("claude");
    expect(calls[0].turn).toMatchObject({
      cwd: workspace,
      prompt: "你好\n世界",
      model: "test/model",
    });
    expect(calls[0].turn.sessionId).toBeUndefined();

    const raw = await readFile(
      join(storeRoot, "events", `${created.session.id}.jsonl`),
      "utf-8",
    );
    const lines = raw
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    expect(lines).toEqual(detail.events);

    const reopened = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: storeRoot,
      run,
    });
    const listed = await reopened.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].session.nativeSessionId).toBe(nativeId);
    expect((await reopened.detail(created.session.id)).events).toHaveLength(6);
  }, 30000);

  it("续聊传回原生会话 UUID 与模型，事件序号连续", async () => {
    const calls: CliTurn[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield { type: "session", sessionId: nativeId };
        yield { type: "content_delta", delta: `第${calls.length}轮` };
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "m-1",
    });

    await manager.send(created.session.id, "第一问");
    await manager.idle(created.session.id);
    await manager.send(created.session.id, "第二问");
    await manager.idle(created.session.id);

    expect(calls).toHaveLength(2);
    expect(calls[0].sessionId).toBeUndefined();
    expect(calls[1]).toMatchObject({
      sessionId: nativeId,
      model: "m-1",
      prompt: "第二问",
    });

    const detail = await manager.detail(created.session.id);
    const starts = detail.events.filter(
      (event) => event.type === "message_start",
    );
    expect(starts).toHaveLength(2);
    expect(starts[0].turn_id).not.toBe(starts[1].turn_id);
    expect(detail.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(detail.session.turnCount).toBe(2);
    expect(detail.session.lastStatus).toBe("completed");
    expect(
      detail.events
        .filter((event) => event.type === "content_delta")
        .map((event) =>
          event.type === "content_delta" ? event.payload.delta : "",
        ),
    ).toEqual(["第1轮", "第2轮"]);
  }, 30000);

  it("同一会话的轮次由宿主串行消费", async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const firstGate = deferred();
    let call = 0;
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        const index = ++call;
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(`start:${index}`);
        yield { type: "session", sessionId: nativeId };
        if (index === 1) await firstGate.promise;
        yield { type: "content_delta", delta: turn.prompt };
        yield { type: "done" };
        order.push(`end:${index}`);
        active -= 1;
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });

    const first = await manager.send(created.session.id, "一");
    const second = await manager.send(created.session.id, "二");
    await waitFor(async () => {
      const events = (await manager.detail(created.session.id)).events;
      return events.some((event) => event.type === "message_start");
    });
    expect(order).toEqual(["start:1"]);
    expect((await manager.detail(created.session.id)).running).toBe(true);
    firstGate.resolve();

    await manager.idle(created.session.id);
    expect(maxActive).toBe(1);
    expect(order).toEqual(["start:1", "end:1", "start:2", "end:2"]);

    const events = (await manager.detail(created.session.id)).events;
    const firstEnd = events.findIndex(
      (event) => event.turn_id === first.turnId && event.type === "message_end",
    );
    const secondStart = events.findIndex(
      (event) =>
        event.turn_id === second.turnId && event.type === "message_start",
    );
    expect(firstEnd).toBeGreaterThan(-1);
    expect(secondStart).toBeGreaterThan(firstEnd);
    expect((await manager.detail(created.session.id)).session.turnCount).toBe(
      2,
    );
  }, 30000);

  it("停止运行中的轮次并记录 cancelled 终态", async () => {
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        yield { type: "session", sessionId: nativeId };
        yield { type: "content_delta", delta: "部分" };
        await new Promise<void>((resolve) => {
          if (turn.signal?.aborted) resolve();
          else
            turn.signal?.addEventListener("abort", () => resolve(), {
              once: true,
            });
        });
        yield { type: "stopped" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    await manager.send(created.session.id, "长任务");
    await waitFor(async () => {
      const events = (await manager.detail(created.session.id)).events;
      return events.some((event) => event.type === "content_delta");
    });
    expect(manager.stop(created.session.id)).toBe(true);
    await manager.idle(created.session.id);

    const detail = await manager.detail(created.session.id);
    expect(detail.events.at(-1)).toMatchObject({
      type: "message_end",
      payload: { finish_reason: "cancelled", outcome: "partial" },
    });
    expect(detail.session.lastStatus).toBe("stopped");
    expect(detail.session.turnCount).toBe(1);
    expect(manager.stop(created.session.id)).toBe(false);
  }, 30000);

  it("失败事件映射为 error + message_end error 终态，不泄漏原始细节", async () => {
    const run: RunTurn = () =>
      (async function* (): AsyncGenerator<CliEvent> {
        yield { type: "session", sessionId: nativeId };
        yield { type: "error", code: "turn" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });
    await manager.send(created.session.id, "问");
    await manager.idle(created.session.id);

    const detail = await manager.detail(created.session.id);
    expect(detail.events.map((event) => event.type)).toEqual([
      "message_start",
      "error",
      "message_end",
    ]);
    expect(detail.events[1].payload).toMatchObject({ code: "turn" });
    expect(
      detail.events[1].type === "error" && detail.events[1].payload.message,
    ).toContain("失败");
    expect(detail.events[2]).toMatchObject({
      type: "message_end",
      payload: { finish_reason: "error", outcome: "error" },
    });
    expect(detail.session.lastStatus).toBe("failed");
    expect(detail.queue).toEqual([
      expect.objectContaining({
        prompt: "问",
        status: "failed",
        error: "CLI 报告本轮失败。请检查原生账号与模型配置。",
      }),
    ]);
  }, 30000);

  it("能力报告保留 interact=false 与 steer=false 的降级说明", () => {
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
    });
    const report = manager.capabilities();
    expect(report.agents.claude.interact).toBe(false);
    expect(report.agents.codex.interact).toBe(false);
    expect(report.agents.claude.steer).toBe(false);
    expect(report.agents.codex.steer).toBe(false);
    expect(report.interaction).toEqual({
      interact: false,
      fallback: LOCAL_CLI_INTERACT_FALLBACK,
    });
    expect(report.steering).toEqual({
      supported: false,
      fallback: LOCAL_CLI_STEER_FALLBACK,
    });
  }, 30000);

  it("不同会话并行运行互不阻塞，各自进程与事件流独立", async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const slowGate = deferred();
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(`start:${turn.prompt}`);
        yield { type: "session", sessionId: nativeId };
        if (turn.prompt === "慢") await slowGate.promise;
        yield { type: "content_delta", delta: turn.prompt };
        yield { type: "done" };
        order.push(`end:${turn.prompt}`);
        active -= 1;
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const first = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const second = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });

    const slow = await manager.send(first.session.id, "慢");
    const fast = await manager.send(second.session.id, "快");
    expect(slow.queued).toBe(false);
    expect(fast.queued).toBe(false);

    await waitFor(async () => {
      const detail = await manager.detail(second.session.id);
      return detail.queue[0]?.status === "completed";
    });
    expect(maxActive).toBe(2);
    expect(order).toEqual(["start:慢", "start:快", "end:快"]);
    expect((await manager.detail(first.session.id)).running).toBe(true);
    expect((await manager.detail(second.session.id)).running).toBe(false);

    slowGate.resolve();
    await manager.idle(first.session.id);
    await manager.idle(second.session.id);
    expect(order).toEqual(["start:慢", "start:快", "end:快", "end:慢"]);
    const firstQueue = (await manager.detail(first.session.id)).queue;
    const secondQueue = (await manager.detail(second.session.id)).queue;
    expect(firstQueue[0]).toMatchObject({ prompt: "慢", status: "completed" });
    expect(secondQueue[0]).toMatchObject({ prompt: "快", status: "completed" });
  }, 30000);

  it("同一会话运行中追加消息进入队列，按顺序自动发出并记录状态", async () => {
    const order: string[] = [];
    const gates = [deferred(), deferred()];
    let call = 0;
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        const index = ++call;
        order.push(`start:${turn.prompt}`);
        yield { type: "session", sessionId: nativeId };
        yield { type: "content_delta", delta: turn.prompt };
        if (index <= 2) await gates[index - 1].promise;
        yield { type: "done" };
        order.push(`end:${turn.prompt}`);
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const snapshots: LocalCliQueueSnapshot[] = [];
    manager.subscribeQueue((snapshot) => snapshots.push(snapshot));
    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const id = created.session.id;

    const first = await manager.send(id, "一");
    await waitFor(async () =>
      (await manager.detail(id)).queue.some(
        (entry) => entry.status === "sending",
      ),
    );
    const second = await manager.send(id, "二");
    const third = await manager.send(id, "三");
    expect(first.queued).toBe(false);
    expect(second.queued).toBe(true);
    expect(third.queued).toBe(true);

    const mid = await manager.detail(id);
    expect(mid.queue.map((entry) => [entry.prompt, entry.status])).toEqual([
      ["一", "sending"],
      ["二", "queued"],
      ["三", "queued"],
    ]);
    const list = await manager.list();
    expect(list.find((row) => row.session.id === id)?.queuedCount).toBe(2);
    expect(list.find((row) => row.session.id === id)?.running).toBe(true);

    gates[0].resolve();
    await waitFor(() => order.includes("start:二"));
    expect(order).toEqual(["start:一", "end:一", "start:二"]);
    gates[1].resolve();
    await manager.idle(id);

    expect(order).toEqual([
      "start:一",
      "end:一",
      "start:二",
      "end:二",
      "start:三",
      "end:三",
    ]);
    const done = await manager.detail(id);
    expect(done.queue.map((entry) => entry.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(done.session.turnCount).toBe(3);
    expect(done.running).toBe(false);
    expect(
      snapshots.some((snapshot) =>
        snapshot.entries.some((entry) => entry.status === "queued"),
      ),
    ).toBe(true);
    expect(
      snapshots.some((snapshot) =>
        snapshot.entries.some((entry) => entry.status === "sending"),
      ),
    ).toBe(true);
    expect(
      snapshots.at(-1)?.entries.every((entry) => entry.status === "completed"),
    ).toBe(true);
  }, 30000);

  it("取消排队保留已取消状态并跳过执行，非法入参拒绝", async () => {
    const gate = deferred();
    const executed: string[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        executed.push(turn.prompt);
        yield { type: "session", sessionId: nativeId };
        if (turn.prompt === "一") await gate.promise;
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });
    const id = created.session.id;

    const first = await manager.send(id, "一");
    await waitFor(async () =>
      (await manager.detail(id)).queue.some(
        (entry) => entry.status === "sending",
      ),
    );
    await manager.send(id, "二");
    const third = await manager.send(id, "三");

    const cancelled = await manager.cancelQueued(id, third.queueId);
    expect(cancelled).toMatchObject({ prompt: "三", status: "cancelled" });
    expect(await manager.cancelQueued(id, first.queueId)).toBeNull();

    await expect(manager.cancelQueued(id, "not-a-uuid")).rejects.toThrow(
      /Invalid queueId/,
    );
    await expect(
      manager.cancelQueued("missing-id", third.queueId),
    ).rejects.toThrow(/Invalid sessionId/);
    await expect(
      manager.cancelQueued(
        "66666666-6666-4666-8666-666666666666",
        third.queueId,
      ),
    ).rejects.toThrow(/not found/i);
    await expect(
      manager.cancelQueued(id, "44444444-4444-4444-8444-444444444444"),
    ).resolves.toBeNull();

    gate.resolve();
    await manager.idle(id);
    expect(executed).toEqual(["一", "二"]);
    const detail = await manager.detail(id);
    const prompts = detail.events
      .filter((event) => event.type === "message_start")
      .map((event) =>
        event.type === "message_start" ? event.payload.content : "",
      );
    expect(prompts).toEqual(["一", "二"]);
    expect(detail.queue.map((entry) => [entry.prompt, entry.status])).toEqual([
      ["一", "completed"],
      ["二", "completed"],
      ["三", "cancelled"],
    ]);
  }, 30000);

  it("拒绝非法输入与路径", async () => {
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
    });
    await expect(
      manager.create({
        agent: "unknown" as LocalCliAgent,
        cwd: workspace,
        model: "test/model",
      }),
    ).rejects.toThrow(/agent|Unsupported/i);
    await expect(
      manager.create({
        agent: "claude",
        cwd: "relative/path",
        model: "test/model",
      }),
    ).rejects.toThrow(/绝对路径/);
    await expect(
      manager.create({ agent: "claude", cwd: homedir(), model: "test/model" }),
    ).rejects.toThrow(/主目录/);
    await expect(
      manager.create({ agent: "claude", cwd: workspace, model: "bad\nmodel" }),
    ).rejects.toThrow(/model/i);
    const file = join(rootDir, "file.txt");
    await writeFile(file, "x");
    await expect(
      manager.create({ agent: "claude", cwd: file, model: "test/model" }),
    ).rejects.toThrow(/目录/);

    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    await expect(manager.send(created.session.id, "   ")).rejects.toThrow(
      /empty/i,
    );
    await expect(manager.send("missing-id", "hi")).rejects.toThrow(
      /not found/i,
    );
    await expect(manager.detail("missing-id")).rejects.toThrow(/not found/i);

    expect(isSafeCliSessionId(created.session.id)).toBe(true);
    expect(isSafeCliSessionId("../escape")).toBe(false);
    expect(isSafeCliSessionId("..\\escape")).toBe(false);
    expect(isSafeCliSessionId("")).toBe(false);
  }, 30000);

  it("队列可手动暂停与恢复，条目锁定发送时 model/effort", async () => {
    const gate = deferred();
    const executed: string[] = [];
    const calls: CliTurn[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        executed.push(turn.prompt);
        yield { type: "session", sessionId: nativeId };
        if (turn.prompt === "一") await gate.promise;
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "m-1",
      effort: "high",
    });
    const id = created.session.id;
    const first = await manager.send(id, "一");
    expect(first.queued).toBe(false);
    await waitFor(async () =>
      (await manager.detail(id)).queue.some(
        (entry) => entry.status === "sending",
      ),
    );
    const second = await manager.send(id, "二");
    expect(second.queued).toBe(true);
    const paused = await manager.pauseQueue(id);
    expect(paused.paused).toBe(true);
    expect(
      paused.entries.map((entry) => [
        entry.prompt,
        entry.status,
        entry.mode,
        entry.model,
        entry.effort,
      ]),
    ).toEqual([
      ["一", "sending", "send", "m-1", "high"],
      ["二", "queued", "send", "m-1", "high"],
    ]);
    gate.resolve();
    await manager.idle(id);
    expect(executed).toEqual(["一"]);
    let detail = await manager.detail(id);
    expect(detail.queuePaused).toBe(true);
    expect(detail.queue.map((entry) => entry.status)).toEqual([
      "completed",
      "queued",
    ]);
    const third = await manager.send(id, "三");
    expect(third.queued).toBe(true);
    await sleep(50);
    expect(executed).toEqual(["一"]);
    const resumed = await manager.resumeQueue(id);
    expect(resumed.paused).toBe(false);
    await manager.idle(id);
    expect(executed).toEqual(["一", "二", "三"]);
    expect(calls.map((call) => [call.model, call.effort])).toEqual([
      ["m-1", "high"],
      ["m-1", "high"],
      ["m-1", "high"],
    ]);
    detail = await manager.detail(id);
    expect(detail.queuePaused).toBe(false);
    expect(detail.queue.map((entry) => entry.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    await expect(manager.pauseQueue("bad")).rejects.toThrow(
      /Invalid sessionId/,
    );
    await expect(manager.resumeQueue("bad")).rejects.toThrow(
      /Invalid sessionId/,
    );
    await expect(manager.send(id, "x", "nope" as "send")).rejects.toThrow(
      /Invalid send mode/,
    );
  }, 30000);

  it("停止或失败后队列自动暂停并标注原因，恢复后继续", async () => {
    const failGate = deferred();
    const executed: string[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        executed.push(turn.prompt);
        yield { type: "session", sessionId: nativeId };
        if (turn.prompt === "停") {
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
        if (turn.prompt === "坏") {
          await failGate.promise;
          yield { type: "error", code: "turn" };
          return;
        }
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });

    // 停止当前轮：剩余队列暂停。
    const stopSession = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
    });
    await manager.send(stopSession.session.id, "停");
    await waitFor(async () =>
      (await manager.detail(stopSession.session.id)).queue.some(
        (entry) => entry.status === "sending",
      ),
    );
    await manager.send(stopSession.session.id, "停后");
    expect(manager.stop(stopSession.session.id)).toBe(true);
    await manager.idle(stopSession.session.id);
    expect(executed).toEqual(["停"]);
    let stopped = await manager.detail(stopSession.session.id);
    expect(stopped.queuePaused).toBe(true);
    expect(stopped.queuePauseReason).toContain("停止");
    expect(stopped.queue.map((entry) => entry.status)).toEqual([
      "cancelled",
      "queued",
    ]);
    await manager.resumeQueue(stopSession.session.id);
    await manager.idle(stopSession.session.id);
    expect(executed).toEqual(["停", "停后"]);
    stopped = await manager.detail(stopSession.session.id);
    expect(stopped.queuePaused).toBe(false);
    expect(stopped.queue.map((entry) => entry.status)).toEqual([
      "cancelled",
      "completed",
    ]);

    // 失败轮次：剩余队列暂停。
    const failSession = await manager.create({
      agent: "codex",
      model: "test/model",
      cwd: workspace,
    });
    await manager.send(failSession.session.id, "坏");
    await waitFor(async () =>
      (await manager.detail(failSession.session.id)).queue.some(
        (entry) => entry.status === "sending",
      ),
    );
    await manager.send(failSession.session.id, "坏后");
    failGate.resolve();
    await manager.idle(failSession.session.id);
    expect(executed).toEqual(["停", "停后", "坏"]);
    let failed = await manager.detail(failSession.session.id);
    expect(failed.queuePaused).toBe(true);
    expect(failed.queuePauseReason).toContain("失败");
    expect(failed.queue.map((entry) => entry.status)).toEqual([
      "failed",
      "queued",
    ]);
    await manager.resumeQueue(failSession.session.id);
    await manager.idle(failSession.session.id);
    expect(executed).toEqual(["停", "停后", "坏", "坏后"]);
    failed = await manager.detail(failSession.session.id);
    expect(failed.queuePaused).toBe(false);
  }, 30000);

  it("插队（jump）打断当前轮并优先于已排队消息执行", async () => {
    const executed: string[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        executed.push(turn.prompt);
        yield { type: "session", sessionId: nativeId };
        if (turn.prompt === "一") {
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
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const id = created.session.id;
    await manager.send(id, "一");
    await waitFor(async () =>
      (await manager.detail(id)).queue.some(
        (entry) => entry.status === "sending",
      ),
    );
    await manager.send(id, "二");
    const jump = await manager.send(id, "插队", "jump");
    expect(jump.queued).toBe(true);
    await manager.idle(id);
    expect(executed).toEqual(["一", "插队", "二"]);
    const detail = await manager.detail(id);
    expect(detail.queuePaused).toBe(false);
    expect(
      detail.queue.map((entry) => [entry.prompt, entry.status, entry.mode]),
    ).toEqual([
      ["一", "cancelled", "send"],
      ["二", "completed", "send"],
      ["插队", "completed", "jump"],
    ]);
  }, 30000);

  it("全局运行上限限制并发，空闲后自动继续等待的轮次", async () => {
    const gates = new Map<
      string,
      { promise: Promise<void>; resolve: () => void }
    >();
    const starts: string[] = [];
    const ends: string[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        starts.push(turn.prompt);
        yield { type: "session", sessionId: nativeId };
        const gate = deferred();
        gates.set(turn.prompt, gate);
        await gate.promise;
        ends.push(turn.prompt);
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      maxRunning: 1,
      run,
    });
    const first = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const second = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });
    const a = await manager.send(first.session.id, "A");
    expect(a.queued).toBe(false);
    await waitFor(() => gates.has("A"));
    const b = await manager.send(second.session.id, "B");
    expect(b.queued).toBe(true);
    await sleep(100);
    expect(starts).toEqual(["A"]);
    expect(
      (await manager.detail(second.session.id)).queue.map(
        (entry) => entry.status,
      ),
    ).toEqual(["queued"]);
    gates.get("A")?.resolve();
    await waitFor(() => gates.has("B"));
    expect(ends).toEqual(["A"]);
    gates.get("B")?.resolve();
    await manager.idle(first.session.id);
    await manager.idle(second.session.id);
    expect(starts).toEqual(["A", "B"]);
    expect(ends).toEqual(["A", "B"]);
    expect((await manager.detail(second.session.id)).queuePaused).toBe(false);
    expect(
      () =>
        new CliSessionManager({
          magpie: permissiveMagpie(),
          rootDir: join(rootDir, "invalid-limit"),
          maxRunning: 0,
        }),
    ).toThrow(/Invalid maxRunning/);
  }, 30000);

  it("全局运行上限可在运行时调整，调大后唤醒等待中的排队轮次", async () => {
    const gates = new Map<
      string,
      { promise: Promise<void>; resolve: () => void }
    >();
    const starts: string[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        starts.push(turn.prompt);
        yield { type: "session", sessionId: nativeId };
        const gate = deferred();
        gates.set(turn.prompt, gate);
        await gate.promise;
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      maxRunning: 1,
      run,
    });
    expect(manager.getMaxRunning()).toBe(1);
    const first = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const second = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });
    await manager.send(first.session.id, "A");
    await waitFor(() => gates.has("A"));
    const queued = await manager.send(second.session.id, "B");
    expect(queued.queued).toBe(true);
    await sleep(100);
    expect(starts).toEqual(["A"]);

    expect(() => manager.setMaxRunning(0)).toThrow(/Invalid maxRunning/);
    expect(() => manager.setMaxRunning(1.5)).toThrow(/Invalid maxRunning/);
    expect(manager.getMaxRunning()).toBe(1);
    expect(starts).toEqual(["A"]);

    manager.setMaxRunning(2);
    expect(manager.getMaxRunning()).toBe(2);
    await waitFor(() => gates.has("B"));
    expect(starts).toEqual(["A", "B"]);
    gates.get("A")?.resolve();
    gates.get("B")?.resolve();
    await manager.idle(first.session.id);
    await manager.idle(second.session.id);
    expect(
      (await manager.detail(second.session.id)).events.some(
        (event) => event.type === "message_end",
      ),
    ).toBe(true);
  }, 30000);

  it("真实 runCli 子进程：原生 UUID 绑定、续聊 resume 与 JSONL 落盘", async () => {
    const runNative = "33333333-3333-4333-8333-333333333333";
    const source = `let t='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>t+=c).on('end',()=>{
      const a=process.argv.slice(1);
      const resumed=a.includes('resume');
      const hasId=a.includes('${runNative}');
      if(resumed!==hasId){process.exit(7);}
      console.log(JSON.stringify({type:'thread.started',thread_id:'${runNative}'}));
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:(resumed?'续聊:':'首轮:')+t}}));
      console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:3,output_tokens:2}}));
    });`;
    const manager = new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      command: [process.execPath, "-e", source, "--"],
    });
    const created = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
    });
    await manager.send(created.session.id, "第一轮");
    await manager.idle(created.session.id);
    await manager.send(created.session.id, "第二轮");
    await manager.idle(created.session.id);

    const detail = await manager.detail(created.session.id);
    expect(detail.session.nativeSessionId).toBe(runNative);
    expect(detail.session.lastStatus).toBe("completed");
    expect(detail.session.turnCount).toBe(2);
    const contents = detail.events
      .filter((event) => event.type === "content_delta")
      .map((event) =>
        event.type === "content_delta" ? event.payload.delta : "",
      );
    expect(contents).toEqual(["首轮:第一轮", "续聊:第二轮"]);
    const ends = detail.events.filter((event) => event.type === "message_end");
    expect(ends).toHaveLength(2);
    expect(
      ends[0].type === "message_end" && ends[0].payload.usage,
    ).toMatchObject({
      input_tokens: 3,
      output_tokens: 2,
    });
  }, 15000);
});

describe("本地 CLI 会话内核 · Magpie 模型目录校验", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-magpie-"));
    workspace = join(rootDir, "workspace");
    await import("node:fs/promises").then((fs) =>
      fs.mkdir(workspace, { recursive: true }),
    );
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10 });
  });

  it("空模型/不在目录时 create 明确拒绝，不存旧选择", async () => {
    const magpie = fakeMagpie({ models: [testModel("test/model")] });
    const manager = new CliSessionManager({
      magpie,
      rootDir: join(rootDir, "cli-sessions"),
    });
    await expect(
      manager.create({ agent: "claude", cwd: workspace }),
    ).rejects.toMatchObject({
      code: "model_required",
      message: "请从 Magpie 当前目录选择聊天模型。",
    });
    await expect(
      manager.create({ agent: "claude", cwd: workspace, model: "gone/model" }),
    ).rejects.toMatchObject({
      code: "model_missing",
      message: "请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。",
    });
    await expect(
      manager.create({
        agent: "claude",
        cwd: workspace,
        model: "test/model",
        effort: "ultra",
      }),
    ).rejects.toMatchObject({ code: "effort_invalid" });
    magpie.setState("unavailable");
    await expect(
      manager.create({ agent: "claude", cwd: workspace, model: "test/model" }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("spawn 前校验：模型移除/离线/档位变化产出 error 事件，队列按失败暂停，目录恢复后重试成功", async () => {
    const magpie = fakeMagpie({
      models: [
        testModel("test/model", { reasoningLevels: ["low", "high", "ultra"] }),
      ],
    });
    const calls: CliTurn[] = [];
    const gate = deferred();
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield { type: "session", sessionId: nativeId };
        if (turn.prompt === "A") await gate.promise;
        yield { type: "content_delta", delta: `回复:${turn.prompt}` };
        yield { type: "done" };
      })();
    const manager = new CliSessionManager({
      magpie,
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "test/model",
      effort: "ultra",
    });
    expect(created.session.model).toBe("test/model");
    expect(created.session.effort).toBe("ultra");
    const id = created.session.id;

    await manager.send(id, "A");
    await waitFor(() => calls.length === 1);
    expect(calls[0]).toMatchObject({
      model: "test/model",
      effort: "ultra",
      provider: { kind: "magpie", origin: magpie.origin },
    });
    const b = await manager.send(id, "B");
    const c = await manager.send(id, "C");
    expect(b.queued).toBe(true);
    expect(c.queued).toBe(true);

    // 模型从目录移除后，正在运行的 A 不受影响，排队的 B 在 spawn 前失败。
    magpie.setModels([]);
    gate.resolve();
    await manager.idle(id);
    expect(calls).toHaveLength(1);
    let detail = await manager.detail(id);
    const bError = detail.events.find(
      (event) => event.turn_id === b.turnId && event.type === "error",
    );
    expect(bError?.type === "error" ? bError.payload : null).toMatchObject({
      code: "magpie_model_missing",
      message: "请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。",
    });
    const bEnd = detail.events.find(
      (event) => event.turn_id === b.turnId && event.type === "message_end",
    );
    expect(
      bEnd?.type === "message_end" ? bEnd.payload.finish_reason : null,
    ).toBe("error");
    expect(detail.queuePaused).toBe(true);
    expect(detail.queuePauseReason).toBe(LOCAL_CLI_QUEUE_PAUSED_FAILED);
    expect(
      detail.queue.find((entry) => entry.turnId === b.turnId)?.status,
    ).toBe("failed");
    expect(
      detail.queue.find((entry) => entry.turnId === c.turnId)?.status,
    ).toBe("queued");
    expect(detail.session.lastStatus).toBe("failed");
    expect(detail.session.turnCount).toBe(2);

    // 目录恢复后重试成功（c 仍排队，恢复队列继续执行）。
    magpie.setModels([
      testModel("test/model", { reasoningLevels: ["low", "high", "ultra"] }),
    ]);
    await manager.resumeQueue(id);
    await manager.idle(id);
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toBe("C");
    detail = await manager.detail(id);
    expect(detail.queuePaused).toBe(false);
    const cEnd = detail.events.find(
      (event) => event.turn_id === c.turnId && event.type === "message_end",
    );
    expect(
      cEnd?.type === "message_end" ? cEnd.payload.finish_reason : null,
    ).toBe("end_turn");
    expect(detail.session.lastStatus).toBe("completed");

    // Magpie 离线：新轮次 spawn 前失败，错误码 magpie_unavailable。
    magpie.setState("unavailable");
    const d = await manager.send(id, "D");
    await manager.idle(id);
    expect(calls).toHaveLength(2);
    detail = await manager.detail(id);
    const dError = detail.events.find(
      (event) => event.turn_id === d.turnId && event.type === "error",
    );
    expect(dError?.type === "error" ? dError.payload : null).toMatchObject({
      code: "magpie_unavailable",
      message: "暂时无法连接本机 Magpie，请确认 Magpie 已运行后重试。",
    });

    // 目录恢复但档位不再支持：effort 校验失败，仍不 spawn。
    magpie.setState("ready");
    magpie.setModels([testModel("test/model", { reasoningLevels: ["low"] })]);
    const e = await manager.send(id, "E");
    await manager.idle(id);
    expect(calls).toHaveLength(2);
    detail = await manager.detail(id);
    const eError = detail.events.find(
      (event) => event.turn_id === e.turnId && event.type === "error",
    );
    expect(eError?.type === "error" ? eError.payload.code : null).toBe(
      "magpie_effort_invalid",
    );
  }, 30000);

  it("老会话没有模型时轮次失败提示重选；[1m] 仅在传参装饰，数据库保留原始 ID", async () => {
    const magpie = fakeMagpie({
      models: [
        testModel("big/claude-model", { contextLength: 1_000_000 }),
        testModel("big/codex-model", { contextLength: 1_000_000 }),
      ],
    });
    const calls: CliTurn[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield { type: "session", sessionId: nativeId };
        yield { type: "done" };
      })();
    const root = join(rootDir, "cli-sessions");
    const manager = new CliSessionManager({ magpie, rootDir: root, run });
    const claude = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "big/claude-model",
    });
    const codex = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "big/codex-model",
    });
    await manager.send(claude.session.id, "hi");
    await manager.idle(claude.session.id);
    await manager.send(codex.session.id, "hi");
    await manager.idle(codex.session.id);
    expect(calls[0].model).toBe("big/claude-model[1m]");
    expect(calls[1].model).toBe("big/codex-model");
    expect(calls[0].provider).toEqual({
      kind: "magpie",
      origin: magpie.origin,
    });
    expect(calls[1].provider).toEqual({
      kind: "magpie",
      origin: magpie.origin,
    });
    expect((await manager.detail(claude.session.id)).session.model).toBe(
      "big/claude-model",
    );
    expect((await manager.detail(codex.session.id)).session.model).toBe(
      "big/codex-model",
    );

    // 模拟升级前的老会话（无 model 字段）：发送后产生明确错误事件。
    const store = (
      manager as unknown as {
        store: {
          createSession: (meta: unknown) => Promise<unknown>;
          updateSession: (id: string, patch: unknown) => Promise<unknown>;
        };
      }
    ).store;
    const legacyId = "66666666-6666-4666-8666-666666666666";
    await store.createSession({
      id: legacyId,
      agent: "claude",
      cwd: workspace,
      title: "老会话",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      turnCount: 0,
      lastStatus: null,
    });
    const sent = await manager.send(legacyId, "继续");
    await manager.idle(legacyId);
    expect(calls).toHaveLength(2);
    const detail = await manager.detail(legacyId);
    const error = detail.events.find(
      (event) => event.turn_id === sent.turnId && event.type === "error",
    );
    expect(error?.type === "error" ? error.payload : null).toMatchObject({
      code: "magpie_model_required",
      message: "请从 Magpie 当前目录选择聊天模型。",
    });
  }, 30000);
});
