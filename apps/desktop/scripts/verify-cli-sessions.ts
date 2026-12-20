/**
 * 本地 CLI 会话内核最小可运行验证：
 * 经真实的 Claude Code / Codex 子进程（默认连回环测试模型服务；
 * --live 使用本机 Magpie 当前目录里的 --model，经 Magpie 链路调用）
 * 驱动 CliSessionManager，验证新建会话、首轮落 JSONL、原生 UUID 绑定与续聊。
 *
 * 用法：
 *   pnpm -C apps/desktop exec tsx scripts/verify-cli-sessions.ts
 *   pnpm -C apps/desktop exec tsx scripts/verify-cli-sessions.ts --live --model <完整模型 ID>
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliSessionManager } from "../src/main/cli-sessions/manager";
import {
  MagpieDiscovery,
  type MagpieCatalogProvider,
} from "../src/main/magpie-discovery";

const live = process.argv.includes("--live");
const argv = process.argv.slice(2);
const model =
  argv.find((arg) => arg.startsWith("--model="))?.slice("--model=".length) ??
  (argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : undefined);
const root = mkdtempSync(join(tmpdir(), "cli-sessions-smoke-"));
const cwd = join(root, "repo");
mkdirSync(cwd, { recursive: true });
execFileSync("git", ["init", "--quiet", cwd]);
const marker = randomBytes(6).toString("hex");
const first = `Remember this code: ${marker}. Only reply OK. Do not use tools.`;
const second =
  "Only reply with the code from my first message. Do not use tools.";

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

function turnText(
  events: Array<{ type: string; payload: Record<string, unknown> }>,
): string {
  return events
    .filter((event) => event.type === "content_delta")
    .map((event) => String(event.payload.delta ?? ""))
    .join("");
}

async function main() {
  let env: NodeJS.ProcessEnv | undefined;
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

  let magpie: MagpieCatalogProvider;
  let selectedModel: string;
  if (live) {
    if (!model) {
      throw new Error("--live 需要 --model=<Magpie 当前目录中的完整模型 ID>");
    }
    magpie = new MagpieDiscovery();
    const catalog = await magpie.getCatalog();
    assert.equal(catalog.status.state, "ready", catalog.status.message);
    selectedModel = (await magpie.requireModel(model)).row.id;
  } else {
    const fixtureOrigin =
      (server.address() as { port: number } | null)?.port !== undefined
        ? `http://127.0.0.1:${(server.address() as { port: number }).port}`
        : undefined;
    assert(fixtureOrigin);
    const fixtureModel = {
      id: "fixture/model",
      displayName: "Fixture Model",
      vendor: "fixture",
      contextLength: 200_000,
      maxOutputTokens: 8_192,
      capabilities: { tools: true, reasoning: true, vision: false },
      reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
      nativeEndpoints: ["/v1/chat/completions"],
      pricing: null,
    };
    magpie = {
      getCatalog: async () => ({
        status: {
          origin: fixtureOrigin,
          state: "ready",
          version: "fixture",
          message: "fixture",
        },
        models: [fixtureModel],
      }),
      requireModel: async () => ({
        origin: fixtureOrigin,
        row: fixtureModel,
        status: {
          origin: fixtureOrigin,
          state: "ready",
          version: "fixture",
          message: "fixture",
        },
      }),
    };
    selectedModel = fixtureModel.id;
  }

  for (const agent of ["claude", "codex"] as const) {
    const storeRoot = join(root, `sessions-${agent}`);
    const manager = new CliSessionManager({ rootDir: storeRoot, env, magpie });
    const report = manager.capabilities();
    assert.equal(report.agents[agent].resume, true);
    assert.equal(report.interaction.interact, false);
    assert(report.interaction.fallback.length > 0);

    const created = await manager.create({
      agent,
      cwd,
      model: selectedModel,
    });
    const sessionId = created.session.id;
    console.log(
      live ? "live" : "loopback",
      agent,
      `model=${selectedModel}`,
      `session=${sessionId}`,
    );

    await manager.send(sessionId, first);
    await manager.idle(sessionId);
    const afterFirst = await manager.detail(sessionId);
    assert.equal(afterFirst.session.turnCount, 1);
    assert.equal(afterFirst.session.lastStatus, "completed");
    assert(afterFirst.session.nativeSessionId, "native session id missing");
    assert.equal(
      afterFirst.events.at(-1)?.type,
      "message_end",
      "first turn should end with message_end",
    );
    assert.equal(
      afterFirst.events[0]?.type,
      "message_start",
      "first turn should start with message_start",
    );
    const firstEvents = afterFirst.events.slice(
      0,
      afterFirst.events.findIndex((event) => event.type === "message_end") + 1,
    );
    const firstAnswer = turnText(firstEvents);
    assert.match(firstAnswer.trim(), live ? /^OK[.!]?$/i : /^OK$/);

    await manager.send(sessionId, second);
    await manager.idle(sessionId);
    const afterSecond = await manager.detail(sessionId);
    assert.equal(afterSecond.session.turnCount, 2);
    assert.equal(afterSecond.session.lastStatus, "completed");
    assert.equal(afterSecond.session.nativeSessionId, afterFirst.session.nativeSessionId);
    const starts = afterSecond.events.filter(
      (event) => event.type === "message_start",
    );
    assert.equal(starts.length, 2, "expected two turn starts");
    const secondStartIndex = afterSecond.events.indexOf(starts[1]);
    const secondAnswer = turnText(afterSecond.events.slice(secondStartIndex));
    assert(
      secondAnswer.includes(marker),
      "resumed turn missing first-turn history",
    );
    assert.deepEqual(
      afterSecond.events.map((event) => event.seq),
      afterSecond.events.map((_, index) => index + 1),
      "event seq should be contiguous",
    );

    const jsonlPath = join(storeRoot, "events", `${sessionId}.jsonl`);
    const lines = readFileSync(jsonlPath, "utf-8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.deepEqual(lines, afterSecond.events, "JSONL should match detail events");

    console.log(
      JSON.stringify({
        agent,
        sessionId,
        nativeSessionId: afterSecond.session.nativeSessionId,
        turns: afterSecond.session.turnCount,
        events: afterSecond.events.length,
        answer: firstAnswer.trim(),
        resumed: true,
        jsonl: jsonlPath,
      }),
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => server.close());
