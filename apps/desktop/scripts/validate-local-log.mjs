// Exercise the production helper and a chunk-based mutant without editing source.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(desktop, "package.json"));
const ts = require("typescript");
const file = join(desktop, "src/main/local-runtime/owner.ts");
const original = readFileSync(file, "utf8");
const hash = (text) => createHash("sha256").update(text).digest("hex");
const start = original.indexOf("export function pipeRuntimeLog(");
const end = original.indexOf("export async function assertPortFree(", start);
assert(start >= 0 && end > start);
const helper = original.slice(start, end);
const snapshot = mkdtempSync(join(tmpdir(), "agentcore-log-mutation-"));
const test = `
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { once } = require('node:events');
(async () => {
  const secret = 'synthetic-secret-' + 'a'.repeat(48);
  const input = new PassThrough();
  const output = [];
  exports.pipeRuntimeLog(input, [secret], line => output.push(line));
  const ended = once(input, 'end');
  for (const byte of Buffer.from('开始 ' + secret + ' 结束\\n' + secret)) input.write(Buffer.from([byte]));
  input.end();
  await ended;
  assert.deepEqual(output, ['开始 [redacted] 结束\\n', '[redacted]\\n']);
  assert(!output.join('').includes(secret));
  console.log('STREAM_LOG_TEST_PASS');
})().catch(error => { console.error(error.name + ': ' + error.message); process.exitCode = 1; });
`;
function run(name, source) {
  const compiled = ts.transpileModule('import { createInterface } from "node:readline";\n' + source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const path = join(snapshot, name + ".cjs");
  writeFileSync(path, compiled + test);
  const result = spawnSync(process.execPath, [path], { encoding: "utf8", timeout: 15000 });
  console.log(name + ': exit=' + result.status);
  console.log((result.stdout + result.stderr).trim());
  return result;
}
assert.equal(run("baseline", helper).status, 0);
const anchor = 'createInterface({ input, crlfDelay: Infinity })';
assert.equal(helper.split(anchor).length, 2);
const mutant = helper.replace(anchor, '({ on: (_event, handler) => { input.on("data", chunk => handler(chunk.toString("utf8"))); } })');
const killed = run("chunk-mutant", mutant);
assert.equal(killed.status, 1);
assert.match(killed.stderr, /AssertionError/);
assert.equal(run("restored", helper).status, 0);
assert.equal(hash(readFileSync(file, "utf8")), hash(original));
console.log("RUNTIME_LOG_MUTATION_PASS live_tree_unchanged=true");
