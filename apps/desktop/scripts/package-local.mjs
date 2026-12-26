// Pin the package collector's child pnpm without changing the machine's tools.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
assert(process.platform === "win32" && process.arch === "x64");
const args = process.argv.slice(2);
assert(args.every(arg => arg === "--dir" || arg.startsWith("--output=")));
const manager = JSON.parse(readFileSync(join(desktop, "../../package.json"), "utf8")).packageManager;
assert(/^pnpm@\d+\.\d+\.\d+$/.test(manager), "A project-pinned pnpm is required");
const corepack = join(dirname(process.execPath), "node_modules/corepack/dist/corepack.js");
assert(existsSync(corepack), "Corepack must be installed beside Node");
const requiredResources = [
  "resources/sidecar/python/python.exe", "resources/sidecar/site-packages/agentcore/sidecar/server.py",
  "resources/rg/rg.exe", "resources/7z/7z.exe", "resources/7z/7z.dll",
  "resources/api-runtime/python/python.exe", "resources/api-runtime/site-packages/agentcore/main.py",
  "out/renderer/index.html", "out/main/index.js", "out/preload/index.js",
];
for (const file of requiredResources) assert(existsSync(join(desktop, file)), `Required local package resource is missing: ${file}`);
const temporary = mkdtempSync(join(tmpdir(), "agentcore-local-packager-"));
try {
  const calls = join(temporary, "collector-calls.jsonl");
  const shim = join(temporary, "pnpm.cjs");
  writeFileSync(shim, `const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
process.argv = [process.argv[0], ${JSON.stringify(corepack)}, ${JSON.stringify(manager)}, ...args];
require(${JSON.stringify(corepack)});
`);
  writeFileSync(join(temporary, "pnpm.cmd"), `@"${process.execPath}" "${shim}" %*\r\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  env.PATH = temporary + delimiter + (process.env.PATH ?? process.env.Path ?? "");
  env.AGENTCORE_DESKTOP_LOCAL_BUILD = "1";
  // electron-builder searches the app directory, not the workspace root.
  env.npm_config_user_agent = `pnpm/${manager.slice(5)}`;
  env.npm_execpath = join(temporary, "pnpm.cmd");
  const version = execFileSync("cmd.exe", ["/d", "/s", "/c", "pnpm --version"], { cwd: desktop, env, encoding: "utf8", windowsHide: true }).trim();
  assert.equal(version, manager.slice(5), "The collector must use the pinned version");
  console.log(`LOCAL_PACKAGE_MANAGER=${version}`);
  const output = args.find(arg => arg.startsWith("--output="));
  execFileSync(process.execPath, [join(desktop, "node_modules/electron-builder/out/cli/cli.js"),
    "--config", "electron-builder.config.mjs", "--win", "--x64", "--publish", "never",
    ...(args.includes("--dir") ? ["--dir"] : []),
    ...(output ? [`--config.directories.output=${output.slice(9)}`] : []),
  ], { cwd: desktop, env, stdio: "inherit", windowsHide: true, timeout: 1800000 });
  const collectorCalls = readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert(collectorCalls.some(argv => argv[0] === "list" && argv.includes("--prod") && argv.includes("--json")), "The real production collector must use project-pinned pnpm");
  console.log(`LOCAL_COLLECTOR_PNPM=${version} production_list_observed=true`);
  const outputRoot = resolve(desktop, output ? output.slice(9) : `release/${JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).version}`);
  const packaged = join(outputRoot, "win-unpacked/resources");
  for (const file of requiredResources) {
    const target = file.startsWith("resources/") ? file.slice(10) : `app/${file}`;
    assert(existsSync(join(packaged, target)), `Packaged resource is missing: ${target}`);
  }
  for (const name of ["initdb", "postgres", "pg_ctl"]) assert(existsSync(join(packaged, `app/node_modules/@embedded-postgres/windows-x64/native/bin/${name}.exe`)), `Packaged native PostgreSQL binary is missing: ${name}`);
  assert(!existsSync(join(packaged, "app/node_modules/vitest")), "Development dependencies must not enter the local package");
  assert(existsSync(join(packaged, "local-renderer/index.html")), "Packaged local renderer is missing: local-renderer/index.html");
  const mainBundle = readFileSync(join(packaged, "app/out/main/index.js"), "utf8");
  assert(mainBundle.includes("AgentCore Local") && mainBundle.includes("http://127.0.0.1:18474"), "Packaged main process is not a local-runtime build");
  console.log("LOCAL_PACKAGE_PASS resources_present=true global_package_manager_unchanged=true");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
