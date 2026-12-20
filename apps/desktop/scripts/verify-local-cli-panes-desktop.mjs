// 桌面端本地 CLI 队列与并行窗格实测：用 Playwright 启动真实构建产物，
// 在一次性 profile 里通过真实 UI 创建 Claude Code / Codex 两个会话并放进两个窗格，
// 验证两会话并发流式、运行中排队与召回、停止以及重开页面后的窗格布局保持，
// 并校验主进程落盘 JSONL 的时序与队列顺序。
//
// 用法：
//   pnpm -C apps/desktop build
//   node apps/desktop/scripts/verify-local-cli-panes-desktop.mjs --model=<id>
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
const model = argValue("model", "691/deepseek/deepseek-v4.1-flash-1214-free");
const evidence =
  argValue("evidence", null) ??
  mkdtempSync(join(tmpdir(), "agentcore-local-cli-panes-"));
mkdirSync(evidence, { recursive: true });
const runRoot = mkdtempSync(join(evidence, "profile-"));
const appData = join(runRoot, "appData");
const userData = join(runRoot, "userData");
const workspace = join(runRoot, "workspace");
for (const dir of [appData, userData, workspace]) mkdirSync(dir, { recursive: true });
execFileSync("git", ["init", "--quiet", workspace]);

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

const concurrentPromptA =
  "请从 1 数到 30，只输出数字，用空格分隔，不要解释，不要使用任何工具。";
const concurrentPromptB =
  "请从 30 倒数到 1，只输出数字，用空格分隔，不要解释，不要使用任何工具。";
const queuePromptOne =
  "请从 1 数到 50，只输出数字，用逗号分隔，不要解释，不要使用任何工具。";
const queuePromptTwo =
  "请只回复：队列第二问。不要解释，不要使用任何工具。";
const recallPrompt =
  "请只回复：召回测试。不要解释，不要使用任何工具。";
const stopPrompt = "请慢慢解释一个很长的主题，先不要回答。";

const paneSelector = (sessionId) =>
  `[data-testid="local-cli-pane"][data-session-id="${sessionId}"]`;

function pane(sessionId) {
  return page.locator(paneSelector(sessionId));
}

function readJsonl(sessionId) {
  const path = join(userData, "cli-sessions", "events", `${sessionId}.jsonl`);
  assert(existsSync(path), `JSONL missing for ${sessionId}`);
  return readFileSync(path, "utf-8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
}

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
  const sessionId = new URL(page.url()).hash.split("/").pop();
  assert(sessionId, "session id missing from URL");
  await page.locator(paneSelector(sessionId)).waitFor({ timeout: 30_000 });
  return sessionId;
}

async function waitTurnDone(sessionId, expectedCount, timeout = 240_000) {
  const scope = pane(sessionId);
  await page.waitForFunction(
    ({ selector, count }) => {
      const el = document.querySelector(selector);
      if (!el) return false;
      return (
        el.querySelectorAll('[data-testid="local-cli-turn"]').length >= count
      );
    },
    { selector: paneSelector(sessionId), count: expectedCount },
    { timeout },
  );
  const turn = scope.getByTestId("local-cli-turn").nth(expectedCount - 1);
  const statusEl = turn.getByTestId("local-cli-turn-status");
  await statusEl
    .filter({ hasText: /已完成|失败|已停止/ })
    .waitFor({ timeout });
  const status = ((await statusEl.textContent()) ?? "").trim();
  const content = (
    (await turn
      .getByTestId("local-cli-turn-content")
      .textContent({ timeout: 5_000 })
      .catch(() => "")) ?? ""
  ).trim();
  return { status, content };
}

async function paneLayoutSnapshot() {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="local-cli-pane"]')].map(
      (node) => ({
        sessionId: node.getAttribute("data-session-id") ?? "",
        focused: node.getAttribute("data-focused") === "true",
      }),
    ),
  );
}

try {
  const env = {
    ...process.env,
    NODE_ENV: "production",
    AGENTCORE_SIDECAR_RELOAD: "0",
  };
  delete env.ELECTRON_RENDERER_URL;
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
    BrowserWindow.getAllWindows()[0].setSize(1500, 1000),
  );
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(() => {
    window.location.hash = "#/local-cli";
  });
  await page
    .getByRole("heading", { name: "本地 CLI 会话" })
    .waitFor({ timeout: 90_000 });
  console.log("STEP desktop shell ready");

  console.log("STEP create claude session in pane 1");
  const claudeId = await createSession("claude");
  console.log("STEP add second pane and create codex session");
  await page.getByRole("button", { name: "添加窗格" }).click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="local-cli-pane"]').length === 2,
  );
  const codexId = await createSession("codex");
  assert.notEqual(claudeId, codexId);
  result.sessions = [
    { agent: "claude", sessionId: claudeId },
    { agent: "codex", sessionId: codexId },
  ];

  console.log("STEP concurrent turns in two panes");
  await pane(claudeId).getByLabel("消息").fill(concurrentPromptA);
  await pane(codexId).getByLabel("消息").fill(concurrentPromptB);
  await pane(claudeId).getByRole("button", { name: "发送" }).click();
  await pane(codexId).getByRole("button", { name: "发送" }).click();
  await page.waitForFunction(
    ({ a, b }) => {
      const running = (id) => {
        const el = document.querySelector(
          `[data-testid="local-cli-pane"][data-session-id="${id}"]`,
        );
        if (!el) return false;
        return [
          ...el.querySelectorAll('[data-testid="local-cli-turn-status"]'),
        ].some((node) => node.textContent?.includes("生成中"));
      };
      return running(a) && running(b);
    },
    { a: claudeId, b: codexId },
    { timeout: 90_000, polling: 100 },
  );
  result.concurrent_observed = true;
  await page.screenshot({
    path: join(evidence, "desktop-concurrent.png"),
    animations: "disabled",
  });
  const [claudeFirst, codexFirst] = await Promise.all([
    waitTurnDone(claudeId, 1),
    waitTurnDone(codexId, 1),
  ]);
  assert.equal(claudeFirst.status, "已完成", `claude status ${claudeFirst.status}`);
  assert.equal(codexFirst.status, "已完成", `codex status ${codexFirst.status}`);
  assert(claudeFirst.content.length > 0);
  assert(codexFirst.content.length > 0);

  const claudeRecords = readJsonl(claudeId);
  const codexRecords = readJsonl(codexId);
  const interval = (records) => {
    const start = records.find((record) => record.type === "message_start");
    const end = records.find((record) => record.type === "message_end");
    assert(start && end, "missing turn bounds");
    return [Date.parse(start.timestamp), Date.parse(end.timestamp)];
  };
  const [aStart, aEnd] = interval(claudeRecords);
  const [bStart, bEnd] = interval(codexRecords);
  const overlap = aStart < bEnd && bStart < aEnd;
  result.concurrency = { claude: [aStart, aEnd], codex: [bStart, bEnd], overlap };
  assert(overlap, "two session turns did not overlap in time");
  console.log(
    `PASS concurrent overlap ms=${Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart))}`,
  );

  console.log("STEP queue while running and recall");
  await pane(claudeId).getByLabel("消息").fill(queuePromptOne);
  await pane(claudeId).getByRole("button", { name: "发送" }).click();
  await pane(claudeId).getByRole("button", { name: "停止" }).waitFor({
    timeout: 30_000,
  });
  await pane(claudeId).getByLabel("消息").fill(queuePromptTwo);
  await pane(claudeId).getByRole("button", { name: "发送" }).click();
  await pane(claudeId)
    .locator('[data-testid="local-cli-queue-entry"][data-status="queued"]')
    .first()
    .waitFor({ timeout: 10_000 });
  result.queue_saw_queued = true;

  await pane(claudeId).getByLabel("消息").fill(recallPrompt);
  await pane(claudeId).getByRole("button", { name: "发送" }).click();
  const recallEntry = pane(claudeId)
    .locator('[data-testid="local-cli-queue-entry"]')
    .filter({ hasText: "召回测试" });
  await recallEntry.waitFor({ timeout: 10_000 });
  await page.screenshot({
    path: join(evidence, "desktop-queue.png"),
    animations: "disabled",
  });
  await recallEntry.getByRole("button", { name: "召回" }).click();
  await page.waitForFunction(
    ({ selector, expected }) => {
      const el = document.querySelector(selector);
      const textarea = el?.querySelector('textarea[aria-label="消息"]');
      return textarea && textarea.value === expected;
    },
    { selector: paneSelector(claudeId), expected: recallPrompt },
    { timeout: 10_000 },
  );
  result.recall_draft_restored = true;
  await pane(claudeId).getByLabel("消息").fill("");

  const [claudeSecond, claudeThird] = await Promise.all([
    waitTurnDone(claudeId, 2),
    waitTurnDone(claudeId, 3),
  ]);
  assert.equal(claudeSecond.status, "已完成", `queued turn 1 ${claudeSecond.status}`);
  assert.equal(claudeThird.status, "已完成", `queued turn 2 ${claudeThird.status}`);
  const queuedRecords = readJsonl(claudeId);
  const starts = queuedRecords.filter((record) => record.type === "message_start");
  const ends = queuedRecords.filter((record) => record.type === "message_end");
  assert.equal(starts.length, 3, `expected 3 claude starts, got ${starts.length}`);
  assert.equal(ends.length, 3, `expected 3 claude ends, got ${ends.length}`);
  const prompts = starts.map((record) => record.payload.content);
  assert.deepEqual(prompts, [
    concurrentPromptA,
    queuePromptOne,
    queuePromptTwo,
  ]);
  for (let index = 1; index < starts.length; index += 1) {
    assert(
      Date.parse(starts[index].timestamp) >=
        Date.parse(ends[index - 1].timestamp),
      `turn ${index + 1} started before turn ${index} ended`,
    );
  }
  const queueStatuses = await pane(claudeId)
    .locator('[data-testid="local-cli-queue-entry"]')
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        status: node.getAttribute("data-status"),
        text: (node.textContent ?? "").trim(),
      })),
    );
  result.queue = {
    saw_queued: result.queue_saw_queued,
    prompts,
    starts_after_previous_end: true,
    statuses: queueStatuses,
  };
  console.log(
    `PASS queue order prompts=${prompts.length} statuses=${queueStatuses.map((row) => row.status).join(",")}`,
  );

  console.log("STEP stop running turn in second pane");
  await pane(codexId).getByLabel("消息").fill(stopPrompt);
  await pane(codexId).getByRole("button", { name: "发送" }).click();
  const stopButton = pane(codexId).getByRole("button", { name: "停止" });
  await stopButton.waitFor({ timeout: 30_000 });
  await pane(codexId).getByTestId("local-cli-turn").nth(1).waitFor({
    timeout: 30_000,
  });
  await stopButton.click();
  const stopped = await waitTurnDone(codexId, 2, 120_000);
  assert.equal(stopped.status, "已停止", `stop status ${stopped.status}`);
  result.stop_check = { sessionId: codexId, status: stopped.status };
  console.log("PASS stop status=" + stopped.status);

  console.log("STEP layout persistence across page reload");
  const beforeLayout = await paneLayoutSnapshot();
  assert.equal(beforeLayout.length, 2);
  const focusedBefore = beforeLayout.find((row) => row.focused);
  assert(focusedBefore, "no focused pane before reload");
  await page.reload();
  await page
    .getByRole("heading", { name: "本地 CLI 会话" })
    .waitFor({ timeout: 90_000 });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="local-cli-pane"]').length === 2,
    { timeout: 30_000 },
  );
  const afterLayout = await paneLayoutSnapshot();
  assert.deepEqual(
    afterLayout.map((row) => row.sessionId),
    beforeLayout.map((row) => row.sessionId),
  );
  assert.equal(
    afterLayout.find((row) => row.focused)?.sessionId,
    focusedBefore.sessionId,
  );
  result.layout_persisted = { before: beforeLayout, after: afterLayout };
  await page.screenshot({
    path: join(evidence, "desktop-panes.png"),
    animations: "disabled",
  });
  console.log("PASS layout persisted panes=" + afterLayout.length);

  result.passed = true;
  console.log("LOCAL_CLI_PANES_DESKTOP_PASS");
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
