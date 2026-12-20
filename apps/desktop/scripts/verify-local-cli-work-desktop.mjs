// 桌面端本地 CLI 事项层 / 助手角色 / 调度实测：用 Playwright 启动真实构建产物，
// 在一次性 profile 里通过真实 UI 配置助手与可派发范围、创建事项、由协调者派活给助手，
// 跑真实模型轮次（统一使用 691/deepseek/deepseek-v4.1-flash-1214-free），
// 校验任务与会话绑定、事项进度汇总、负责人变更、归档 / 重开、打开会话与落盘数据。
//
// 用法：
//   pnpm -C apps/desktop build
//   node apps/desktop/scripts/verify-local-cli-work-desktop.mjs --model=<id>
import assert from "node:assert/strict";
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
  mkdtempSync(join(tmpdir(), "agentcore-local-cli-work-"));
mkdirSync(evidence, { recursive: true });
const runRoot = mkdtempSync(join(evidence, "profile-"));
const appData = join(runRoot, "appData");
const userData = join(runRoot, "userData");
const workspace = join(runRoot, "workspace");
for (const dir of [appData, userData, workspace])
  mkdirSync(dir, { recursive: true });
writeFileSync(join(workspace, "README.md"), "work layer qa\n");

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
  page_errors: [],
};
let app;
let page;

async function waitItem(itemId, predicate, timeout = 600_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await page.evaluate((id) => window.localWorkApi.getItem(id), itemId);
    if (predicate(last)) return last;
    await page.waitForTimeout(500);
  }
  throw new Error(
    `item condition timed out for ${itemId}: ${JSON.stringify(
      last?.tasks?.map((task) => ({
        id: task.id,
        status: task.status,
        error: task.error,
      })),
    )}`,
  );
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
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1500, 1000),
  );
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(() => {
    window.location.hash = "#/local-cli/assistants";
  });
  await page
    .getByTestId("local-cli-assistants-page")
    .waitFor({ timeout: 90_000 });
  console.log("STEP desktop shell ready");

  console.log("STEP configure assistant roles and dispatch scope");
  await page.getByTestId("assistant-new").click();
  await page.getByLabel("助手 ID").fill("dev");
  await page.getByLabel("助手名称").fill("产品研发");
  await page.getByLabel("助手职责").fill("实现与验证本地事项");
  await page.getByLabel("CLI 类型").selectOption("claude");
  await page.waitForFunction(
    (target) => {
      const el = document.querySelector('[data-testid="assistant-model"]');
      return (
        el &&
        !el.disabled &&
        [...el.options].some((option) => option.value === target)
      );
    },
    model,
  );
  await page.getByTestId("assistant-model").selectOption(model);
  await page.getByLabel("默认工作区").selectOption(workspace);
  await page.getByTestId("assistant-save").click();
  await page.getByTestId("assistant-row-dev").waitFor({ timeout: 30_000 });

  await page.getByTestId("assistant-new").click();
  await page.getByLabel("助手 ID").fill("lead");
  await page.getByLabel("助手名称").fill("协调者");
  await page.getByLabel("助手职责").fill("拆解事项并派活给研发助手");
  await page.waitForFunction(
    (target) => {
      const el = document.querySelector('[data-testid="assistant-model"]');
      return (
        el &&
        !el.disabled &&
        [...el.options].some((option) => option.value === target)
      );
    },
    model,
  );
  await page.getByTestId("assistant-model").selectOption(model);
  await page.getByTestId("assistant-dispatch-to-dev").check();
  await page.getByTestId("assistant-save").click();
  await page.getByTestId("assistant-row-lead").waitFor({ timeout: 30_000 });
  await page.screenshot({
    path: join(evidence, "desktop-assistants.png"),
    animations: "disabled",
  });
  const assistants = await page.evaluate(() =>
    window.localWorkApi.listAssistants(),
  );
  assert.equal(assistants.length, 2);
  const lead = assistants.find((entry) => entry.id === "lead");
  assert.deepEqual(lead.dispatchTo, ["dev"]);
  const dev = assistants.find((entry) => entry.id === "dev");
  assert.equal(dev.workdir, workspace);
  assert.equal(dev.model, model);
  console.log("PASS assistants configured scope=lead->dev");
  result.assistants = assistants.map((entry) => ({
    id: entry.id,
    name: entry.name,
    job: entry.job,
    agent: entry.agent,
    model: entry.model ?? null,
    workdir: entry.workdir ?? null,
    enabled: entry.enabled,
    dispatchTo: entry.dispatchTo,
  }));

  console.log("STEP create item through UI");
  await page.evaluate(() => {
    window.location.hash = "#/local-cli/items";
  });
  await page.getByTestId("local-cli-items-page").waitFor({ timeout: 30_000 });
  await page.getByTestId("item-new-toggle").click();
  await page.getByLabel("事项标题").fill("真实模型派活验收");
  await page.getByLabel("事项说明").fill("验收：助手回复 OK 且任务完成");
  await page.getByRole("button", { name: "创建事项" }).click();
  await page.getByTestId("item-detail").waitFor({ timeout: 30_000 });
  const createdItems = await page.evaluate(() =>
    window.localWorkApi.listItems(),
  );
  assert.equal(createdItems.length, 1);
  assert.equal(createdItems[0].item.id, "T-1");
  assert.equal(createdItems[0].item.status, "open");
  assert.equal(createdItems[0].item.owner, "我");
  console.log("PASS item T-1 created");

  console.log("STEP coordinator dispatches to assistant with live model");
  await page.getByLabel("协调者").selectOption("lead");
  assert.equal(
    await page.getByLabel("目标助手").inputValue(),
    "dev",
    "target assistant should default to coordinator scope",
  );
  assert.equal(
    await page.getByLabel("派活工作区").inputValue(),
    workspace,
    "workdir should default from target assistant",
  );
  await page
    .getByLabel("派活说明")
    .fill("请只回复：OK。不要使用任何工具。");
  await page.getByTestId("item-dispatch-submit").click();
  await page.getByTestId("item-dispatch-notice").waitFor({ timeout: 60_000 });
  const dispatched = await waitItem("T-1", (detail) => {
    const task = detail.tasks[0];
    return task && ["completed", "failed", "stopped"].includes(task.status);
  });
  const task = dispatched.tasks[0];
  assert.equal(task.status, "completed", `task status ${task.status}`);
  assert.equal(task.assistantId, "dev");
  assert.equal(task.coordinatorId, "lead");
  assert.equal(task.agent, "claude");
  assert.equal(task.model, model);
  assert.equal(task.cwd, workspace);
  assert(task.sessionId, "task session binding missing");
  assert(task.turnId, "task turn binding missing");
  assert.equal(dispatched.item.status, "in_progress");
  assert.equal(dispatched.progress.totalTasks, 1);
  assert.equal(dispatched.progress.completedTasks, 1);
  assert.equal(dispatched.progress.percent, 100);
  const sessionDetail = await page.evaluate(
    (id) => window.localCliApi.getSession(id),
    task.sessionId,
  );
  assert.equal(sessionDetail.session.agent, "claude");
  assert.equal(sessionDetail.session.cwd, workspace);
  assert.equal(sessionDetail.session.model, model);
  assert(sessionDetail.session.turnCount >= 1, "session turn missing");
  assert(
    sessionDetail.events.some((event) => event.type === "message_end"),
    "session message_end missing",
  );
  await page.screenshot({
    path: join(evidence, "desktop-items-dispatch.png"),
    animations: "disabled",
  });
  console.log(
    `PASS dispatch task=${task.id} session=${task.sessionId} turn=${task.turnId} percent=${dispatched.progress.percent}`,
  );
  result.dispatch = {
    itemId: dispatched.item.id,
    taskId: task.id,
    sessionId: task.sessionId,
    turnId: task.turnId,
    taskStatus: task.status,
    model: task.model,
    cwd: task.cwd,
    progress: dispatched.progress,
  };

  console.log("STEP owner change, archive and reopen");
  await page.getByLabel("事项负责人").selectOption("产品研发");
  await waitItem("T-1", (detail) => detail.item.owner === "产品研发", 30_000);
  await page.getByTestId("item-archive").click();
  const archived = await waitItem(
    "T-1",
    (detail) => detail.item.status === "archived",
    30_000,
  );
  assert.equal(archived.item.archiveReason, "done");
  await page.getByTestId("item-reopen").waitFor({ timeout: 30_000 });
  await page.getByTestId("item-reopen").click();
  const reopened = await waitItem(
    "T-1",
    (detail) => detail.item.status !== "archived",
    30_000,
  );
  assert.equal(reopened.item.status, "open");
  assert.equal(reopened.item.archiveReason, undefined);
  console.log("PASS owner/archive/reopen flow");

  console.log("STEP open bound session from task");
  await page.getByRole("button", { name: "打开会话" }).click();
  await page.waitForFunction(
    (sessionId) => window.location.hash.includes(sessionId),
    task.sessionId,
    { timeout: 30_000 },
  );
  await page
    .locator(
      `[data-testid="local-cli-pane"][data-session-id="${task.sessionId}"]`,
    )
    .waitFor({ timeout: 60_000 });
  await page.screenshot({
    path: join(evidence, "desktop-session-bound.png"),
    animations: "disabled",
  });
  console.log("PASS open session route");

  const workPath = join(userData, "cli-sessions", "work.json");
  assert(existsSync(workPath), "work.json missing");
  const persisted = JSON.parse(readFileSync(workPath, "utf-8"));
  assert.equal(persisted.items[0].id, "T-1");
  assert.equal(persisted.tasks[0].status, "completed");
  assert.equal(persisted.tasks[0].sessionId, task.sessionId);
  assert.equal(persisted.assistants.length, 2);
  result.persisted = {
    path: workPath,
    itemStatus: persisted.items[0].status,
    taskStatus: persisted.tasks[0].status,
    assistantCount: persisted.assistants.length,
  };

  assert.equal(result.page_errors.length, 0, "page errors occurred");
  result.passed = true;
  console.log("LOCAL_CLI_WORK_DESKTOP_PASS");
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
