import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapters, runCli, type CliProvider } from "../src/main/cli-adapters";
import { MagpieDiscovery } from "../src/main/magpie-discovery";

// 默认仅让真实 CLI 访问回环测试服务。--live 使用本机原生配置，会调用模型并可能计费。
// --magpie 走 Magpie 链路（provider 注入 + 同目录模型校验），需要 --model 且可能计费。
// --model=<id> 显式指定模型，覆盖原生配置里的默认模型。
const magpieMode = process.argv.includes("--magpie");
const live = process.argv.includes("--live") || magpieMode;
const argv = process.argv.slice(2);
const model =
  argv.find((arg) => arg.startsWith("--model="))?.slice("--model=".length) ??
  (argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : undefined);
const root = mkdtempSync(join(tmpdir(), "cli-smoke-"));
const cwd = join(root, "repo");
execFileSync("git", ["init", "--quiet", cwd]);
const marker = randomBytes(6).toString("hex");
const first = `Remember this code: ${marker}. Only reply OK. Do not use tools.`;
const second =
  "Only reply with the code from my first message. Do not use tools.";

// 只根据当前请求里的对话作答。若 CLI 遗失历史，第二轮无法得到口令。
const server = createServer(async (req, res) => {
  if (
    req.method !== "POST" ||
    !req.url?.match(/\/(messages|responses)(\?|$)/)
  ) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const part of req) body += part;
  const request = JSON.parse(body);
  const conversation = JSON.stringify(request.messages ?? request.input ?? []);
  const code = conversation.match(/Remember this code: ([a-f0-9]+)/)?.[1];
  const reply = conversation.includes(second) ? (code ?? "NO_HISTORY") : "OK";
  const send = (type: string, fields: object) =>
    res.write(
      `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`,
    );
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const usage = { input_tokens: 12, output_tokens: 3 };
  if (request.messages) {
    send("message_start", {
      message: {
        type: "message",
        id: "msg_local",
        role: "assistant",
        model: request.model,
        content: [],
        usage,
        stop_reason: null,
      },
    });
    send("content_block_start", {
      index: 0,
      content_block: { type: "text", text: "" },
    });
    send("content_block_delta", {
      index: 0,
      delta: { type: "text_delta", text: reply },
    });
    send("content_block_stop", { index: 0 });
    send("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage,
    });
    send("message_stop", {});
  } else {
    const item = {
      id: "msg_local",
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: reply, annotations: [] }],
    };
    send("response.created", {
      response: { id: "resp_local", status: "in_progress", output: [] },
    });
    send("response.output_item.added", {
      output_index: 0,
      item: { ...item, content: [] },
    });
    send("response.output_text.delta", {
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      delta: reply,
    });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", {
      response: {
        id: "resp_local",
        status: "completed",
        output: [item],
        usage: { ...usage, total_tokens: 15 },
      },
    });
  }
  res.end();
});

async function main() {
  let env: NodeJS.ProcessEnv | undefined;
  let provider: CliProvider | undefined;
  if (magpieMode) {
    if (!model) {
      throw new Error("--magpie 需要 --model=<Magpie 当前目录中的完整模型 ID>");
    }
    const discovery = new MagpieDiscovery();
    const resolved = await discovery.requireModel(model);
    provider = { kind: "magpie", origin: resolved.origin };
  }
  if (!live) {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    const codexHome = join(root, "codex");
    mkdirSync(codexHome);
    writeFileSync(
      join(codexHome, "config.toml"),
      `model = "gpt-5"
model_provider = "local_fixture"
[model_providers.local_fixture]
name = "Local fixture"
base_url = "${base}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`,
    );
    env = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      COMSPEC: process.env.COMSPEC,
      TEMP: root,
      TMP: root,
      HOME: root,
      USERPROFILE: root,
      APPDATA: root,
      LOCALAPPDATA: root,
      CLAUDE_CONFIG_DIR: join(root, "claude"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ANTHROPIC_BASE_URL: base,
      ANTHROPIC_API_KEY: "local-fixture",
      CODEX_HOME: codexHome,
      HTTP_PROXY: "http://127.0.0.1:1",
      HTTPS_PROXY: "http://127.0.0.1:1",
      NO_PROXY: "127.0.0.1",
    };
  }
  for (const agent of ["claude", "codex"] as const) {
    let sessionId: string | undefined;
    try {
      const interrupt = "Wait for cancellation.";
      const startedAt = Date.now();
      for (const prompt of live
        ? [first, second]
        : [first, interrupt, second]) {
        const controller = new AbortController();
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(live ? 150000 : 60000),
        ]);
        let answer = "";
        let last = "";
        console.log(
          magpieMode ? "magpie" : live ? "live" : "loopback",
          agent,
          model ? `model=${model}` : "model=native",
          ...adapters[agent].args(
            sessionId,
            model,
            provider ? { provider } : undefined,
          ),
        );
        for await (const event of runCli(agent, {
          cwd,
          ...(provider ? { provider } : { env }),
          sessionId,
          model,
          prompt,
          signal,
        })) {
          last = event.type;
          if (event.type === "session") {
            sessionId = event.sessionId;
            if (prompt === interrupt) controller.abort();
          }
          if (event.type === "content_delta") answer += event.delta;
          console.log(event.type === "error" ? event : event.type);
        }
        if (prompt === interrupt) {
          assert(controller.signal.aborted);
          assert.equal(last, "stopped");
          continue;
        }
        assert.equal(last, "done");
        assert(sessionId);
        if (live) {
          assert(
            prompt === first
              ? /^OK[.!]?$/i.test(answer.trim())
              : answer.includes(marker),
            "Unexpected answer or missing history",
          );
        } else {
          assert(
            answer.trim() === (prompt === first ? "OK" : marker),
            "Unexpected answer or missing history",
          );
        }
        console.log(
          agent,
          prompt === first ? "OK" : "history matched",
          `${Date.now() - startedAt}ms`,
          sessionId,
        );
      }
    } catch (error) {
      console.error(agent, error);
      process.exitCode = 1;
    }
  }
}
main().finally(() => server.close());
