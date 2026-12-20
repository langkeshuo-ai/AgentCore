// 本地 CLI × Magpie 模型链路真实桌面实测：用 Playwright 启动真实构建产物
// （out/main/index.js + out/preload），在一次性 profile 里：
//   1) 只读拉取真实 Magpie 目录（状态卡片 / 版本 / 模型数 / 刷新），
//      用统一免费模型分别完成 Claude Code 与 Codex 的真实轮次（文本 + 工具调用尝试），
//      并校验 cli-sessions 落盘的模型为原始完整 Magpie ID、事件流含 content_delta / 工具事件；
//      同时注入旧 ANTHROPIC_* / OPENAI_* / CODEX_API_KEY 作为「不会回落旧凭据」的哨兵。
//   2) 用临时假 Magpie（XDG_CONFIG_HOME 指向临时 settings.json）验证 401 与目录缺少所选模型时
//      在 spawn 前明确失败且不创建会话。
//
// 用法：
//   pnpm -C apps/desktop build
//   node apps/desktop/scripts/verify-local-cli-magpie-desktop.mjs --model=<完整模型 ID> --evidence=<目录>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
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
  mkdtempSync(join(tmpdir(), "agentcore-local-cli-magpie-"));
mkdirSync(evidence, { recursive: true });

const MISSING_MESSAGE =
  "请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。";
const REQUIRED_MESSAGE = "请从 Magpie 当前目录选择聊天模型。";
const AUTH_MESSAGE = "Magpie 拒绝了连接，请在 Magpie 中检查访问权限。";

const firstPrompt =
  "请只回复这句话，不要解释，不要使用任何工具：本地 CLI Magpie 已连通。";
const toolPrompt =
  "请使用 shell/Bash 工具执行 echo MAGPIE_TOOL_OK，然后只回复命令的输出，不要解释。";

const result = {
  passed: false,
  model,
  evidence,
  startedAt: new Date().toISOString(),
  phases: {},
  page_errors: [],
};

function prepareProfile(tag) {
  const runRoot = mkdtempSync(join(evidence, `profile-${tag}-`));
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
  return { runRoot, userData, workspace, bootstrap };
}

async function launchApp(profile, extraEnv = {}) {
  const env = {
    ...process.env,
    NODE_ENV: "production",
    AGENTCORE_SIDECAR_RELOAD: "0",
    ...extraEnv,
  };
  delete env.ELECTRON_RENDERER_URL;
  // 宿主的 shell 可能带 ELECTRON_RUN_AS_NODE=1，会让 Electron 退化成 Node，Playwright 无法握手。
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    args: [profile.bootstrap],
    cwd: desktop,
    env,
    timeout: 150_000,
  });
  const page = await app.firstWindow({ timeout: 150_000 });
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
  return { app, page };
}

function readSessionsIndex(profile) {
  const file = join(profile.userData, "cli-sessions", "index.json");
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, "utf-8")).sessions ?? [];
}

async function sendAndWait(page, turnCount, prompt, timeout = 240_000) {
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

function summarizeRecords(jsonlPath) {
  const records = readFileSync(jsonlPath, "utf-8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const counts = {};
  for (const record of records) {
    counts[record.type] = (counts[record.type] ?? 0) + 1;
  }
  const messageEnd = records.find((record) => record.type === "message_end");
  return {
    count: records.length,
    counts,
    seqContiguous: records.every((record, index) => record.seq === index + 1),
    finishReason: messageEnd?.payload?.finish_reason ?? null,
    toolEvents: records
      .filter((record) =>
        record.type === "tool_use_start" || record.type === "tool_use_end",
      )
      .map((record) => ({
        type: record.type,
        name: record.payload?.name ?? record.payload?.tool_name ?? null,
      })),
    errors: records
      .filter((record) => record.type === "error")
      .map((record) => record.payload),
  };
}

async function phaseRealMagpie() {
  const profile = prepareProfile("real");
  const { app, page } = await launchApp(profile, {
    // 旧凭据哨兵：Magpie 模式应忽略它们；若回落旧配置会因死端口 / 无效密钥失败。
    ANTHROPIC_API_KEY: "sk-lcamt-kf-gyvlzp-wxgt-mo-cvzt",
    ANTHROPIC_AUTH_TOKEN: "old-token-pgsado-oxbrq-rnzk",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
    OPENAI_API_KEY: "sk-fit-evnh-bqg-wmrgsi-flmo-hx",
    CODEX_API_KEY: "sk-zqyf-nmz-jc-vbafqd-ruar-zyr",
  });
  const phase = {
    evidenceDir: evidence,
    credentialsSentinel: [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL=http://127.0.0.1:1",
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
    ],
    agents: [],
  };
  try {
    await page.getByRole("button", { name: "新建会话" }).click();
    await page
      .locator('[data-testid="magpie-status-card"][data-state="ready"]')
      .waitFor({ timeout: 30_000 });
    const status = await page.evaluate(() => window.localCliApi.magpieStatus());
    const catalog = await page.evaluate(() => window.localCliApi.listModels());
    const refreshed = await page.evaluate(() =>
      window.localCliApi.refreshMagpie(),
    );
    assert.equal(status.state, "ready");
    assert.equal(catalog.status.state, "ready");
    assert.equal(refreshed.status.state, "ready");
    const freeModel = catalog.models.find((row) => row.id === model);
    assert(freeModel, `模型 ${model} 不在真实 Magpie 目录中`);
    phase.status = status;
    phase.catalogCount = catalog.models.length;
    phase.freeModel = freeModel;
    phase.modelIds = catalog.models.map((row) => row.id);
    const cardText = {
      state: await page
        .getByTestId("magpie-status-card")
        .getAttribute("data-state"),
      version: await page.getByTestId("magpie-version").textContent(),
      count: await page.getByTestId("magpie-model-count").textContent(),
      origin: await page.getByTestId("magpie-origin").textContent().catch(() => null),
      message: await page.getByTestId("magpie-status-message").textContent(),
    };
    phase.card = cardText;
    assert.equal(cardText.state, "ready");
    assert(cardText.version?.includes(status.version ?? "~"));
    assert(cardText.count?.includes(String(catalog.models.length)));
    const optionText = await page.evaluate((target) => {
      const select = document.querySelector('[data-testid="local-cli-model"]');
      const option = [...(select?.options ?? [])].find((o) => o.value === target);
      return option?.textContent ?? null;
    }, model);
    phase.optionLabel = optionText;
    assert(optionText, "模型下拉缺少目标模型");
    assert(optionText.includes(freeModel.displayName));
    await page.screenshot({
      path: join(evidence, "electron-magpie-catalog.png"),
      animations: "disabled",
    });
    console.log(
      `STEP real Magpie status=${status.state} version=${status.version} origin=${status.origin} models=${catalog.models.length}`,
    );
    console.log(`STEP option label: ${optionText}`);

    for (const agent of ["claude", "codex"]) {
      console.log(`STEP create ${agent} session via Magpie`);
      if ((await page.getByTestId("local-cli-model").count()) === 0) {
        await page.getByRole("button", { name: "新建会话" }).click();
        await page
          .locator('[data-testid="magpie-status-card"][data-state="ready"]')
          .waitFor({ timeout: 30_000 });
      }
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
        new URL(page.url()).hash.match(/\/local-cli\/([0-9a-f-]{36})/)?.[1] ??
        "";
      await page.getByRole("button", { name: "创建会话" }).click();
      await page.waitForFunction(
        (prev) => {
          const match = window.location.hash.match(
            /#\/local-cli\/([0-9a-f-]{36})/,
          );
          return Boolean(match && match[1] && match[1] !== prev);
        },
        previousId,
        { timeout: 60_000 },
      );
      await page.getByLabel("消息").waitFor();
      const sessionId =
        new URL(page.url()).hash.match(/\/local-cli\/([0-9a-f-]{36})/)?.[1];
      assert(sessionId, "session id missing from URL");
      assert.notEqual(sessionId, previousId, "未进入新建的会话");

      const entry = { agent, sessionId };
      const firstStarted = Date.now();
      const first = await sendAndWait(page, 1, firstPrompt);
      entry.first = {
        ...first,
        elapsedMs: Date.now() - firstStarted,
      };
      console.log(
        `STEP ${agent} turn1 -> ${first.status} (${Date.now() - firstStarted}ms): ${first.content.slice(0, 80)}`,
      );
      assert.equal(first.status, "已完成", `${agent} 第一轮未完成: ${first.status}`);

      const toolStarted = Date.now();
      const tool = await sendAndWait(page, 2, toolPrompt);
      entry.tool = { ...tool, elapsedMs: Date.now() - toolStarted };
      console.log(
        `STEP ${agent} turn2(tool) -> ${tool.status} (${Date.now() - toolStarted}ms): ${tool.content.slice(0, 120)}`,
      );

      const meta = readSessionsIndex(profile).find(
        (row) => row.id === sessionId,
      );
      assert(meta, "会话未落盘 cli-sessions/index.json");
      entry.meta = {
        agent: meta.agent,
        model: meta.model,
        nativeSessionId: meta.nativeSessionId ?? null,
        turnCount: meta.turnCount,
        lastStatus: meta.lastStatus,
      };
      assert.equal(meta.agent, agent);
      assert.equal(
        meta.model,
        model,
        `数据库应保存原始完整 Magpie ID，实际 ${meta.model}`,
      );
      assert(!String(meta.model).includes("[1m]"));

      const jsonlPath = join(
        profile.userData,
        "cli-sessions",
        "events",
        `${sessionId}.jsonl`,
      );
      assert(existsSync(jsonlPath), "JSONL 事件文件缺失");
      entry.jsonlPath = jsonlPath;
      entry.events = summarizeRecords(jsonlPath);
      assert(entry.events.seqContiguous, "JSONL seq 不连续");
      assert((entry.events.counts.message_start ?? 0) === 2, "应有 2 个 message_start");
      assert((entry.events.counts.content_delta ?? 0) > 0, "缺少流式 content_delta");
      assert(entry.events.finishReason, "缺少 message_end.finish_reason");
      await page.screenshot({
        path: join(evidence, `electron-magpie-${agent}.png`),
        animations: "disabled",
      });
      phase.agents.push(entry);
    }

    // spawn 前失败：空模型 / 不在目录的模型（走真实 IPC，不创建会话）。
    const before = readSessionsIndex(profile).length;
    const emptyModelError = await page.evaluate(
      async ({ agent, cwd }) => {
        try {
          await window.localCliApi.createSession({ agent, cwd, model: "" });
          return null;
        } catch (error) {
          return error?.message ?? String(error);
        }
      },
      { agent: "claude", cwd: profile.workspace },
    );
    const missingModelError = await page.evaluate(
      async ({ agent, cwd, badModel }) => {
        try {
          await window.localCliApi.createSession({
            agent,
            cwd,
            model: badModel,
          });
          return null;
        } catch (error) {
          return error?.message ?? String(error);
        }
      },
      {
        agent: "claude",
        cwd: profile.workspace,
        badModel: "qa/missing-from-real-catalog",
      },
    );
    const after = readSessionsIndex(profile).length;
    phase.rejects = { emptyModelError, missingModelError, before, after };
    assert(emptyModelError?.includes(REQUIRED_MESSAGE), `空模型错误: ${emptyModelError}`);
    assert(missingModelError?.includes(MISSING_MESSAGE), `缺模型错误: ${missingModelError}`);
    assert.equal(after, before, "校验失败不应创建会话");
    console.log(
      `PASS real Magpie phase: agents=${phase.agents.length} rejects recorded`,
    );
  } finally {
    await app.close().catch(() => {});
  }
  return phase;
}

async function startFakeMagpie(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  return { server, port: address.port, close: () => new Promise((r) => server.close(() => r())) };
}

async function launchWithFakeMagpie(tag, profile, port) {
  const xdg = join(profile.runRoot, "xdg");
  mkdirSync(join(xdg, "magpie"), { recursive: true });
  writeFileSync(join(xdg, "magpie", "settings.json"), JSON.stringify({ port }));
  return launchApp(profile, { XDG_CONFIG_HOME: xdg });
}

async function phaseFakeAuthRequired() {
  const fake = await startFakeMagpie((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
  });
  const profile = prepareProfile("auth");
  const phase = { fakePort: fake.port };
  try {
    const { app, page } = await launchWithFakeMagpie("auth", profile, fake.port);
    try {
      await page.getByRole("button", { name: "新建会话" }).click();
      await page
        .locator('[data-testid="magpie-status-card"][data-state="auth_required"]')
        .waitFor({ timeout: 30_000 });
      const status = await page.evaluate(() => window.localCliApi.magpieStatus());
      phase.status = status;
      phase.message = await page.getByTestId("magpie-status-message").textContent();
      phase.createDisabled = await page
        .getByRole("button", { name: "创建会话" })
        .isDisabled();
      phase.modelDisabled = await page.getByTestId("local-cli-model").isDisabled();
      assert.equal(status.state, "auth_required");
      assert.equal(phase.message, AUTH_MESSAGE);
      assert.equal(phase.createDisabled, true);
      assert.equal(phase.modelDisabled, true);
      const ipcError = await page.evaluate(
        async ({ agent, cwd, target }) => {
          try {
            await window.localCliApi.createSession({
              agent,
              cwd,
              model: target,
            });
            return null;
          } catch (error) {
            return error?.message ?? String(error);
          }
        },
        { agent: "claude", cwd: profile.workspace, target: model },
      );
      phase.ipcError = ipcError;
      assert(ipcError?.includes(AUTH_MESSAGE), `IPC 错误: ${ipcError}`);
      phase.sessionsAfter = readSessionsIndex(profile).length;
      const before = phase.sessionsAfter;
      assert.equal(before, 0, "连接被拒时不应创建会话");
      await page.screenshot({
        path: join(evidence, "electron-magpie-auth-required.png"),
        animations: "disabled",
      });
      console.log(`PASS fake Magpie auth_required: ${phase.message}`);
    } finally {
      await app.close().catch(() => {});
    }
  } finally {
    await fake.close();
  }
  return phase;
}

async function phaseFakeMissingModel() {
  const fakeModelRow = {
    id: "fake/other-model",
    display_name: "Fake Other Model",
    owned_by: "fake",
    context_length: 128000,
    max_output_tokens: 4096,
    tool_call: true,
    reasoning: true,
    reasoning_levels: ["low", "high"],
    native_endpoints: ["/v1/chat/completions"],
    pricing: null,
    modalities: { input: ["text"] },
  };
  const fake = await startFakeMagpie((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    res.setHeader("Content-Type", "application/json");
    if (path === "/api/hello") {
      res.end(JSON.stringify({ name: "magpie", version: "0.0.0-fake" }));
      return;
    }
    if (path === "/v1/models") {
      res.end(JSON.stringify({ object: "list", data: [fakeModelRow] }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: "not found" }));
  });
  const profile = prepareProfile("missing");
  const phase = { fakePort: fake.port };
  try {
    const { app, page } = await launchWithFakeMagpie(
      "missing",
      profile,
      fake.port,
    );
    try {
      await page.getByRole("button", { name: "新建会话" }).click();
      await page
        .locator('[data-testid="magpie-status-card"][data-state="ready"]')
        .waitFor({ timeout: 30_000 });
      const catalog = await page.evaluate(() => window.localCliApi.listModels());
      phase.catalogIds = catalog.models.map((row) => row.id);
      assert.deepEqual(phase.catalogIds, ["fake/other-model"]);
      phase.options = await page.evaluate(() => {
        const select = document.querySelector('[data-testid="local-cli-model"]');
        return [...(select?.options ?? [])].map((o) => ({ value: o.value, label: o.textContent }));
      });
      assert(!phase.options.some((option) => option.value === model));
      const ipcError = await page.evaluate(
        async ({ agent, cwd, target }) => {
          try {
            await window.localCliApi.createSession({
              agent,
              cwd,
              model: target,
            });
            return null;
          } catch (error) {
            return error?.message ?? String(error);
          }
        },
        { agent: "codex", cwd: profile.workspace, target: model },
      );
      phase.ipcError = ipcError;
      phase.sessionsAfter = readSessionsIndex(profile).length;
      assert(ipcError?.includes(MISSING_MESSAGE), `IPC 错误: ${ipcError}`);
      assert.equal(phase.sessionsAfter, 0, "目录缺模型时不应创建会话");
      phase.version = await page.getByTestId("magpie-version").textContent();
      assert(phase.version?.includes("0.0.0-fake"));
      await page.screenshot({
        path: join(evidence, "electron-magpie-missing-model.png"),
        animations: "disabled",
      });
      console.log(
        `PASS fake Magpie missing model: sessions=${phase.sessionsAfter} error=${phase.ipcError}`,
      );
    } finally {
      await app.close().catch(() => {});
    }
  } finally {
    await fake.close();
  }
  return phase;
}

try {
  result.phases.real = await phaseRealMagpie();
  result.phases.auth_required = await phaseFakeAuthRequired();
  result.phases.missing_model = await phaseFakeMissingModel();
  assert.equal(result.page_errors.length, 0, `page errors: ${result.page_errors.join("; ")}`);
  result.passed = true;
  console.log("LOCAL_CLI_MAGPIE_DESKTOP_PASS");
} catch (error) {
  result.error = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(result.error);
} finally {
  result.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, "magpie-desktop-result.json"), JSON.stringify(result, null, 2));
  console.log(`EVIDENCE ${join(evidence, "magpie-desktop-result.json")}`);
  process.exitCode = result.passed ? 0 : 1;
}
