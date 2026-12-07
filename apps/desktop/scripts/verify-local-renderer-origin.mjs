// Exercise the actual LocalRuntime renderer option without editing the live source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(desktop, "package.json"));
const ts = require("typescript");
const mainPath = join(desktop, "src/main/index.ts");
const constantsPath = join(desktop, "src/main/local-runtime/constants.ts");
const main = readFileSync(mainPath, "utf8");
const constants = readFileSync(constantsPath, "utf8");
const ast = ts.createSourceFile(mainPath, main, ts.ScriptTarget.Latest, true);
const options = [];
function visit(node) {
  if (ts.isNewExpression(node) && node.expression.getText(ast) === "LocalRuntime") {
    const object = node.arguments?.[0];
    assert(object && ts.isObjectLiteralExpression(object));
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property) && property.getText(ast).includes("rendererDir:")) {
        options.push(property.getText(ast));
      }
    }
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(options.length, 1, "Expected one production renderer option");
function verify(option, helper) {
  const source = helper + `
export function select(isDev: boolean, rendererUrl: string | undefined, isPackaged: boolean) {
  const is = { dev: isDev };
  const process = { env: { ELECTRON_RENDERER_URL: rendererUrl }, resourcesPath: 'resources' };
  const app = { isPackaged };
  const RENDERER_ROOT = 'renderer';
  return { ${option} };
}`;
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, join }, { timeout: 1000 });
  assert.equal(exports.select(true, undefined, false).rendererDir, "renderer", "Compiled unpackaged build must serve index.html");
  assert.equal(exports.select(true, "", false).rendererDir, "renderer");
  assert.equal(exports.select(true, "http://localhost:5173", false).rendererDir, undefined);
  assert.equal(exports.select(false, "http://localhost:5173", true).rendererDir, join("resources", "local-renderer"));
}
verify(options[0], constants);
console.log("RENDERER_OPTION_BASELINE_PASS cases=4");
const anchor = "!usesRendererDevServer(is.dev, process.env.ELECTRON_RENDERER_URL)";
assert.equal(options[0].split(anchor).length, 2);
assert.throws(() => verify(options[0].replace(anchor, "!is.dev"), constants), /Compiled unpackaged build must serve index.html/);
console.log("KILLED old-is-dev-gate: AssertionError");
assert.equal(constants.split("return isDev && Boolean(rendererUrl);").length, 2);
assert.throws(() => verify(options[0], constants.replace("return isDev && Boolean(rendererUrl);", "return isDev;")), /Compiled unpackaged build must serve index.html/);
console.log("KILLED ignore-dev-server-url: AssertionError");
verify(options[0], constants);
assert.equal(readFileSync(mainPath, "utf8"), main);
assert.equal(readFileSync(constantsPath, "utf8"), constants);
console.log("RENDERER_OPTION_RESTORED_PASS live_tree_unchanged=true");
console.log("LOCAL_RENDERER_ORIGIN_MUTATIONS_PASS 2/2");
