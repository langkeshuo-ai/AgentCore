// Bundle the Windows x64 full API separately from the unchanged sidecar subset.
// Usage: node scripts/bundle-local-api.mjs [--verify | --build [--dir]].
// Requires uv-managed Python 3.12, uv, and installed desktop build dependencies.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = resolve(desktopDir, "../server");
const outDir = join(desktopDir, "resources/api-runtime");
const args = process.argv.slice(2);
assert(process.platform === "win32" && process.arch === "x64", "Local packaging supports Windows x64 only");
assert(args.every((arg) => ["--verify", "--build", "--dir"].includes(arg)), "Unknown local bundle option");
assert(!args.includes("--dir") || args.includes("--build"), "--dir requires --build");
assert(!args.includes("--verify") || args.length === 1, "--verify cannot be combined with build options");

function run(command, argv, options = {}) {
  console.log(`$ ${command} ${argv.join(" ")}`);
  execFileSync(command, argv, { cwd: desktopDir, stdio: "inherit", windowsHide: true, timeout: 600_000, ...options });
}

function inside(root, candidate) {
  const rel = relative(realpathSync(root), realpathSync(candidate));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Refuse links and private/build state even if an upstream wheel includes them.
function assertCleanTree(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    assert(!lstatSync(path).isSymbolicLink(), `Bundle must not contain links: ${path}`);
    // Lib/venv is CPython's stdlib module, not a copied environment; pyvenv.cfg identifies one.
    assert(!/^(?:\.env(?:\..*)?|\.venv|pyvenv\.cfg|\.git|node_modules|user-data|profile\.enc|local\.env|bootstrap\.json)$/i.test(entry.name), `Private/build state in bundle: ${path}`);
    assert(!/\.(?:key|pfx|p12)$/i.test(entry.name), `Private key in bundle: ${path}`);
    if (entry.isDirectory()) assertCleanTree(path);
  }
}

function bundle() {
  // Reuse bundle-sidecar's standalone-copy + uv --target pattern, not a venv.
  const managedExe = realpathSync(execFileSync("uv", ["python", "find", "3.12", "--managed-python", "--no-project", "--no-python-downloads", "--resolve-links"], { cwd: desktopDir, encoding: "utf8", windowsHide: true }).trim());
  const pythonDir = join(outDir, "python");
  assert(!existsSync(outDir) || !lstatSync(outDir).isSymbolicLink(), "API output cannot be a link");
  assert(inside(desktopDir, dirname(outDir)), "API output must stay inside desktop resources");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(dirname(managedExe), pythonDir, { recursive: true, dereference: true });
  const python = join(pythonDir, "python.exe");
  assert(inside(pythonDir, python), "Bundled Python escaped its tree");
  run(python, ["-I", "-c", "import sys,struct; assert sys.version_info[:2] == (3,12); assert struct.calcsize('P') == 8; print(sys.version)"]);
  // Export the existing lock, including hashes; never resolve fresh API versions.
  const requirements = join(outDir, "requirements.txt");
  run("uv", ["export", "--frozen", "--no-dev", "--no-emit-project", "--no-header", "--no-annotate", "--output-file", requirements], { cwd: serverDir, stdio: ["ignore", "ignore", "inherit"] });
  const target = join(outDir, "site-packages");
  run("uv", ["pip", "install", "--python", python, "--target", target, "--require-hashes", "--requirements", requirements]);
  // Build only the source package; its dependencies already came from uv.lock.
  run("uv", ["pip", "install", "--python", python, "--target", target, "--no-deps", serverDir]);
  // No CLI launchers (which can encode the build path) or installer are needed at runtime.
  for (const path of [join(outDir, "site-packages/bin"), join(outDir, "site-packages/Scripts")]) rmSync(path, { recursive: true, force: true });
  const stdlibSite = join(pythonDir, "Lib/site-packages");
  for (const name of readdirSync(stdlibSite)) {
    if (name === "pip" || name.startsWith("pip-")) rmSync(join(stdlibSite, name), { recursive: true, force: true });
  }
  assertCleanTree(outDir);
}

function verify() {
  const temporary = mkdtempSync(join(tmpdir(), "agentcore-api-relocated-"));
  const relocated = join(temporary, "api-runtime");
  try {
    cpSync(outDir, relocated, { recursive: true });
    const python = join(relocated, "python/python.exe");
    const site = join(relocated, "site-packages");
    const env = {};
    for (const key of ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP"]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    Object.assign(env, { AGENTCORE_ENV: "local", PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1", PATH: dirname(python) });
    const code = [
      "import sys, pathlib, importlib, json, os, tempfile, secrets",
      "root = pathlib.Path(sys.argv[1]).resolve()",
      "sys.path.insert(0, str(root / 'site-packages'))",
      "assert sys.flags.isolated and 'PYTHONPATH' not in os.environ",
      "assert pathlib.Path(sys.executable).resolve().is_relative_to(root)",
      "assert pathlib.Path(sys.base_prefix).resolve().is_relative_to(root)",
      "assert all(pathlib.Path(p).resolve().is_relative_to(root) for p in sys.path if p)",
      "from unittest.mock import patch",
      // An empty fixture satisfies the explicit-file contract; synthetic secrets stay in memory.
      // Runtime still uses the owner's protected profile; no product settings are bypassed.
      "env_file = root / 'smoke.env'",
      "env_file.touch(exist_ok=False)",
      "os.environ.update(AGENTCORE_LOCAL_ENV_FILE=str(env_file), HOST='127.0.0.1', DEBUG='false', AGENTCORE_RELOAD='false', JWT_SECRET_KEY=secrets.token_hex(32), ENCRYPTION_KEY=secrets.token_hex(32), CSRF_ENABLED='true', TRUST_PROXY='false', DESKTOP_UPDATES_ENABLED='false', LOCAL_NETWORK_POLICY='strict_local', DATA_DIR=str(root / 'smoke-data'))",
      "with patch('socket.socket.bind', side_effect=AssertionError('Smoke must not bind ports')):",
      "    modules = ('fastapi', 'uvicorn', 'alembic', 'asyncpg', 'redis', 'boto3', 'jose', 'cryptography', 'pwdlib', 'pyotp', 'docx', 'fpdf', 'markitdown', 'pypdfium2', 'agentcore.security.passwords', 'agentcore.security.tokens', 'agentcore.local_runtime.__main__', 'agentcore.main')",
      "    for name in modules:",
      "        module = importlib.import_module(name)",
      "        assert pathlib.Path(module.__file__).resolve().is_relative_to(root), (name, module.__file__)",
      "    from agentcore.config import settings",
      "    assert settings.host == '127.0.0.1' and not settings.debug and settings.csrf_enabled and not settings.allow_insecure_jwt_secret",
      "    from agentcore.db.migration_check import _script_heads",
      "    heads = sorted(_script_heads())",
      "    assert len(heads) == 1, heads",
      "    from agentcore.main import app",
      "    assert app is not None",
      "print('FULL_API_IMPORT_OK modules=' + str(len(modules)))",
      "print('MIGRATION_HEAD=' + ','.join(heads))",
      "print('ISOLATED_RELOCATION_OK python=' + str(sys.executable))",
      "env_file.unlink()",
    ].join("\n");
    run(python, ["-I", "-B", "-c", code, relocated], { cwd: temporary, env, timeout: 120_000 });
    const rejected = spawnSync(python, ["-I", "-B", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import agentcore.config", site], { cwd: temporary, env, encoding: "utf8", windowsHide: true, timeout: 30_000 });
    assert.equal(rejected.status, 1, "Local config must refuse a missing protected env file");
    assert.match(rejected.stderr, /Local mode requires AGENTCORE_LOCAL_ENV_FILE/);
    console.log("MISSING_PROTECTED_ENV_REJECTED exit=1 (expected)");
    const sourceMigrations = join(serverDir, "agentcore/db/migrations");
    const packageRoot = join(relocated, "site-packages/agentcore");
    for (const name of readdirSync(join(sourceMigrations, "versions")).filter((name) => name.endsWith(".py"))) {
      assert.deepEqual(readFileSync(join(sourceMigrations, "versions", name)), readFileSync(join(packageRoot, "db/migrations/versions", name)), `Migration differs: ${name}`);
    }
    for (const asset of ["db/migrations/env.py", "db/migrations/script.py.mako", "tools/sandbox/cloud_python.txt", "llm/byok_provider_presets.json", "llm/pricing_data/community_prices.json", "runtime/skills/product_help_corpus.json"]) {
      assert.deepEqual(readFileSync(join(serverDir, "agentcore", asset)), readFileSync(join(packageRoot, asset)), `Missing/different asset: ${asset}`);
    }
    assertCleanTree(relocated);
    console.log("MIGRATIONS_AND_ASSETS_OK");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (args.includes("--verify")) {
  verify();
} else {
  bundle();
  verify();
  console.log(`LOCAL_API_BUNDLE_OK ${outDir}`);
  if (args.includes("--build")) {
    run(process.execPath, [join(desktopDir, "scripts/bundle-sidecar.mjs")]);
    run(process.execPath, [join(desktopDir, "node_modules/electron-vite/bin/electron-vite.js"), "build", "--mode", "desktop-local"]);
    run(process.execPath, [join(desktopDir, "scripts/package-local.mjs"), ...(args.includes("--dir") ? ["--dir"] : [])]);
  }
}
