// Load the real compiled PG chunk without starting Electron, a server or a DB.
// Only the cyclic main entry and the stop subprocess are isolated in this module test.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, runInNewContext } from "node:vm";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directoryArg = process.argv.slice(2).find(arg => !arg.startsWith("--"));
const directory = directoryArg ? resolve(directoryArg) : join(desktop, "out/main");
const chunks = readdirSync(directory).filter(name => /^postgres-.*\.js$/.test(name));
assert.equal(chunks.length, 1, "Expected one actual local PostgreSQL chunk");
const file = join(directory, chunks[0]);
const source = readFileSync(file, "utf8");
const realRequire = createRequire(file);
// Do not preload the native ESM: that hides a cold-load require/import race.
const nativePath = resolve(dirname(realRequire.resolve("@embedded-postgres/windows-x64")), "../native/bin/pg_ctl.exe");
assert(existsSync(nativePath), "The installed native pg_ctl must exist");
async function verify(source) {
let stop;
const exports = {};
runInNewContext(source, {
  exports, __filename: file, __dirname: dirname(file), Buffer, process, console,
  require(id) {
    if (id === "./index.js") return { LOCAL_PG_PORT: 18475 };
    if (id === "node:child_process") return {
      ...realRequire(id),
      execFile(path, args, options, callback) {
        stop = { path, args, options };
        callback(null, "", "");
      },
    };
    return realRequire(id);
  },
}, { filename: file, timeout: 5000, importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
assert.equal(typeof exports.LocalPostgres, "function");
console.log("COMPILED_POSTGRES_CLASS_OK");
const root = join(desktop, "unused-bundle-test-profile");
const instance = new exports.LocalPostgres(root, "synthetic-test-only");
instance.owned = true; // TS private state; no real cluster was started.
await instance.stop();
assert.equal(stop.path, nativePath, "Native paths must stay relative to the installed package, not out/main");
assert.deepEqual(Array.from(stop.args), ["stop", "-D", join(root, "postgres"), "-m", "fast", "-w", "-t", "20"]);
assert.equal(stop.options.windowsHide, true);
assert.equal(stop.options.timeout, 25000);
console.log("NATIVE_POSTGRES_PATH_AND_GRACEFUL_STOP_OK");
}
const mutations = [
  ["namespace-class", "extends EmbeddedPostgres__default.default", "extends EmbeddedPostgres", /Class extends value/],
  ["native-path", "      pg_ctl,", `      ${JSON.stringify(resolve(directory, "../native/bin/pg_ctl.exe"))},`, /Native paths must stay relative/],
  ["cold-esm-race", 'const EmbeddedPostgres = require("embedded-postgres");', 'const EmbeddedPostgres = require("embedded-postgres"); require("@embedded-postgres/windows-x64");', /ERR_REQUIRE_ESM_RACE_CONDITION/],
];
const mutant = process.argv.find(arg => arg.startsWith("--mutant="))?.slice(9);
let tested = source;
if (mutant) {
  const spec = mutations.find(([name]) => name === mutant);
  assert(spec, "Unknown module mutation");
  assert.equal(source.split(spec[1]).length, 2, "Unique module mutation anchor");
  tested = source.replace(spec[1], spec[2]);
}
await verify(tested);
if (process.argv.includes("--mutations")) {
  // Each mutation gets a cold real Electron process. A warm ESM cache hid this bug.
  const temporary = mkdtempSync(join(tmpdir(), "agentcore-pg-module-"));
  try {
    const bootstrap = join(temporary, "bootstrap.cjs");
    const script = fileURLToPath(import.meta.url);
    writeFileSync(bootstrap, `const { app } = require('electron');
const { pathToFileURL } = require('node:url');
app.setPath('userData', ${JSON.stringify(temporary)});
app.whenReady().then(async () => {
  try {
    process.argv = [process.argv[0], ${JSON.stringify(script)}, ${JSON.stringify(directory)}, ...process.argv.slice(2)];
    await import(pathToFileURL(${JSON.stringify(script)}).href);
    app.exit(0);
  } catch (error) { console.error(error.stack); app.exit(1); }
});
`);
    const env = {};
    const allowed = new Set(["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]);
    for (const [key, value] of Object.entries(process.env)) if (allowed.has(key.toUpperCase())) env[key] = value;
    const run = name => spawnSync(realRequire("electron"), [bootstrap, ...(name ? [`--mutant=${name}`] : [])], { env, encoding: "utf8", timeout: 30000, windowsHide: true });
    const baseline = run();
    assert.equal(baseline.status, 0, baseline.stderr);
    console.log("COLD_ELECTRON_BASELINE_PASS exit=0");
    for (const [name, , , expected] of mutations) {
      const result = run(name);
      assert.equal(result.status, 1, result.error?.message ?? result.stderr);
      assert.match(result.stderr, expected);
      console.log(`KILLED ${name}: exit=${result.status} signal=${expected.source}`);
    }
    const restored = run();
    assert.equal(restored.status, 0, restored.stderr);
    console.log("COLD_ELECTRON_RESTORED_PASS exit=0");
    assert.equal(readFileSync(file, "utf8"), source, "The live bundle must stay unchanged");
    console.log("POSTGRES_BUNDLE_MUTATIONS_PASS 3/3 live_bundle_unchanged=true");
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
console.log("LOCAL_POSTGRES_BUNDLE_PASS no_database_started=true");
