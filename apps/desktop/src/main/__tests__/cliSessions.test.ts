import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  LocalCliAgent,
  LocalCliEventRecord,
} from "@shared/local-cli-contract";
import { LOCAL_CLI_INTERACT_FALLBACK } from "@shared/local-cli-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliEvent, CliTurn } from "../cli-adapters";
import {
  CliSessionManager,
  LocalCliEventSink,
  type RunTurn,
} from "../cli-sessions/manager";
import { isSafeCliSessionId } from "../cli-sessions/store";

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
  timeoutMs = 3000,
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
    await rm(rootDir, { recursive: true, force: true });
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
    const manager = new CliSessionManager({ rootDir: storeRoot, run, sink });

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

    const reopened = new CliSessionManager({ rootDir: storeRoot, run });
    const listed = await reopened.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].session.nativeSessionId).toBe(nativeId);
    expect((await reopened.detail(created.session.id)).events).toHaveLength(6);
  });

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
  });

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
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({ agent: "codex", cwd: workspace });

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
  });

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
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({ agent: "claude", cwd: workspace });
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
  });

  it("失败事件映射为 error + message_end error 终态，不泄漏原始细节", async () => {
    const run: RunTurn = () =>
      (async function* (): AsyncGenerator<CliEvent> {
        yield { type: "session", sessionId: nativeId };
        yield { type: "error", code: "turn" };
      })();
    const manager = new CliSessionManager({
      rootDir: join(rootDir, "cli-sessions"),
      run,
    });
    const created = await manager.create({ agent: "codex", cwd: workspace });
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
  });

  it("能力报告保留 interact=false 的降级说明", () => {
    const manager = new CliSessionManager({
      rootDir: join(rootDir, "cli-sessions"),
    });
    const report = manager.capabilities();
    expect(report.agents.claude.interact).toBe(false);
    expect(report.agents.codex.interact).toBe(false);
    expect(report.interaction).toEqual({
      interact: false,
      fallback: LOCAL_CLI_INTERACT_FALLBACK,
    });
  });

  it("拒绝非法输入与路径", async () => {
    const manager = new CliSessionManager({
      rootDir: join(rootDir, "cli-sessions"),
    });
    await expect(
      manager.create({ agent: "unknown" as LocalCliAgent, cwd: workspace }),
    ).rejects.toThrow(/agent|Unsupported/i);
    await expect(
      manager.create({ agent: "claude", cwd: "relative/path" }),
    ).rejects.toThrow(/绝对路径/);
    await expect(
      manager.create({ agent: "claude", cwd: homedir() }),
    ).rejects.toThrow(/主目录/);
    await expect(
      manager.create({ agent: "claude", cwd: workspace, model: "bad\nmodel" }),
    ).rejects.toThrow(/model/i);
    const file = join(rootDir, "file.txt");
    await writeFile(file, "x");
    await expect(
      manager.create({ agent: "claude", cwd: file }),
    ).rejects.toThrow(/目录/);

    const created = await manager.create({ agent: "claude", cwd: workspace });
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
  });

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
      rootDir: join(rootDir, "cli-sessions"),
      command: [process.execPath, "-e", source, "--"],
    });
    const created = await manager.create({ agent: "codex", cwd: workspace });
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
