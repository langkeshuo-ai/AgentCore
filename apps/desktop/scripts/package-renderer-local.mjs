// Renderer-only local packaging entry: rebuild electron-vite outputs and repackage
// with the already-bundled Python runtimes. Does not rebuild resources/api-runtime
// or resources/sidecar; package-local.mjs remains the only packager/validator.
// Usage: node scripts/package-renderer-local.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

assert(
  process.platform === "win32" && process.arch === "x64",
  "Local packaging supports Windows x64 only",
);

// Reuse the Python runtimes bundled by bundle-local-api / bundle-sidecar.
const requiredResources = [
  "resources/sidecar/python/python.exe",
  "resources/sidecar/site-packages/agentcore/sidecar/server.py",
  "resources/api-runtime/python/python.exe",
  "resources/api-runtime/site-packages/agentcore/main.py",
  "resources/rg/rg.exe",
  "resources/7z/7z.exe",
  "resources/7z/7z.dll",
];
for (const file of requiredResources) {
  assert(
    existsSync(join(desktop, file)),
    `Required local package resource is missing: ${file} (run pnpm bundle:local-api and pnpm bundle:sidecar first)`,
  );
}

const electronVite = "node_modules/electron-vite/bin/electron-vite.js";
const packager = "scripts/package-local.mjs";
assert(existsSync(join(desktop, electronVite)), "electron-vite is not installed");
assert(existsSync(join(desktop, packager)), "scripts/package-local.mjs is missing");

const output = `release/current-validation-${timestamp()}`;
const outputRoot = resolve(desktop, output);
assert(
  !existsSync(outputRoot),
  `Output directory already exists; refusing to overwrite: ${output}`,
);

function run(script, argv, timeout) {
  console.log(`$ ${process.execPath} ${script} ${argv.join(" ")}`);
  execFileSync(process.execPath, [join(desktop, script), ...argv], {
    cwd: desktop,
    stdio: "inherit",
    windowsHide: true,
    timeout,
  });
}

run(electronVite, ["build", "--mode", "desktop-local"], 600_000);

for (const file of [
  "out/renderer/index.html",
  "out/main/index.js",
  "out/preload/index.js",
]) {
  assert(
    existsSync(join(desktop, file)),
    `electron-vite build output is missing: ${file}`,
  );
}

// Re-check right before packaging: never overwrite an existing validation package.
assert(
  !existsSync(outputRoot),
  `Output directory already exists; refusing to overwrite: ${output}`,
);

run(packager, ["--dir", `--output=${output}`], 1_800_000);

assert(
  existsSync(join(outputRoot, "win-unpacked")),
  `Packaged output is missing: ${output}/win-unpacked`,
);
console.log(`RENDERER_LOCAL_PACKAGE_OK ${output}`);
