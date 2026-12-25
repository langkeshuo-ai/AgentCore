// Run the existing updater contract suite on an isolated source copy and mutant.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mainPath = join(desktop, "src/main/index.ts");
const sourcePath = join(desktop, "src/main/updater.ts");
const testPath = join(desktop, "src/main/__tests__/updater.manualOnly.test.ts");
const main = readFileSync(mainPath, "utf8");
const source = readFileSync(sourcePath, "utf8");
const tests = readFileSync(testPath, "utf8");
assert.equal(main.split("initUpdater(mainWindow, !localRuntimeEnabled);").length, 2, "Production must register disabled local IPC");
const suffix = randomUUID();
const moduleName = `updater-qa-${suffix}`;
const copy = join(desktop, `src/main/${moduleName}.ts`);
const testCopy = join(desktop, `src/main/__tests__/${moduleName}.test.ts`);
assert(!existsSync(copy) && !existsSync(testCopy));
try {
  assert.equal(tests.split('import("../updater")').length, 2);
  writeFileSync(testCopy, tests.replace('import("../updater")', `import("../${moduleName}")`), { flag: "wx" });
  writeFileSync(copy, source, { flag: "wx" });
  const run = () => spawnSync(process.execPath, [join(desktop, "node_modules/vitest/vitest.mjs"), "run", testCopy], { cwd: desktop, encoding: "utf8", timeout: 30000, windowsHide: true });
  const baseline = run();
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
  console.log("LOCAL_UPDATER_BASELINE_PASS exit=0");
  const anchor = "if (!enabled || !app.isPackaged)";
  assert.equal(source.split(anchor).length, 2);
  writeFileSync(copy, source.replace(anchor, "if (!app.isPackaged)"));
  const mutant = run();
  assert.equal(mutant.status, 1, mutant.stdout + mutant.stderr);
  assert.match(mutant.stdout + mutant.stderr, /keeps every updater IPC inert/);
  assert.match(mutant.stdout + mutant.stderr, /unsupported/);
  console.log("KILLED packaged-local-update-enabled exit=1 signal=unsupported");
  writeFileSync(copy, source);
  const restored = run();
  assert.equal(restored.status, 0, restored.stdout + restored.stderr);
  console.log("LOCAL_UPDATER_RESTORED_PASS exit=0");
  assert.equal(readFileSync(mainPath, "utf8"), main);
  assert.equal(readFileSync(sourcePath, "utf8"), source);
  assert.equal(readFileSync(testPath, "utf8"), tests);
  console.log("LOCAL_UPDATER_MUTATION_PASS 1/1 live_tree_unchanged=true");
} finally {
  for (const file of [copy, testCopy]) if (existsSync(file)) unlinkSync(file);
}
