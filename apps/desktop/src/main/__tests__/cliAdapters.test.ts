import { describe, expect, it } from "vitest";
import { type CliEvent, adapters, runCli } from "../cli-adapters";
import { MAGPIE_APPLICATION_KEY } from "../magpie-discovery";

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
          effort: "extreme!",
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

describe("Magpie 模型链路（provider 注入与凭据隔离）", () => {
  const origin = "http://127.0.0.1:3425";
  const provider = { kind: "magpie" as const, origin };
  const model = "691/deepseek/deepseek-v4.1-flash-1214-free";

  it("Claude 用内联 --settings 覆盖用户 settings env，小模型 env 指向所选模型", () => {
    const args = adapters.claude.args(id, `${model}[1m]`, {
      provider,
      effort: "max",
      fork: true,
    });
    const index = args.indexOf("--settings");
    expect(index).toBeGreaterThan(-1);
    const settings = JSON.parse(args[index + 1]);
    expect(settings).toEqual({
      env: {
        ANTHROPIC_BASE_URL: origin,
        ANTHROPIC_AUTH_TOKEN: MAGPIE_APPLICATION_KEY,
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_MODEL: model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
        ANTHROPIC_SMALL_FAST_MODEL: model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      },
    });
    expect(args[args.indexOf("--model") + 1]).toBe(`${model}[1m]`);
    expect(args[args.indexOf("--effort") + 1]).toBe("max");
    expect(args.slice(args.indexOf("--resume"))).toEqual([
      "--resume",
      id,
      "--fork-session",
    ]);
    const plain = adapters.claude.args(id, model);
    expect(plain).not.toContain("--settings");
  });

  it.each([false, true])(
    "Codex 普通/恢复与 fork 路径都注入 magpie provider（fork=%s）",
    (fork) => {
      const args = adapters.codex.args(id, model, {
        provider,
        fork,
        effort: "ultra",
      });
      const pairs: Array<[string, string]> = [];
      for (let i = 0; i < args.length - 1; i += 1) {
        if (args[i] === "-c") pairs.push([args[i], args[i + 1]]);
      }
      const values = pairs.map(([, value]) => value);
      expect(values).toContain('model_provider="magpie"');
      expect(values).toContain('model_providers.magpie.name="Magpie"');
      expect(values).toContain(
        'model_providers.magpie.base_url="http://127.0.0.1:3425/v1"',
      );
      expect(values).toContain('model_providers.magpie.wire_api="responses"');
      expect(values).toContain(
        `model_providers.magpie.experimental_bearer_token="${MAGPIE_APPLICATION_KEY}"`,
      );
      expect(values).toContain("model_reasoning_effort=ultra");
      expect(args).toContain(id);
      expect(args.at(-1)).toBe("-");
      const plain = adapters.codex.args(id, model);
      expect(plain).not.toContain("-c");
    },
  );

  it("Magpie 模式只继承配置目录，清掉旧 ANTHROPIC_* / OPENAI_* / CODEX_API_KEY", async () => {
    const saved = {
      apiKey: process.env.ANTHROPIC_API_KEY,
      authToken: process.env.ANTHROPIC_AUTH_TOKEN,
      baseUrl: process.env.ANTHROPIC_BASE_URL,
      claudeModel: process.env.ANTHROPIC_MODEL,
      openaiKey: process.env.OPENAI_API_KEY,
      openaiBase: process.env.OPENAI_BASE_URL,
      codexKey: process.env.CODEX_API_KEY,
      claudeDir: process.env.CLAUDE_CONFIG_DIR,
      codexHome: process.env.CODEX_HOME,
    };
    process.env.ANTHROPIC_API_KEY = "old-anthropic-key";
    process.env.ANTHROPIC_AUTH_TOKEN = "old-token";
    process.env.ANTHROPIC_BASE_URL = "https://old.example";
    process.env.ANTHROPIC_MODEL = "old-model";
    process.env.OPENAI_API_KEY = "old-openai-key";
    process.env.OPENAI_BASE_URL = "https://old.openai.example";
    process.env.CODEX_API_KEY = "old-codex-key";
    process.env.CLAUDE_CONFIG_DIR = "C:/claude-config-test";
    process.env.CODEX_HOME = "C:/codex-home-test";
    try {
      const claudeSource = `console.log(JSON.stringify({type:'system',subtype:'init',session_id:'${id}'}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:JSON.stringify({env:{API_KEY:process.env.ANTHROPIC_API_KEY??null,AUTH:process.env.ANTHROPIC_AUTH_TOKEN??null,BASE:process.env.ANTHROPIC_BASE_URL??null,MODEL:process.env.ANTHROPIC_MODEL??null,OPENAI:process.env.OPENAI_API_KEY??null,CODEX:process.env.CODEX_API_KEY??null,DIR:process.env.CLAUDE_CONFIG_DIR??null}})}]}}));console.log(JSON.stringify({type:'result',subtype:'success',usage:{input_tokens:1,output_tokens:1}}));`;
      const claudeEvents = await collect(
        runCli("claude", {
          cwd: process.cwd(),
          prompt: "hi",
          model: `${model}[1m]`,
          provider,
          command: [process.execPath, "-e", claudeSource, "--"],
        }),
      );
      expect(claudeEvents.at(-1)).toEqual({ type: "done" });
      const claudeText = claudeEvents.find(
        (event) => event.type === "content_delta",
      );
      expect(claudeText?.type).toBe("content_delta");
      if (claudeText?.type === "content_delta") {
        expect(JSON.parse(claudeText.delta)).toEqual({
          env: {
            API_KEY: null,
            AUTH: MAGPIE_APPLICATION_KEY,
            BASE: origin,
            MODEL: null,
            OPENAI: null,
            CODEX: null,
            DIR: "C:/claude-config-test",
          },
        });
      }

      const codexSource = `console.log(JSON.stringify({type:'thread.started',thread_id:'${id}'}));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({env:{API_KEY:process.env.OPENAI_API_KEY??null,OPENAI_BASE:process.env.OPENAI_BASE_URL??null,CODEX:process.env.CODEX_API_KEY??null,ANTHROPIC:process.env.ANTHROPIC_API_KEY??null,HOME:process.env.CODEX_HOME??null},argv:process.argv.slice(2)})}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));`;
      const codexEvents = await collect(
        runCli("codex", {
          cwd: process.cwd(),
          prompt: "hi",
          model,
          provider,
          command: [process.execPath, "-e", codexSource, "--"],
        }),
      );
      expect(codexEvents.at(-1)).toEqual({ type: "done" });
      const codexText = codexEvents.find(
        (event) => event.type === "content_delta",
      );
      if (codexText?.type === "content_delta") {
        const parsed = JSON.parse(codexText.delta);
        expect(parsed.env).toEqual({
          API_KEY: null,
          OPENAI_BASE: null,
          CODEX: null,
          ANTHROPIC: null,
          HOME: "C:/codex-home-test",
        });
        expect(parsed.argv).toContain('model_provider="magpie"');
      } else {
        throw new Error("missing codex content");
      }

      // 非 Magpie 模式维持既有透传（脚本/原生模式兼容）。
      const plainSource = `console.log(JSON.stringify({type:'thread.started',thread_id:'${id}'}));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({key:process.env.OPENAI_API_KEY??null})}}));console.log(JSON.stringify({type:'turn.completed'}));`;
      const plainEvents = await collect(
        runCli("codex", {
          cwd: process.cwd(),
          prompt: "hi",
          command: [process.execPath, "-e", plainSource, "--"],
        }),
      );
      const plainText = plainEvents.find(
        (event) => event.type === "content_delta",
      );
      expect(
        plainText?.type === "content_delta"
          ? JSON.parse(plainText.delta)
          : null,
      ).toEqual({ key: "old-openai-key" });
    } finally {
      const restore: Record<string, string | undefined> = {
        ANTHROPIC_API_KEY: saved.apiKey,
        ANTHROPIC_AUTH_TOKEN: saved.authToken,
        ANTHROPIC_BASE_URL: saved.baseUrl,
        ANTHROPIC_MODEL: saved.claudeModel,
        OPENAI_API_KEY: saved.openaiKey,
        OPENAI_BASE_URL: saved.openaiBase,
        CODEX_API_KEY: saved.codexKey,
        CLAUDE_CONFIG_DIR: saved.claudeDir,
        CODEX_HOME: saved.codexHome,
      };
      for (const [key, value] of Object.entries(restore)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 20000);

  it("接受目录档位 ultra，拒绝错误语法与对 Codex 的 [1m] 装饰", async () => {
    const okSource = `console.log('${JSON.stringify(init)}');console.log('${JSON.stringify(done)}')`;
    const ok = await collect(
      runCli("codex", {
        cwd: process.cwd(),
        prompt: "hi",
        model,
        effort: "ultra",
        command: [process.execPath, "-e", okSource, "--"],
      }),
    );
    expect(ok.at(-1)).toEqual({ type: "done" });
    await expect(
      collect(
        runCli("claude", {
          cwd: process.cwd(),
          prompt: "hi",
          model: " lead",
          command: [process.execPath, "-e", "", "--"],
        }),
      ),
    ).rejects.toThrow(/model/i);
  });
});
