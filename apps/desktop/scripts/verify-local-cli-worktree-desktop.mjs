// 桌面端本地 CLI worktree / fork / rerun / rewind 实测：用 Playwright 启动真实构建产物，
// 在一次性 profile 里通过真实 UI 选择 worktree 新建 Claude Code 会话，跑真实模型轮次，
// 依次验证 fork、rerun、rewind（代码 / 对话）与删除 worktree，并校验主进程落盘数据与 git 状态。
//
// 用法：
//   pnpm -C apps/desktop build
//   node apps/desktop/scripts/verify-local-cli-worktree-desktop.mjs --model=<id>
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
  mkdtempSync(join(tmpdir(), "agentcore-local-cli-worktree-"));
mkdirSync(evidence, { recursive: true });
const runRoot = mkdtempSync(join(evidence, "profile-"));
const appData = join(runRoot, "appData");
const userData = join(runRoot, "userData");
const workspace = join(runRoot, "workspace");
for (const dir of [appData, userData, workspace])
  mkdirSync(dir, { recursive: true });
execFileSync("git", ["init", "--quiet", workspace]);
execFileSync("git", ["config", "user.name", "Local QA"], { cwd: workspace });
execFileSync("git", ["config", "user.email", "qa@local"], { cwd: workspace });
writeFileSync(join(workspace, "README.md"), "hello\n");
execFileSync("git", ["add", "-A"], { cwd: workspace });
execFileSync("git", ["commit", "-qm", "init"], { cwd: workspace });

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

const promptTurn1 = "请只回复：OK。不要使用任何工具。";
const promptFork = "请只回复：FORK。不要使用任何工具。";
const promptTurn2 = "请只回复：SECOND。不要使用任何工具。";

const paneSelector = (sessionId) =>
  `[data-testid="local-cli-pane"][data-session-id="${sessionId}"]`;

function pane(sessionId) {
  return page.locator(paneSelector(sessionId));
}

function currentSessionId() {
  return new URL(page.url()).hash.split("/").pop();
}

async function getSession(sessionId) {
  return page.evaluate((id) => window.localCliApi.getSession(id), sessionId);
}

async function waitSession(sessionId, predicate, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await getSession(sessionId);
    if (predicate(last)) return last;
    await page.waitForTimeout(250);
  }
  throw new Error(
    `session condition timed out for ${sessionId}: ${JSON.stringify({
      turnCount: last?.session?.turnCount,
      snapshots: last?.session?.snapshots?.length,
      events: last?.events?.length,
    })}`,
  );
}

async function waitTurnDone(sessionId, expectedCount, timeout = 600_000) {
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
  const scope = pane(sessionId);
  const turn = scope.getByTestId("local-cli-turn").nth(expectedCount - 1);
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

async function createWorktreeSession() {
  await page.getByRole("button", { name: "新建会话" }).click();
  await page.getByLabel("CLI 类型").selectOption("claude");
  await page.waitForFunction(() => {
    const el = document.querySelector('select[aria-label="工作区"]');
    return Boolean(el?.value);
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
  await page.getByLabel("在独立 worktree 中运行").check();
  await page.getByRole("button", { name: "创建会话" }).click();
  await page.waitForURL(/#\/local-cli\/[0-9a-f-]{36}/, { timeout: 60_000 });
  const sessionId = currentSessionId();
  assert(sessionId, "session id missing from URL");
  await page.locator(paneSelector(sessionId)).waitFor({ timeout: 30_000 });
  return sessionId;
}

async function selectInPane(id) {
  const selector =
    '[data-testid="local-cli-pane"] select[aria-label="切换会话"]';
  await page.waitForFunction(
    (sel) => Boolean(document.querySelector(sel)),
    selector,
    { timeout: 30_000 },
  );
  await page.locator(selector).selectOption(id);
  await page.waitForFunction(
    (expected) => {
      const el = document.querySelector('[data-testid="local-cli-pane"]');
      return el && el.getAttribute("data-session-id") === expected;
    },
    id,
    { timeout: 30_000 },
  );
  await page.locator(paneSelector(id)).waitFor({ timeout: 30_000 });
}

async function clickTurnAction(sessionId, turnIndex, actionTestId) {
  const turn = pane(sessionId).getByTestId("local-cli-turn").nth(turnIndex);
  await turn.getByTestId(actionTestId).click();
}

try {
  const env = {
    ...process.env,
    NODE_ENV: "production",
    AGENTCORE_SIDECAR_RELOAD: "0",
  };
  Reflect.deleteProperty(env, "ELECTRON_RENDERER_URL");
  Reflect.deleteProperty(env, "ELECTRON_RUN_AS_NODE");
  app = await _electron.launch({
    args: [bootstrap],
    cwd: desktop,
    env,
    timeout: 150_000,
  });
  if (typeof app.process === "function") {
    const proc = app.process();
    proc.stderr?.on("data", (chunk) =>
      console.log("[electron stderr]", String(chunk).slice(0, 1200).trim()),
    );
    proc.on("exit", (code, signal) =>
      console.log(`[electron exit] code=${code} signal=${signal}`),
    );
  }
  page = await app.firstWindow({ timeout: 150_000 });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => result.page_errors.push(error.message));
  page.on("close", () => console.log("[page closed]"));
  page.on("crash", () => console.log("[page crashed]"));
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

  console.log("STEP create claude session in managed worktree");
  const originalId = await createWorktreeSession();
  const originalDetail0 = await getSession(originalId);
  const worktree = originalDetail0.session.worktree;
  assert(worktree, "worktree info missing");
  assert.equal(originalDetail0.session.cwd, worktree.path);
  assert(existsSync(join(worktree.path, "README.md")));
  assert(worktree.branch.startsWith("local-cli/"));
  const worktreeList = execFileSync("git", ["worktree", "list"], {
    cwd: workspace,
    encoding: "utf-8",
  });
  assert(
    worktreeList.includes(worktree.branch),
    "git worktree list missing branch",
  );
  await page.screenshot({
    path: join(evidence, "desktop-worktree.png"),
    animations: "disabled",
  });
  result.sessions.push({
    role: "original",
    sessionId: originalId,
    worktree,
  });
  console.log(`PASS worktree branch=${worktree.branch}`);

  console.log("STEP first live turn in worktree");
  await pane(originalId).getByLabel("消息").fill(promptTurn1);
  await pane(originalId).getByRole("button", { name: "发送" }).click();
  const first = await waitTurnDone(originalId, 1);
  assert.equal(first.status, "已完成", `first status ${first.status}`);
  assert(first.content.length > 0);
  const originalDetail1 = await waitSession(
    originalId,
    (detail) =>
      detail.session.turnCount === 1 &&
      detail.session.snapshots?.length === 1 &&
      Boolean(detail.session.nativeSessionId),
  );
  const originalNative = originalDetail1.session.nativeSessionId;
  assert(originalNative, "original native session missing");
  const turn1Id = originalDetail1.events.find(
    (event) => event.type === "message_start",
  ).turn_id;
  console.log(`PASS first turn native=${originalNative}`);

  console.log("STEP fork from last reply (native fork) and continue");
  await clickTurnAction(originalId, 0, "local-cli-fork-turn");
  await page.waitForFunction(
    (prev) => {
      const id = new URL(window.location.href).hash.split("/").pop();
      return id && id !== prev && /^[0-9a-f-]{36}$/.test(id);
    },
    originalId,
    { timeout: 30_000 },
  );
  const forkId = currentSessionId();
  await page.locator(paneSelector(forkId)).waitFor({ timeout: 30_000 });
  const forkDetail0 = await getSession(forkId);
  assert.equal(forkDetail0.session.parentSessionId, originalId);
  assert.equal(forkDetail0.session.forkedFromTurnId, turn1Id);
  assert.equal(forkDetail0.session.forkMode, "native");
  assert.equal(
    forkDetail0.events.filter((event) => event.type === "message_start").length,
    1,
  );
  assert.equal(
    forkDetail0.events.every((event) => event.session_id === forkId),
    true,
  );
  await page.screenshot({
    path: join(evidence, "desktop-fork.png"),
    animations: "disabled",
  });
  await pane(forkId).getByLabel("消息").fill(promptFork);
  await pane(forkId).getByRole("button", { name: "发送" }).click();
  const forkTurn = await waitTurnDone(forkId, 2);
  assert.equal(
    forkTurn.status,
    "已完成",
    `fork turn status ${forkTurn.status}`,
  );
  const forkDetail1 = await getSession(forkId);
  assert(forkDetail1.session.nativeSessionId);
  assert.notEqual(forkDetail1.session.nativeSessionId, originalNative);
  assert.equal(forkDetail1.session.nativeForkFrom, undefined);
  assert.equal(forkDetail1.session.turnCount, 2);
  const originalAfterFork = await getSession(originalId);
  assert.equal(originalAfterFork.events.length, originalDetail1.events.length);
  assert.equal(originalAfterFork.session.nativeSessionId, originalNative);
  result.sessions.push({
    role: "fork",
    sessionId: forkId,
    nativeSessionId: forkDetail1.session.nativeSessionId,
    forkMode: forkDetail0.session.forkMode,
  });
  console.log(
    `PASS fork nativeSessionId=${forkDetail1.session.nativeSessionId}`,
  );

  console.log("STEP rerun first turn in new session");
  await selectInPane(originalId);
  await clickTurnAction(originalId, 0, "local-cli-rerun-turn");
  await page.waitForFunction(
    (prev) => {
      const id = new URL(window.location.href).hash.split("/").pop();
      return id && id !== prev && /^[0-9a-f-]{36}$/.test(id);
    },
    originalId,
    { timeout: 30_000 },
  );
  const rerunId = currentSessionId();
  await page.locator(paneSelector(rerunId)).waitFor({ timeout: 30_000 });
  const rerunTurn = await waitTurnDone(rerunId, 1);
  assert.equal(rerunTurn.status, "已完成", `rerun status ${rerunTurn.status}`);
  const rerunDetail = await getSession(rerunId);
  assert.equal(rerunDetail.session.rerunOfTurnId, turn1Id);
  assert.equal(rerunDetail.session.agent, "claude");
  assert.equal(rerunDetail.session.model, model);
  assert.equal(rerunDetail.session.parentSessionId, originalId);
  assert.equal(rerunDetail.session.worktree, undefined);
  assert.equal(rerunDetail.session.turnCount, 1);
  await page.screenshot({
    path: join(evidence, "desktop-rerun.png"),
    animations: "disabled",
  });
  result.sessions.push({ role: "rerun", sessionId: rerunId });
  console.log(`PASS rerun session=${rerunId}`);

  console.log("STEP second turn on original, then rewind code to first reply");
  await selectInPane(originalId);
  await pane(originalId).getByLabel("消息").fill(promptTurn2);
  await pane(originalId).getByRole("button", { name: "发送" }).click();
  const second = await waitTurnDone(originalId, 2);
  assert.equal(second.status, "已完成", `second status ${second.status}`);
  const beforeRewind = await waitSession(
    originalId,
    (detail) =>
      detail.session.turnCount === 2 && detail.session.snapshots?.length === 2,
  );
  assert.equal(beforeRewind.session.snapshots?.length, 2);

  // 模拟用户未提交改动与未跟踪文件，验证代码回退前会备份而不是误删。
  writeFileSync(join(worktree.path, "README.md"), "user uncommitted change\n");
  writeFileSync(join(worktree.path, "user-note.txt"), "keep me\n");
  await clickTurnAction(originalId, 0, "local-cli-rewind-turn");
  await pane(originalId)
    .getByTestId("local-cli-turn")
    .nth(0)
    .getByTestId("local-cli-rewind-code")
    .click();
  await page
    .locator('[data-testid="local-cli-notice"]')
    .filter({ hasText: "受管 worktree" })
    .waitFor({ timeout: 60_000 });
  const noticeCode = await page.getByTestId("local-cli-notice").textContent();
  const backupMatch = noticeCode?.match(
    /refs\/local-cli\/backups\/[^\s，。；]+/,
  );
  assert(backupMatch, `backup ref missing in notice: ${noticeCode}`);
  const backupRef = backupMatch[0];
  const restoredReadme = readFileSync(
    join(worktree.path, "README.md"),
    "utf-8",
  ).replace(/\r\n/g, "\n");
  assert.equal(restoredReadme, "hello\n");
  assert.equal(existsSync(join(worktree.path, "user-note.txt")), false);
  const backupNote = execFileSync(
    "git",
    ["show", `${backupRef}:user-note.txt`],
    {
      cwd: workspace,
      encoding: "utf-8",
    },
  ).trim();
  assert.equal(backupNote, "keep me");
  const codeRewindDetail = await getSession(originalId);
  assert.equal(codeRewindDetail.session.turnCount, 2);
  result.rewind_code = { backupRef, restoredReadme, backupNote };
  console.log(`PASS rewind code backup=${backupRef}`);

  console.log("STEP rewind conversation to first reply");
  await clickTurnAction(originalId, 0, "local-cli-rewind-turn");
  await pane(originalId)
    .getByTestId("local-cli-turn")
    .nth(0)
    .getByTestId("local-cli-rewind-conversation")
    .click();
  await page
    .locator('[data-testid="local-cli-notice"]')
    .filter({ hasText: "截断原会话" })
    .waitFor({ timeout: 60_000 });
  const convDetail = await getSession(originalId);
  assert.equal(convDetail.session.turnCount, 1);
  assert.equal(convDetail.session.nativeSessionId, undefined);
  assert.equal(convDetail.session.rebuildContext, true);
  assert.equal(
    convDetail.events.filter((event) => event.type === "message_start").length,
    1,
  );
  await page.waitForFunction(
    (selector) => {
      const el = document.querySelector(selector);
      return (
        el && el.querySelectorAll('[data-testid="local-cli-turn"]').length === 1
      );
    },
    paneSelector(originalId),
    { timeout: 30_000 },
  );
  await page.screenshot({
    path: join(evidence, "desktop-rewind.png"),
    animations: "disabled",
  });
  result.rewind_conversation = {
    turnCount: convDetail.session.turnCount,
    nativeSessionId: convDetail.session.nativeSessionId ?? null,
    rebuildContext: convDetail.session.rebuildContext,
  };
  console.log("PASS rewind conversation turnCount=1");

  console.log("STEP delete managed worktree from pane");
  assert.equal(
    existsSync(worktree.path),
    true,
    "worktree missing before delete",
  );
  await page.getByRole("button", { name: "删除 worktree" }).click();
  await page
    .locator('[data-testid="local-cli-notice"]')
    .filter({ hasText: "已删除 worktree" })
    .waitFor({ timeout: 60_000 });
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="local-cli-worktree"]'),
    null,
    { timeout: 30_000 },
  );
  assert.equal(existsSync(worktree.path), false);
  const afterDelete = await getSession(originalId);
  assert.equal(afterDelete.session.worktree, undefined);
  assert.equal(afterDelete.session.cwd, workspace);
  await page.screenshot({
    path: join(evidence, "desktop-worktree-deleted.png"),
    animations: "disabled",
  });
  result.worktree_deleted = {
    removedPath: worktree.path,
    cwd: afterDelete.session.cwd,
    branchRetained: execFileSync("git", ["branch", "--list"], {
      cwd: workspace,
      encoding: "utf-8",
    }).includes(worktree.branch),
  };
  console.log("PASS worktree deleted");

  result.passed = true;
  console.log("LOCAL_CLI_WORKTREE_DESKTOP_PASS");
} catch (error) {
  result.error =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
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
