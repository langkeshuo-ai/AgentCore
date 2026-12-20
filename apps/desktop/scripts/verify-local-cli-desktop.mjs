// 桌面端本地 CLI 会话实测：用 Playwright 启动真实构建产物（out/main/index.js + out/preload），
// 在一次性 profile 里进入离线壳（本地后端不可达，预置 local-store 缓存），通过真实 UI 新建
// Claude Code / Codex 会话、发送、流式查看、续聊，并校验主进程落盘 JSONL 与原生会话 UUID。
//
// 用法：
//   pnpm -C apps/desktop build
//   node apps/desktop/scripts/verify-local-cli-desktop.mjs --agent=claude --model=<id>
//   node apps/desktop/scripts/verify-local-cli-desktop.mjs --agent=both --stop
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(desktop, "package.json"));
const { _electron } = require("playwright");

const argv = process.argv.slice(2);
const argValue = (name, fallback) =>
  argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ??
  fallback;
const agentArg = argValue("agent", "claude");
const model = argValue("model", "691/deepseek/deepseek-v4.1-flash-1214-free");
const checkStop = argv.includes("--stop");
const evidence =
  argValue("evidence", null) ??
  mkdtempSync(join(tmpdir(), "agentcore-local-cli-desktop-"));
mkdirSync(evidence, { recursive: true });
const runRoot = mkdtempSync(join(evidence, "profile-"));
const appData = join(runRoot, "appData");
const userData = join(runRoot, "userData");
const workspace = join(runRoot, "workspace");
for (const dir of [appData, userData, workspace]) mkdirSync(dir, { recursive: true });
execFileSync("git", ["init", "--quiet", workspace]);

// 预置离线壳缓存与已授权工作区；工作区必须已在 fs-roots.json 里授权。
mkdirSync(join(userData, "local-store"), { recursive: true });
writeFileSync(
  join(userData, "local-store", "meta.json"),
  JSON.stringify({
    version: 1,
    user: {
      id: "local-qa-user",
      username: "local-qa-user",
      displayName: "Local QA",
      email: null,
      emailVerifiedAt: null,
      role: "user",
      avatarUrl: null,
    },
    conversations: [],
    folders: [],
    workspaces: [],
    totalBytes: 0,
  }),
);
writeFileSync(
  join(userData, "fs-roots.json"),
  JSON.stringify([{ id: "qa-root", name: "qa-workspace", absPath: workspace }]),
);

const bootstrap = join(runRoot, "bootstrap.cjs");
writeFileSync(
  bootstrap,
  `const { app, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
app.setPath('appData', ${JSON.stringify(appData)});
app.setPath('userData', ${JSON.stringify(userData)});
for (const name of ['sessionData', 'logs', 'documents']) {
  const target = path.join(${JSON.stringify(runRoot)}, name);
  fs.mkdirSync(target, { recursive: true });
  app.setPath(name, target);
}
app.setAppPath(${JSON.stringify(desktop)});
function guard(ses) {
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) => {
    const host = new URL(details.url).hostname;
    callback({ cancel: !['127.0.0.1', 'localhost', '[::1]'].includes(host) });
  });
}
app.on('session-created', guard);
app.whenReady().then(() => guard(session.defaultSession));
try {
  require(${JSON.stringify(join(desktop, "out/main/index.js"))});
} catch (error) {
  console.error('LOCAL_CLI_MAIN_LOAD_FAILED', error.stack);
  app.exit(1);
}
`,
);

const result = {
  passed: false,
  model,
  evidence,
  profile: runRoot,
  workspace,
  sessions: [],
  page_errors: [],
};
let app;
let page;

const firstPrompt = "请只回复这句话，不要解释，不要使用任何工具：本地 CLI 会话已连通。";
const secondPrompt =
  "你上一条回复了什么？请只原样复述那句话，不要解释，不要使用任何工具。";

async function createSession(agent) {
  await page.getByRole("button", { name: "新建会话" }).click();
  await page.getByLabel("CLI 类型").selectOption(agent);
  await page.waitForFunction(() => {
    const el = document.querySelector('select[aria-label="工作区"]');
    return el && el.value && el.value.length > 0;
  });
  await page.waitForFunction(
    (target) => {
      const el = document.querySelector('[data-testid="local-cli-model"]');
      return (
        el &&
        !el.disabled &&
        [...el.options].some((option) => option.value === target)
      );
    },
    model,
  );
  await page.getByTestId("local-cli-model").selectOption(model);
  const previousId =
    new URL(page.url()).hash.match(/\/local-cli\/([0-9a-f-]{36})/)?.[1] ?? "";
  await page.getByRole("button", { name: "创建会话" }).click();
  await page.waitForFunction(
    (prev) => {
      const match = window.location.hash.match(/#\/local-cli\/([0-9a-f-]{36})/);
      return Boolean(match && match[1] && match[1] !== prev);
    },
    previousId,
    { timeout: 60_000 },
  );
  await page.getByLabel("消息").waitFor();
  const sessionId = new URL(page.url()).hash.split("/").pop();
  assert(sessionId, "session id missing from URL");
  return sessionId;
}

async function sendAndWait(turnCount, prompt, timeout = 240_000) {
  const turns = page.getByTestId("local-cli-turn");
  await page.getByLabel("消息").fill(prompt);
  await page.getByRole("button", { name: "发送" }).click();
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll('[data-testid="local-cli-turn"]').length >= count,
    turnCount,
    { timeout },
  );
  const turn = turns.nth(turnCount - 1);
  const statusEl = turn.getByTestId("local-cli-turn-status");
  await statusEl.filter({ hasText: /已完成|失败|已停止/ }).waitFor({ timeout });
  const status = ((await statusEl.textContent()) ?? "").trim();
  const content = (
    (await turn
      .getByTestId("local-cli-turn-content")
      .textContent({ timeout: 5_000 })
      .catch(() => "")) ?? ""
  ).trim();
  return { status, content };
}

async function verifyAgent(agent) {
  console.log(`STEP create ${agent} session`);
  const sessionId = await createSession(agent);
  const fallbackVisible = await page
    .getByTestId("local-cli-interact-fallback")
    .isVisible()
    .catch(() => false);
  assert(fallbackVisible, "interact fallback note should be visible");

  console.log(`STEP ${agent} first live turn`);
  const first = await sendAndWait(1, firstPrompt);
  console.log(`STEP ${agent} first turn -> ${first.status} (${first.content.slice(0, 60)})`);
  assert.equal(first.status, "已完成", `first turn status: ${first.status}`);
  assert(first.content.length > 0, "first turn content is empty");

  console.log(`STEP ${agent} second live turn (resume)`);
  const second = await sendAndWait(2, secondPrompt);
  console.log(`STEP ${agent} second turn -> ${second.status} (${second.content.slice(0, 60)})`);
  assert.equal(second.status, "已完成", `second turn status: ${second.status}`);
  assert(second.content.length > 0, "second turn content is empty");
  const nativeLabelVisible = await page
    .getByText(/原生会话 [0-9a-f]{8}…/)
    .isVisible()
    .catch(() => false);
  assert(nativeLabelVisible, "native session label not visible after first turn");

  const index = JSON.parse(
    readFileSync(join(userData, "cli-sessions", "index.json"), "utf-8"),
  );
  const meta = index.sessions.find((row) => row.id === sessionId);
  assert(meta, "session missing from cli-sessions/index.json");
  assert.equal(meta.agent, agent);
  assert(meta.nativeSessionId, "nativeSessionId not bound");
  assert.equal(meta.turnCount, 2, `turnCount=${meta.turnCount}`);
  assert.equal(meta.lastStatus, "completed");

  const jsonlPath = join(
    userData,
    "cli-sessions",
    "events",
    `${sessionId}.jsonl`,
  );
  assert(existsSync(jsonlPath), "JSONL file missing");
  const records = readFileSync(jsonlPath, "utf-8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert(
    records.every((record, index) => record.seq === index + 1),
    "JSONL seq is not contiguous",
  );
  assert(
    records.every((record) => record.session_id === sessionId),
    "JSONL session_id mismatch",
  );
  const starts = records.filter((record) => record.type === "message_start");
  const ends = records.filter((record) => record.type === "message_end");
  assert.equal(starts.length, 2, "expected 2 message_start records");
  assert.equal(ends.length, 2, "expected 2 message_end records");
  assert(ends.every((record) => record.payload.finish_reason === "end_turn"));
  assert(
    records.some((record) => record.type === "content_delta"),
    "expected streamed content_delta records",
  );

  const entry = {
    agent,
    sessionId,
    nativeSessionId: meta.nativeSessionId,
    nativeLabelVisible,
    fallbackVisible,
    turnCount: meta.turnCount,
    first: first.content,
    second: second.content,
    jsonlPath,
    recordTypes: records.map((record) => record.type),
    seq: records.map((record) => record.seq),
  };
  result.sessions.push(entry);
  await page.screenshot({
    path: join(evidence, `desktop-${agent}.png`),
    animations: "disabled",
  });
  console.log(
    `PASS ${agent} desktop session ${sessionId} native=${meta.nativeSessionId} records=${records.length}`,
  );
  return sessionId;
}

async function verifyStop(agent) {
  console.log(`STEP stop check (${agent})`);
  const sessionId = await createSession(agent);
  await page.getByLabel("消息").fill("请慢慢解释一个很长的主题，先不要回答。");
  await page.getByRole("button", { name: "发送" }).click();
  const stopButton = page.getByRole("button", { name: "停止" });
  await stopButton.waitFor({ timeout: 30_000 });
  await stopButton.click();
  const statusEl = page
    .getByTestId("local-cli-turn-status")
    .filter({ hasText: /已停止|失败|已完成/ })
    .first();
  await statusEl.waitFor({ timeout: 60_000 });
  const status = ((await statusEl.textContent()) ?? "").trim();
  console.log(`STEP stop check status -> ${status}`);
  assert.equal(status, "已停止", `stop status: ${status}`);
  result.stop_check = { agent, sessionId, status };
  console.log(`PASS stop desktop session ${sessionId}`);
}

try {
  const env = {
    ...process.env,
    NODE_ENV: "production",
    AGENTCORE_SIDECAR_RELOAD: "0",
  };
  delete env.ELECTRON_RENDERER_URL;
  // 宿主的 shell 可能带 ELECTRON_RUN_AS_NODE=1，会让 Electron 退化成 Node，Playwright 无法握手。
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    args: [bootstrap],
    cwd: desktop,
    env,
    timeout: 150_000,
  });
  page = await app.firstWindow({ timeout: 150_000 });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => result.page_errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1440, 960),
  );
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(() => {
    window.location.hash = "#/local-cli";
  });
  await page
    .getByRole("heading", { name: "本地 CLI 会话" })
    .waitFor({ timeout: 90_000 });
  const apiInfo = await page.evaluate(() => ({
    localCli: typeof window.localCliApi?.listSessions === "function",
    fs: typeof window.fsApi?.listRoots === "function",
    hash: window.location.hash,
  }));
  result.apiInfo = apiInfo;
  console.log("STEP desktop shell ready", JSON.stringify(apiInfo));
  assert(apiInfo.localCli, "window.localCliApi missing");
  assert(apiInfo.fs, "window.fsApi missing");

  const agents = agentArg === "both" ? ["claude", "codex"] : [agentArg];
  for (const agent of agents) {
    await verifyAgent(agent);
  }
  if (checkStop) {
    await verifyStop(agents[0] === "claude" ? "claude" : agents[0]);
  }

  const listCount = await page
    .locator('button[aria-current], button')
    .filter({ hasText: /Claude Code|Codex/ })
    .count();
  result.list_visible_entries = listCount;
  assert(result.page_errors.length === 0, `page errors: ${result.page_errors.join("; ")}`);
  result.passed = true;
  console.log(
    `LOCAL_CLI_DESKTOP_PASS sessions=${result.sessions.length} stop=${Boolean(result.stop_check)}`,
  );
} catch (error) {
  result.error = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(result.error);
  if (page && !page.isClosed()) {
    await page
      .screenshot({ path: join(evidence, "desktop-failure.png") })
      .catch(() => {});
    result.visible_text = await page
      .locator("body")
      .innerText()
      .catch(() => "unavailable");
  }
} finally {
  writeFileSync(join(evidence, "result.json"), JSON.stringify(result, null, 2));
  console.log(`EVIDENCE ${join(evidence, "result.json")}`);
  if (app) {
    try {
      await app.close();
    } catch {
      result.passed = false;
    }
  }
  process.exitCode = result.passed ? 0 : 1;
}
