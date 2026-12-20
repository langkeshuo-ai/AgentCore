// 桌面端本地 CLI 自动化与会话互联实测：用 Playwright 启动真实构建产物，
// 在一次性 profile 里创建两个本地 CLI 会话，通过真实 UI 验证：
//  1) 命令自动化：cron 定时触发（每分钟）与手动立即运行、退出码与输出记录；
//  2) 提示词自动化：立即运行真实模型轮次，结果回到新建会话并可打开；
//  3) 会话互联：从来源会话派发任务到目标会话，目标完成后结果自动回传来源会话；
//  4) 归档/取消归档与磁盘落盘数据（schedules.json / tasks.json / 会话 JSONL）。
//
// 用法：
//   pnpm -C apps/desktop build
//   node apps/desktop/scripts/verify-local-cli-automation-desktop.mjs --model=<id>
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
  mkdtempSync(join(tmpdir(), "agentcore-local-cli-automation-"));
mkdirSync(evidence, { recursive: true });
const runRoot = mkdtempSync(join(evidence, "profile-"));
const appData = join(runRoot, "appData");
const userData = join(runRoot, "userData");
const workspace = join(runRoot, "workspace");
for (const dir of [appData, userData, workspace])
  mkdirSync(dir, { recursive: true });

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
  sessions: {},
  schedules: {},
  task: null,
  page_errors: [],
};
let app;
let page;

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function currentSessionId() {
  return new URL(page.url()).hash.split("/").pop();
}

async function getSession(sessionId) {
  return page.evaluate((id) => window.localCliApi.getSession(id), sessionId);
}

async function listSchedules() {
  return page.evaluate(() => window.localCliAutomationApi.listSchedules());
}

async function listTasks() {
  return page.evaluate(() => window.localCliAutomationApi.listTasks());
}

async function waitFor(label, predicate, timeoutMs = 120_000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label} url=${page && !page.isClosed() ? page.url() : "closed"}`);
}

async function createSession(role) {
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
  const before = currentSessionId();
  await page.getByRole("button", { name: "创建会话" }).click();
  await waitFor(
    `${role} 会话创建`,
    async () => {
      const id = currentSessionId();
      if (!id || id === before || !/^[0-9a-f-]{36}$/.test(id)) return false;
      const paneExists = await page
        .locator(`[data-testid="local-cli-pane"][data-session-id="${id}"]`)
        .count();
      return paneExists > 0;
    },
    60_000,
    300,
  );
  const id = currentSessionId();
  await page.waitForLoadState("domcontentloaded");
  return id;
}

async function openAutomationTab() {
  await page.getByTestId("local-cli-tab-automation").click();
  await page.getByTestId("automation-panel").waitFor({ timeout: 30_000 });
}

function scheduleRow(name) {
  return page
    .locator('[data-testid="automation-row"]')
    .filter({ hasText: `(${name})` });
}

async function createCommandSchedule() {
  await page.getByTestId("automation-new").click();
  await page.getByTestId("automation-form").waitFor({ timeout: 15_000 });
  await page.getByTestId("automation-name").fill("auto-verify-cmd");
  await page.getByTestId("automation-kind").selectOption("command");
  await page.getByTestId("automation-cron").fill("* * * * *");
  await page.getByTestId("automation-command").fill("echo AUTO_E2E_OK");
  await page.getByTestId("automation-submit").click();
  await scheduleRow("auto-verify-cmd").waitFor({ timeout: 30_000 });
  return waitFor(
    "读取命令自动化定义",
    async () =>
      (await listSchedules()).find((item) => item.name === "auto-verify-cmd") ??
      null,
    15_000,
  );
}

async function createPromptSchedule() {
  await page.getByTestId("automation-new").click();
  await page.getByTestId("automation-form").waitFor({ timeout: 15_000 });
  await page.getByTestId("automation-name").fill("auto-verify-prompt");
  await page.getByTestId("automation-title").fill("自动化实测提示词");
  await page.getByTestId("automation-kind").selectOption("prompt");
  await page.getByTestId("automation-cron").fill("0 9 * * *");
  await page.getByTestId("automation-prompt").fill(
    "请只回复：AUTO_PROMPT_OK。不要使用任何工具。",
  );
  await page.waitForFunction(
    (target) => {
      const el = document.querySelector('[data-testid="automation-model"]');
      return (
        el &&
        !el.disabled &&
        [...el.options].some((option) => option.value === target)
      );
    },
    model,
  );
  await page.getByTestId("automation-model").selectOption(model);
  await page.getByTestId("automation-submit").click();
  await scheduleRow("auto-verify-prompt").waitFor({ timeout: 30_000 });
  return waitFor(
    "读取提示词自动化定义",
    async () =>
      (await listSchedules()).find((item) => item.name === "auto-verify-prompt") ??
      null,
    15_000,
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
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      console.log("[renderer console error]", msg.text().slice(0, 600));
    }
  });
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

  console.log("STEP create two local CLI sessions");
  const sessionA = await createSession("来源");
  const sessionB = await createSession("目标");
  assert.notEqual(sessionA, sessionB);
  const detailA = await getSession(sessionA);
  const detailB = await getSession(sessionB);
  assert.equal(detailA.session.agent, "claude");
  assert.equal(detailB.session.agent, "claude");
  result.sessions = { source: sessionA, target: sessionB };
  console.log(`PASS sessions source=${sessionA} target=${sessionB}`);

  console.log("STEP create command automation (cron every minute)");
  await openAutomationTab();
  const cmdSchedule = await createCommandSchedule();
  assert.equal(cmdSchedule.kind, "command");
  assert.equal(cmdSchedule.cron, "* * * * *");
  assert(cmdSchedule.nextRunAt, "command schedule nextRunAt missing");
  result.schedules.command = {
    id: cmdSchedule.id,
    cron: cmdSchedule.cron,
    nextRunAt: cmdSchedule.nextRunAt,
  };
  console.log(`PASS command schedule id=${cmdSchedule.id} next=${cmdSchedule.nextRunAt}`);

  console.log("STEP create prompt automation and run now with live model");
  const promptSchedule = await createPromptSchedule();
  result.schedules.prompt = {
    id: promptSchedule.id,
    cron: promptSchedule.cron,
    model: promptSchedule.model,
  };
  const promptRow = page.locator(
    `[data-testid="automation-row"][data-schedule-id="${promptSchedule.id}"]`,
  );
  await promptRow.getByTestId("automation-run").click();
  console.log("STEP clicked prompt run, url=", page.url());
  const completedPromptRun = await waitFor(
    "提示词自动化立即运行完成",
    async () => {
      const list = await listSchedules();
      const found = list.find((item) => item.id === promptSchedule.id);
      const run = found?.runs.find(
        (entry) => entry.trigger === "manual" && entry.status === "completed",
      );
      return run ?? null;
    },
    300_000,
    1000,
  );
  console.log("STEP prompt run settled, url=", page.url());
  assert(
    completedPromptRun.result?.includes("AUTO_PROMPT_OK"),
    `提示词自动化结果不含标记：${completedPromptRun.result}`,
  );
  assert(completedPromptRun.sessionId, "提示词自动化缺少会话 ID");
  const promptSessionDetail = await getSession(completedPromptRun.sessionId);
  assert(
    promptSessionDetail.session.title.includes("AUTO_PROMPT_OK"),
    `新会话标题未记录提示词：${promptSessionDetail.session.title}`,
  );
  assert.equal(promptSessionDetail.session.model, model);
  const promptStart = promptSessionDetail.events.find(
    (event) => event.type === "message_start",
  );
  assert(
    promptStart?.payload?.content?.includes("AUTO_PROMPT_OK"),
    "提示词自动化会话未记录原始提示词",
  );
  await waitFor(
    "提示词自动化 UI 更新完成并含运行记录",
    async () => {
      const text = (await promptRow.textContent()) ?? "";
      return text.includes("最近：已完成") && /运行记录 \([1-9]\d*\)/.test(text);
    },
    30_000,
    300,
  );
  // 立即运行成功后 UI 会自动展开该自动化的运行记录。
  await promptRow.getByTestId("automation-runs").waitFor({ timeout: 15_000 });
  const promptRunEl = promptRow.getByTestId("schedule-run").last();
  await promptRunEl.waitFor({ timeout: 15_000 });
  assert.equal(await promptRunEl.getAttribute("data-status"), "completed");
  const promptRunText = (await promptRunEl.textContent()) ?? "";
  assert(promptRunText.includes("AUTO_PROMPT_OK"), "运行记录未显示结果");
  assert(promptRunText.includes("手动"), "运行记录未显示手动触发");
  await page.screenshot({
    path: join(evidence, "desktop-automation-prompt-run.png"),
    animations: "disabled",
  });
  result.schedules.promptRun = {
    id: completedPromptRun.id,
    sessionId: completedPromptRun.sessionId,
    result: completedPromptRun.result,
    durationMs: completedPromptRun.durationMs,
  };
  console.log(
    `PASS prompt schedule run id=${completedPromptRun.id} session=${completedPromptRun.sessionId}`,
  );

  console.log("STEP open prompt run session from run record");
  await promptRow.getByTestId("schedule-run-open-session").last().click();
  await page
    .locator(
      `[data-testid="local-cli-pane"][data-session-id="${completedPromptRun.sessionId}"]`,
    )
    .waitFor({ timeout: 30_000 });
  console.log("PASS opened prompt run session");

  console.log("STEP archive and unarchive prompt schedule");
  await openAutomationTab();
  const promptRowAfter = page.locator(
    `[data-testid="automation-row"][data-schedule-id="${promptSchedule.id}"]`,
  );
  await waitFor(
    "提示词自动化回到活动列表",
    async () => (await promptRowAfter.count()) === 1,
    15_000,
    300,
  );
  await promptRowAfter.getByTestId("automation-archive").click();
  await waitFor(
    "提示词自动化归档",
    async () => {
      const list = await listSchedules();
      const found = list.find((item) => item.id === promptSchedule.id);
      return found?.archived === true && found.enabled === false;
    },
    15_000,
    300,
  );
  await page
    .getByTestId("automation-archived-toggle")
    .filter({ hasText: "已归档 (1)" })
    .waitFor({ timeout: 15_000 });
  await page.getByTestId("automation-archived-toggle").click();
  const archivedRow = page.locator(
    `[data-testid="automation-row"][data-schedule-id="${promptSchedule.id}"]`,
  );
  await archivedRow.waitFor({ timeout: 15_000 });
  assert.equal(await archivedRow.getAttribute("data-state"), "已归档");
  await archivedRow.getByTestId("automation-archive").click();
  const unarchived = await waitFor(
    "提示词自动化取消归档",
    async () => {
      const list = await listSchedules();
      const found = list.find((item) => item.id === promptSchedule.id);
      return found && found.archived === false && found.enabled === false
        ? found
        : null;
    },
    15_000,
    300,
  );
  assert.equal(unarchived.archived, false);
  console.log("PASS archive/unarchive");

  console.log("STEP interconnect: dispatch task A -> B and wait delivery back to A");
  await page.getByTestId("local-cli-tab-interconnect").click();
  await page.getByTestId("interconnect-panel").waitFor({ timeout: 30_000 });
  await page
    .locator('[data-testid="interconnect-session"]')
    .first()
    .waitFor({ timeout: 30_000 });
  await page.getByTestId("interconnect-from").selectOption(sessionA);
  await page.getByTestId("interconnect-to").selectOption(sessionB);
  const taskPrompt = "请只回复：INTERCONNECT_OK。不要使用任何工具。";
  await page.getByTestId("interconnect-prompt").fill(taskPrompt);
  await page.getByTestId("interconnect-submit").click();
  const taskEl = page.getByTestId("interconnect-task").first();
  await taskEl.waitFor({ timeout: 30_000 });
  const settledTask = await waitFor(
    "会话互联任务完成并回传",
    async () => {
      const tasks = await listTasks();
      const task = tasks.find((entry) => entry.prompt === taskPrompt);
      if (!task) return null;
      return task.status === "completed" && task.delivered === true
        ? task
        : null;
    },
    300_000,
    1000,
  );
  assert(settledTask.result?.includes("INTERCONNECT_OK"), "目标会话结果缺少标记");
  assert(settledTask.deliveryTurnId, "任务缺少回传轮 ID");
  await waitFor(
    "任务 UI 更新为已完成并回传",
    async () => {
      const status = await taskEl.getAttribute("data-status");
      const text = (await taskEl.textContent()) ?? "";
      return status === "completed" && text.includes("结果已回传");
    },
    30_000,
    500,
  );
  const sourceDetail = await waitFor(
    "来源会话记录任务结果回传",
    async () => {
      const detail = await getSession(sessionA);
      const start = detail.events.find(
        (event) =>
          event.type === "message_start" &&
          event.turn_id === settledTask.deliveryTurnId,
      );
      const startContent = start?.payload?.content ?? "";
      const end = detail.events.find(
        (event) =>
          event.type === "message_end" &&
          event.turn_id === settledTask.deliveryTurnId,
      );
      return startContent.includes("【会话任务结果回传】") && end ? detail : null;
    },
    60_000,
    500,
  );
  const targetDetail = await getSession(sessionB);
  assert(
    targetDetail.events.some(
      (event) =>
        event.type === "message_start" &&
        event.turn_id === settledTask.turnId &&
        event.payload?.content === taskPrompt,
    ),
    "目标会话未收到任务消息",
  );
  const deliveryStart = sourceDetail.events.find(
    (event) =>
      event.type === "message_start" &&
      event.turn_id === settledTask.deliveryTurnId,
  );
  const deliveryContent =
    deliveryStart?.type === "message_start"
      ? deliveryStart.payload.content
      : "";
  assert(deliveryContent.includes("状态：已完成"), "回传消息状态不正确");
  assert(deliveryContent.includes("INTERCONNECT_OK"), "回传消息缺少任务结果");
  assert(deliveryContent.includes(sessionB), "回传消息缺少目标会话引用");
  await page.screenshot({
    path: join(evidence, "desktop-interconnect.png"),
    animations: "disabled",
  });
  result.task = {
    id: settledTask.id,
    fromSessionId: sessionA,
    toSessionId: sessionB,
    turnId: settledTask.turnId,
    deliveryTurnId: settledTask.deliveryTurnId,
    result: settledTask.result,
    deliveryStart: deliveryContent.slice(0, 400),
  };
  console.log(
    `PASS interconnect task=${settledTask.id} deliveryTurn=${settledTask.deliveryTurnId}`,
  );

  console.log("STEP wait scheduled command run at next minute");
  await openAutomationTab();
  const scheduledRun = await waitFor(
    "命令自动化定时触发",
    async () => {
      const list = await listSchedules();
      const found = list.find((item) => item.id === cmdSchedule.id);
      const run = found?.runs.find(
        (entry) =>
          entry.trigger === "schedule" &&
          entry.status === "completed" &&
          (entry.output ?? "").includes("AUTO_E2E_OK"),
      );
      return run ?? null;
    },
    180_000,
    1000,
  );
  assert.equal(scheduledRun.exitCode, 0);
  assert(scheduledRun.output?.includes("AUTO_E2E_OK"));
  assert(scheduledRun.durationMs !== undefined);
  const cmdRow = page.locator(
    `[data-testid="automation-row"][data-schedule-id="${cmdSchedule.id}"]`,
  );
  await waitFor(
    "命令自动化 UI 更新完成并含定时运行记录",
    async () => {
      const text = (await cmdRow.textContent()) ?? "";
      return text.includes("最近：已完成") && /运行记录 \([1-9]\d*\)/.test(text);
    },
    30_000,
    300,
  );
  await cmdRow.getByTestId("automation-runs-toggle").click();
  await cmdRow.getByTestId("automation-runs").waitFor({ timeout: 15_000 });
  const scheduledEl = cmdRow
    .locator('[data-testid="schedule-run"][data-status="completed"]')
    .filter({ hasText: "定时" })
    .first();
  await scheduledEl.waitFor({ timeout: 15_000 });
  const scheduledText = (await scheduledEl.textContent()) ?? "";
  assert(scheduledText.includes("退出码 0"), "运行记录未显示退出码 0");
  assert(scheduledText.includes("AUTO_E2E_OK"), "运行记录未显示命令输出");
  await page.screenshot({
    path: join(evidence, "desktop-automation-scheduled.png"),
    animations: "disabled",
  });
  console.log(`PASS scheduled command run id=${scheduledRun.id}`);

  console.log("STEP manual run command automation again");
  await cmdRow.getByTestId("automation-run").click();
  const manualRun = await waitFor(
    "命令自动化手动运行",
    async () => {
      const list = await listSchedules();
      const found = list.find((item) => item.id === cmdSchedule.id);
      const run = found?.runs.find(
        (entry) =>
          entry.trigger === "manual" &&
          entry.status === "completed" &&
          entry.id !== scheduledRun.id,
      );
      return run ?? null;
    },
    60_000,
    500,
  );
  assert.equal(manualRun.exitCode, 0);
  result.schedules.commandRuns = {
    scheduled: {
      id: scheduledRun.id,
      at: scheduledRun.at,
      output: scheduledRun.output,
      exitCode: scheduledRun.exitCode,
      durationMs: scheduledRun.durationMs,
    },
    manual: {
      id: manualRun.id,
      at: manualRun.at,
      output: manualRun.output,
      exitCode: manualRun.exitCode,
    },
  };
  console.log(`PASS manual command run id=${manualRun.id}`);

  console.log("STEP verify persisted automation files");
  const automationDir = join(userData, "cli-sessions", "automation");
  const schedulesFile = join(automationDir, "schedules.json");
  const tasksFile = join(automationDir, "tasks.json");
  assert(existsSync(schedulesFile), "schedules.json missing");
  assert(existsSync(tasksFile), "tasks.json missing");
  const persistedSchedules = JSON.parse(readFileSync(schedulesFile, "utf-8"));
  const persistedTasks = JSON.parse(readFileSync(tasksFile, "utf-8"));
  assert(
    persistedSchedules.schedules.some((item) => item.id === cmdSchedule.id),
    "命令自动化未落盘",
  );
  assert(
    persistedSchedules.schedules.some(
      (item) => item.id === promptSchedule.id && item.runs.length >= 1,
    ),
    "提示词自动化运行记录未落盘",
  );
  assert(
    persistedTasks.tasks.some(
      (item) => item.id === settledTask.id && item.delivered === true,
    ),
    "会话互联任务未落盘",
  );
  result.persisted = {
    schedules: persistedSchedules.schedules.length,
    tasks: persistedTasks.tasks.length,
    schedulesFile,
    tasksFile,
  };
  console.log("PASS persisted files");

  assert.equal(result.page_errors.length, 0, "存在渲染进程错误");
  result.passed = true;
  console.log("LOCAL_CLI_AUTOMATION_DESKTOP_PASS");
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
