import { describe, expect, it } from "vitest";
import { type CliEvent, adapters, runCli } from "../cli-adapters";

const id = "11111111-1111-4111-8111-111111111111";
const init = { type: "thread.started", thread_id: id };
const done = {
  type: "turn.completed",
  usage: { input_tokens: 7, output_tokens: 2 },
};
const message = {
  type: "item.completed",
  item: { type: "agent_message", text: "收到" },
};

// 启动真实子进程读 stdin，逐行输出协议帧，不依赖本机账号。
function replay(agent: keyof typeof adapters, frames: unknown[], exit = 0) {
  const output = frames.map((f) => JSON.stringify(f)).join("\r\n");
  const source = `let text=''; process.stdin.setEncoding('utf8');
    process.stdin.on('data',chunk=>text+=chunk).on('end',()=>{
      if(text!=='--中文 & | ' || process.argv.includes(text)) process.exit(9);
      process.stdout.write(${JSON.stringify(output)}); process.exitCode=${exit};
    });`;
  return collect(
    runCli(agent, {
      cwd: process.cwd(),
      prompt: "--中文 & | ",
      command: [process.execPath, "-e", source, "--"],
    }),
  );
}

async function collect(stream: AsyncIterable<CliEvent>) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("本地 CLI 单轮", () => {
  it("Claude 增量、完整消息和 result 只显示一次正文", async () => {
    const events = await replay("claude", [
      { type: "system", subtype: "init", session_id: id },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "收到" },
        },
      },
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "收到" }] },
      },
      {
        type: "result",
        subtype: "success",
        result: "收到",
        is_error: false,
        usage: done.usage,
      },
    ]);
    expect(events).toEqual([
      { type: "session", sessionId: id },
      { type: "content_delta", delta: "收到" },
      { type: "usage", ...done.usage },
      { type: "done" },
    ]);
  });

  it("Codex 按消息输出，保留工具关联，忽略未知扩展帧", async () => {
    const tool = { id: "cmd-1", type: "command_execution", command: "secret" };
    const events = await replay("codex", [
      init,
      { type: "future" },
      { type: "item.started", item: tool },
      { type: "item.completed", item: { ...tool, status: "completed" } },
      message,
      done,
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "session",
      "tool_use_start",
      "tool_use_end",
      "content_delta",
      "usage",
      "done",
    ]);
    expect(events[2]).toMatchObject({
      tool_call_id: "cmd-1",
      status: "success",
    });
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it.each(["claude", "codex"] as const)("%s 只恢复指定会话", async (agent) => {
    expect(adapters[agent].args(id)).toContain(id);
    expect(adapters[agent].capabilities.resume).toBe(true);
    expect(adapters[agent].capabilities.rewind).toBe(false);
    await expect(
      collect(
        runCli(agent, {
          prompt: "hi",
          cwd: process.cwd(),
          sessionId: "--last",
        }),
      ),
    ).rejects.toThrow(/session/i);
  });

  it.each(["claude", "codex"] as const)(
    "%s 可以显式指定模型（含恢复）",
    (agent) => {
      const model = "691/deepseek/deepseek-v4.1-flash-1214-free";
      const args = adapters[agent].args(id, model);
      expect(args).toContain(id);
      const index = args.indexOf(agent === "claude" ? "--model" : "-m");
      expect(args.slice(index, index + 2)).toEqual([
        agent === "claude" ? "--model" : "-m",
        model,
      ]);
    },
  );

  it("fork / effort 参数映射到两家 CLI，原生 fork 必须返回新会话 ID", async () => {
    const model = "691/deepseek/deepseek-v4.1-flash-1214-free";
    expect(adapters.claude.capabilities.fork).toBe(true);
    expect(adapters.codex.capabilities.fork).toBe(true);
    const claudeArgs = adapters.claude.args(id, model, {
      fork: true,
      effort: "high",
    });
    expect(claudeArgs.slice(claudeArgs.indexOf("--resume"))).toEqual([
      "--resume",
      id,
      "--fork-session",
    ]);
    expect(claudeArgs[claudeArgs.indexOf("--effort") + 1]).toBe("high");
    const codexArgs = adapters.codex.args(id, model, {
      fork: true,
      effort: "medium",
    });
    expect(codexArgs.slice(0, 3)).toEqual(["exec", "fork", "--json"]);
    expect(codexArgs).toContain(id);
    expect(codexArgs).not.toContain("resume");
    expect(codexArgs).not.toContain("--sandbox");
    expect(codexArgs).toContain("model_reasoning_effort=medium");
    expect(codexArgs.at(-1)).toBe("-");

    const forkId = "55555555-5555-4555-8555-555555555555";
    const source = `console.log('${JSON.stringify({ type: "thread.started", thread_id: forkId })}'); console.log('${JSON.stringify(done)}')`;
    const events = await collect(
      runCli("codex", {
        cwd: process.cwd(),
        prompt: "hi",
        sessionId: id,
        forkSession: true,
        command: [process.execPath, "-e", source, "--"],
      }),
    );
    expect(events[0]).toEqual({ type: "session", sessionId: forkId });
    expect(events.at(-1)).toEqual({ type: "done" });

    const sameSource = `console.log('${JSON.stringify(init)}'); console.log('${JSON.stringify(done)}')`;
    const same = await collect(
      runCli("codex", {
        cwd: process.cwd(),
        prompt: "hi",
        sessionId: id,
        forkSession: true,
        command: [process.execPath, "-e", sameSource, "--"],
      }),
    );
    expect(same.at(-1)).toEqual({ type: "error", code: "protocol" });
  });

  it("拒绝异常的模型名", async () => {
    await expect(
      collect(
        runCli("codex", {
          cwd: process.cwd(),
          prompt: "hi",
          model: "bad\nmodel",
          command: [process.execPath, "-e", "", "--"],
        }),
      ),
    ).rejects.toThrow(/model/i);
    await expect(
      collect(
        runCli("codex", {
          cwd: process.cwd(),
          prompt: "hi",
          effort: "extreme",
          command: [process.execPath, "-e", "", "--"],
        }),
      ),
    ).rejects.toThrow(/effort/i);
  });

  it.each([
    { frames: [init, message], exit: 0 },
    { frames: [init, message, done], exit: 1 },
    {
      frames: [init, { type: "turn.failed", error: { message: "secret" } }],
      exit: 0,
    },
    { frames: [done], exit: 0 },
  ])("截断、失败或非零退出不能正常结束 %#", async ({ frames, exit }) => {
    const events = await replay("codex", frames, exit);
    expect(events.at(-1)?.type).toBe("error");
    expect(events.some((e) => e.type === "done")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("Claude is_error 不误报完成", async () => {
    const events = await replay("claude", [
      { type: "system", subtype: "init", session_id: id },
      { type: "result", subtype: "success", is_error: true },
    ]);
    expect(events.at(-1)?.type).toBe("error");
  });

  it("会话身份确认之前不能显示正文", async () => {
    expect(await replay("codex", [message, init, done])).toEqual([
      { type: "error", code: "protocol" },
    ]);
  });

  it("损坏的 JSON 不会泄漏原始内容", async () => {
    const events = await collect(
      runCli("claude", {
        cwd: process.cwd(),
        prompt: "hi",
        command: [process.execPath, "-e", "console.log('{secret')", "--"],
      }),
    );
    expect(events).toEqual([{ type: "error", code: "protocol" }]);
  });

  it("找不到程序时报告启动失败", async () => {
    const events = await collect(
      runCli("codex", {
        cwd: process.cwd(),
        prompt: "hi",
        command: ["missing-agent-445b125a"],
      }),
    );
    expect(events).toEqual([{ type: "error", code: "spawn" }]);
  });

  it("恢复时拒绝其他会话的内容", async () => {
    const source = `console.log('${JSON.stringify(init)}'); console.log('${JSON.stringify(message)}')`;
    const events = await collect(
      runCli("codex", {
        cwd: process.cwd(),
        prompt: "hi",
        sessionId: "22222222-2222-4222-8222-222222222222",
        command: [process.execPath, "-e", source, "--"],
      }),
    );
    expect(events).toEqual([{ type: "error", code: "protocol" }]);
  });

  it("输出管道关闭后仍可中断尚未退出的 CLI", async () => {
    const source = `console.log('${JSON.stringify(init)}'); console.log('${JSON.stringify(done)}'); process.stdout.end(); setTimeout(()=>process.exit(0), 5000)`;
    const controller = new AbortController();
    const events = [];
    for await (const event of runCli("codex", {
      cwd: process.cwd(),
      prompt: "hi",
      signal: controller.signal,
      command: [process.execPath, "-e", source, "--"],
    })) {
      events.push(event.type);
      if (event.type === "usage") setTimeout(() => controller.abort(), 100);
    }
    expect(events).toEqual(["session", "usage", "stopped"]);
  }, 4500);

  it("收到首帧即可终止仍在运行的进程", async () => {
    const controller = new AbortController();
    const source = `console.log('${JSON.stringify(init)}'); setInterval(()=>{},1000)`;
    const events = [];
    for await (const event of runCli("codex", {
      cwd: process.cwd(),
      prompt: "hi",
      signal: controller.signal,
      command: [process.execPath, "-e", source, "--"],
    })) {
      events.push(event.type);
      controller.abort();
    }
    expect(events).toEqual(["session", "stopped"]);
  }, 10000);
});
