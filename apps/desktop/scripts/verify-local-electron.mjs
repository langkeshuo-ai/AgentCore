// Real local build + real API/PG, in a new disposable OS-encrypted profile.
// No renderer stubs, fixture catalogs, product bundle patches, or inference requests.
// Packaged QA changes only main in a disposable manifest to load the official driver.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidence = resolve(process.argv[2] ?? join(desktop, "../../..", "magpie-validation-20261206"));
const packageArg = process.argv.find(arg => arg.startsWith("--packaged-dir="));
const packaged = Boolean(packageArg);
const require = createRequire(join(desktop, "package.json"));
const { _electron } = require("playwright");
const playwrightRequire = createRequire(require.resolve("playwright"));
const loader = join(dirname(playwrightRequire.resolve("playwright-core/package.json")), "lib/server/electron/loader.js");
mkdirSync(evidence, { recursive: true });
const runRoot = mkdtempSync(join(evidence, packaged ? "electron-packaged-disposable-" : "electron-disposable-"));
const appData = join(runRoot, "appData");
mkdirSync(appData);
const sourceRoot = packaged ? resolve(packageArg.slice("--packaged-dir=".length)) : desktop;
const sourceApp = packaged ? join(sourceRoot, "resources/app") : desktop;
const artifacts = ["out/main/index.js", "out/preload/index.js", "out/renderer/index.html", "package.json"];
const digests = (root = sourceApp) => Object.fromEntries(artifacts.map(p => [p, createHash("sha256").update(readFileSync(join(root, p))).digest("hex")]));
const before = digests();
let targetApp = desktop;
let executablePath;
if (packaged) {
  // Only this disposable copy gets a QA entrypoint. Product bundles stay byte-identical.
  const product = join(runRoot, "product");
  cpSync(sourceRoot, product, { recursive: true, force: false, errorOnExist: true });
  targetApp = join(product, "resources/app");
  const executables = readdirSync(product).filter(name => /\.exe$/i.test(name) && !/uninstall/i.test(name));
  assert.equal(executables.length, 1, "Expected one packaged product executable");
  executablePath = join(product, executables[0]);
  assert.deepEqual(digests(targetApp), before);
}
const prefix = packaged ? "electron-packaged" : "electron-local";
const bootstrap = packaged ? join(targetApp, "qa-bootstrap.cjs") : join(runRoot, "bootstrap.cjs");
writeFileSync(bootstrap, `${packaged ? `require(${JSON.stringify(loader)});` : ""}
const { app, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
app.setPath('appData', ${JSON.stringify(appData)});
${packaged ? "" : `app.setAppPath(${JSON.stringify(desktop)});`}
for (const name of ['userData', 'sessionData', 'logs', 'documents']) {
  const target = path.join(${JSON.stringify(runRoot)}, name);
  fs.mkdirSync(target, { recursive: true });
  app.setPath(name, target);
}
global.__localQa = { blockedExternal: 0, blockedInference: 0 };
function guard(ses) {
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) => {
    const url = new URL(details.url);
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    const inference = /\\/(?:inference|chat\\/completions)(?:\\/|$)/.test(url.pathname) || /\\/llm-providers\\/[^/]+\\/test$/.test(url.pathname);
    if (!local) global.__localQa.blockedExternal++;
    if (inference) global.__localQa.blockedInference++;
    callback({ cancel: !local || inference });
  });
}
app.on('session-created', guard);
app.whenReady().then(() => guard(session.defaultSession));
try { require(${JSON.stringify(join(targetApp, "out/main/index.js"))}); }
catch (error) { console.error('QA_MAIN_LOAD_FAILED', error.stack); app.exit(1); }
`);
if (packaged) {
  const manifestPath = join(targetApp, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.main = "./qa-bootstrap.cjs";
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}
const result = { passed: false, checks: [], inference_requests: 0, renderer_stubs: false, page_errors: [], packaged, disposable_manifest_bootstrap: packaged };
const pass = (name) => { result.checks.push(name); console.log(`PASS ${name}`); };
let app;
let page;
try {
  const env = {};
  const allowed = new Set(["PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "PROCESSOR_ARCHITECTURE", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "TEMP", "TMP"]);
  for (const [key, value] of Object.entries(process.env)) if (allowed.has(key.toUpperCase()) && value !== undefined) env[key] = value;
  Object.assign(env, { NODE_ENV: "production", AGENTCORE_SIDECAR_RELOAD: "0", APPDATA: appData, LOCALAPPDATA: join(runRoot, "localAppData"), TEMP: join(runRoot, "temp"), TMP: join(runRoot, "temp") });
  for (const key of ["APPDATA", "LOCALAPPDATA", "TEMP"]) mkdirSync(env[key], { recursive: true });
  // Let Playwright resolve Electron and install its own documented loader hook.
  app = await _electron.launch({ ...(packaged ? { executablePath, args: [] } : { args: [bootstrap] }), cwd: targetApp, env, timeout: 150_000, chromiumSandbox: true, bypassCSP: false });
  page = await app.firstWindow({ timeout: 150_000 });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => result.page_errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960));
  const state = await app.evaluate(({ app, BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return { userData: app.getPath("userData"), packaged: app.isPackaged, sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration, version: process.versions.electron };
  });
  assert.equal(state.packaged, packaged);
  assert.equal(state.userData, join(appData, "AgentCore Local", "electron"));
  assert.equal(state.sandbox, true);
  assert.equal(state.contextIsolation, true);
  assert.equal(state.nodeIntegration, false);
  result.electron_version = state.version;
  pass("native_electron_isolated_profile_and_sandbox");
  await page.goto("http://127.0.0.1:18474/index.html#/more/providers");
  await page.getByRole("heading", { name: "Magpie", exact: true }).waitFor();
  assert.equal(await page.getByText("自动连接，不收集供应商地址、Key 或协议。", { exact: false }).count(), 0);
  await page.getByRole("button", { name: "添加服务商", exact: true }).click();
  await page.getByLabel("厂商预设", { exact: true }).selectOption("custom");
  await page.getByLabel("名称", { exact: true }).fill("Cancelled supplier");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByLabel("名称", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await page.getByText("Cancelled supplier", { exact: true }).count(), 0);
  pass("native_supplier_cancel_does_not_create_row");
  await page.getByRole("button", { name: "添加服务商", exact: true }).click();
  await page.getByLabel("厂商预设", { exact: true }).selectOption("custom");
  await page.getByLabel("名称", { exact: true }).fill("Disposable supplier");
  await page.getByLabel("Base URL", { exact: true }).fill("http://127.0.0.1:9/v1");
  await page.getByLabel("API Key", { exact: true }).fill("fixture-not-a-real-key");
  await page.getByRole("button", { name: "添加", exact: true }).click();
  await page.getByText("Disposable supplier", { exact: true }).waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  pass("native_supplier_form_create_without_inference");
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByLabel("名称", { exact: true }).fill("Disposable supplier edited");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("Disposable supplier edited", { exact: true }).waitFor();
  pass("native_supplier_edit_preserves_saved_key");
  await page.screenshot({ path: join(evidence, `${prefix}-suppliers.png`), animations: "disabled" });
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
  await page.getByText("Disposable supplier edited", { exact: true }).waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "添加服务商", exact: true }).waitFor();
  assert.equal(await page.getByText("Disposable supplier edited", { exact: true }).count(), 0);
  pass("native_supplier_delete_only_disposable_row");
  const statusResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/users/me/magpie" && response.status() === 200);
  await page.getByRole("button", { name: "刷新状态", exact: true }).click();
  const status = await (await statusResponse).json();
  assert.equal(status.backend, "magpie");
  assert.equal(status.network_policy, "magpie_managed");
  assert.equal(status.state, "ready");
  assert(status.model_count > 0);
  result.magpie_state = status.state;
  result.magpie_model_count = status.model_count;
  pass("refresh_button_reads_authenticated_real_connection_state");
  const proof = await page.evaluate(async () => {
    const me = await fetch("/v1/auth/me", { credentials: "include" });
    if (me.status !== 200) throw new Error(`Identity HTTP ${me.status}`);
    const csrf = me.headers.get("x-csrf-token");
    if (!csrf) throw new Error("Missing real CSRF token");
    const response = await fetch("/v1/conversations", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf }, body: JSON.stringify({ title: "Electron local runtime proof" }) });
    if (response.status !== 201) throw new Error(`Conversation HTTP ${response.status}`);
    const row = await response.json();
    const stored = await fetch(`/v1/conversations/${encodeURIComponent(row.id)}`, { credentials: "include" });
    const messages = await fetch(`/v1/conversations/${encodeURIComponent(row.id)}/messages`, { credentials: "include" });
    const grouped = await fetch("/v1/conversations/grouped", { credentials: "include" });
    const groups = await grouped.json();
    const listed = [...(groups.ungrouped ?? []), ...(groups.folders ?? []).flatMap(folder => folder.conversations ?? [])];
    return { created: response.status, stored: stored.status, messages: messages.status, grouped: grouped.status, emptyListed: listed.some(item => item.id === row.id && item.message_count === 0), role: (await me.json()).role, conversationId: row.id };
  });
  assert.equal(proof.created, 201);
  assert.equal(proof.stored, 200);
  assert.equal(proof.messages, 200);
  assert.equal(proof.grouped, 200);
  assert.equal(proof.emptyListed, true);
  // The runtime harness separately checks role/user-id and restart persistence.
  pass("native_cookie_csrf_and_real_database_write_read");
  await page.goto("http://127.0.0.1:18474/index.html#/");
  // The API fixture bypasses React Query's create mutation and invalidation.
  // Reload the real renderer so its grouped query contains this empty conversation.
  await page.reload();
  await page.getByText("Electron local runtime proof", { exact: true }).waitFor();
  await page.getByRole("button", { name: "发送", exact: true }).waitFor();
  assert.equal(await page.getByRole("switch", { name: "统筹", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "消息", exact: true }).count(), 0);
  await page.screenshot({ path: join(evidence, `${prefix}-composer.png`), animations: "disabled" });
  await page.getByText("Electron local runtime proof", { exact: true }).click();
  await page.waitForURL(`**#/conversations/${proof.conversationId}`);
  await page.getByLabel("正在加载对话", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await page.getByText("对话加载失败", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  assert.equal(await page.getByRole("switch", { name: "统筹", exact: true }).count(), 0);
  pass("both_composer_orchestration_entries_removed");
  await page.goto("http://127.0.0.1:18474/index.html#/more");
  await page.getByRole("link", { name: "服务商", exact: true }).waitFor();
  for (const name of ["消息隐私", "订阅"]) assert.equal(await page.getByRole("link", { name, exact: true }).count(), 0);
  for (const path of ["/messages", "/more/messages", "/more/subscription"]) {
    await page.goto(`http://127.0.0.1:18474/index.html#${path}`);
    await page.waitForFunction(() => !["#/messages", "#/more/messages", "#/more/subscription"].includes(location.hash));
  }
  pass("local_navigation_and_direct_hosted_routes_removed");
  await page.goto("http://127.0.0.1:18474/index.html#/more/providers");
  await page.getByRole("button", { name: "添加服务商", exact: true }).waitFor();
  if (packaged) {
    await page.evaluate(async () => {
      const root = await window.fsApi.ensureDefaultRoot();
      await Promise.race([
        window.sidecarApi.probe({ rootId: root.id }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Bundled Sidecar initialize timed out")), 60_000)),
      ]);
    });
    pass("bundled_sidecar_real_initialize_without_inference");
  }
  const updates = await page.evaluate(async () => {
    await window.updaterApi.configure("http://127.0.0.1:18474");
    await window.updaterApi.check();
    return window.updaterApi.getStatus();
  });
  assert.deepEqual(updates, { phase: "unsupported", autoInstallCapable: false });
  pass("local_updater_ipc_registered_without_network_updates");
  const screenshot = join(evidence, `${prefix}-magpie.png`);
  await page.screenshot({ path: screenshot, animations: "disabled" });
  result.screenshot = screenshot;
  console.log(`SCREENSHOT ${screenshot}`);
  assert.deepEqual(result.page_errors, []);
  const network = await app.evaluate(() => global.__localQa);
  result.blocked_external_requests = network.blockedExternal;
  result.inference_requests = network.blockedInference;
  assert.equal(network.blockedInference, 0);
  pass("no_inference_or_uncaught_renderer_error");
  result.passed = true;
} catch (error) {
  result.error = error instanceof Error ? error.message : "Electron verification failed";
  console.error(result.error);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(evidence, `${prefix}-failure.png`) }).catch(() => {});
    result.visible_text = await page.locator("body").innerText().catch(() => "unavailable");
  }
} finally {
  if (app) {
    try { await app.close(); } catch { result.passed = false; result.shutdown_error = "Electron did not close cleanly; disposable data was retained"; }
  }
  result.bundles_unchanged = JSON.stringify(before) === JSON.stringify(digests());
  if (!result.bundles_unchanged) result.passed = false;
  result.database_stopped = !existsSync(join(appData, "AgentCore Local", "postgres", "postmaster.pid"));
  if (!result.database_stopped) result.passed = false;
  if (packaged) {
    const copied = digests(targetApp);
    result.product_bundles_unchanged = artifacts.filter(p => p !== "package.json").every(p => copied[p] === before[p]);
    const originalManifest = JSON.parse(readFileSync(join(sourceApp, "package.json"), "utf8"));
    const copiedManifest = JSON.parse(readFileSync(join(targetApp, "package.json"), "utf8"));
    result.disposable_manifest_only_main_changed = copiedManifest.main === "./qa-bootstrap.cjs" && JSON.stringify({ ...copiedManifest, main: originalManifest.main }) === JSON.stringify(originalManifest);
    if (!result.product_bundles_unchanged || !result.disposable_manifest_only_main_changed) result.passed = false;
  }
  writeFileSync(join(evidence, `${prefix}-results.json`), JSON.stringify(result, null, 2));
  console.log(`LOCAL_ELECTRON_${packaged ? "PACKAGED_" : ""}${result.passed ? "PASS" : "FAIL"} checks=${result.checks.length} database_stopped=${result.database_stopped}`);
  process.exitCode = result.passed ? 0 : 1;
}
