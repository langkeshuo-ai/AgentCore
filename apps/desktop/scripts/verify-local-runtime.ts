/** Disposable real Windows PG/API evidence. Never points at the installed user profile. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { request as httpRequest } from "node:http";
import { LocalRuntime } from "../src/main/local-runtime/owner";
import { LOCAL_API_BASE } from "../src/main/local-runtime/constants";
import { openProfile, type SecretStorage } from "../src/main/local-runtime/profile";
import { LocalPostgres } from "../src/main/local-runtime/postgres";

async function main() {
const evidence = resolve(process.argv[2] ?? "../../../../magpie-validation-20261206");
mkdirSync(evidence, { recursive: true });
const root = mkdtempSync(join(evidence, "runtime-disposable-"));
const serverDir = resolve(process.cwd(), "../server");
const results: string[] = [];
const pass = (s: string) => { results.push(s); console.log(`PASS ${s}`); };
function dpapi(input: Buffer, decrypt: boolean): Buffer {
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $r=[Security.Cryptography.ProtectedData]::${decrypt ? "Unprotect" : "Protect"}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))`;
  return Buffer.from(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { input: input.toString("base64"), windowsHide: true, timeout: 15_000 }).toString().trim(), "base64");
}
const storage: SecretStorage = { isEncryptionAvailable: () => process.platform === "win32",
  encryptString: (s) => dpapi(Buffer.from(s), false), decryptString: (s) => dpapi(s, true).toString("utf8") };
let credentials: { username: string; password: string } | undefined;
let tokens: { access_token: string; refresh_token: string; user: { role: string; id: string } };
let loginCount = 0;
const request = (path: string, init: RequestInit = {}) => fetch(`${LOCAL_API_BASE}${path}`, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
async function tokenLogin(value: { username: string; password: string }) {
  return request("/v1/auth/token", { method: "POST", headers: { "Content-Type": "application/json", "X-Client-Platform": "desktop" }, body: JSON.stringify({ ...value, persist_session: true }) });
}
const options = { root, serverDir, python: join(serverDir, ".venv", "Scripts", "python.exe"), storage,
  authenticate: async (value: { username: string; password: string }) => {
    loginCount++; credentials = value;
    const response = await tokenLogin(value); assert.equal(response.status, 200, `first real /token login ${response.status}`);
    tokens = await response.json() as typeof tokens;
  } };
let runtime = new LocalRuntime(options);
try {
  await runtime.start();
  pass("real_postgresql_migrations_api_ready_and_token_login");
  assert.equal(tokens!.user.role, "user");
  assert.match(tokens!.user.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  pass("ordinary_product_user_not_admin");
  const cookie = `access_token=${tokens!.access_token}; refresh_token=${tokens!.refresh_token}`;
  const me = await request("/v1/auth/me", { headers: { Cookie: cookie } });
  assert.equal(me.status, 200); const csrf = me.headers.get("x-csrf-token"); assert.ok(csrf);
  pass("real_cookie_identity_handshake_supplies_csrf");
  const unauth = await request("/v1/conversations", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(unauth.status, 401);
  const rejected = await request("/v1/conversations", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(rejected.status, 403);
  const headers = { Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" };
  const created = await request("/v1/conversations", { method: "POST", headers, body: JSON.stringify({ title: "Local runtime persistence evidence" }) });
  assert.equal(created.status, 201, `conversation write ${created.status}`);
  const conversation = await created.json() as { id: string };
  pass("unauthenticated_and_missing_csrf_rejected_valid_csrf_write_201");
  const wsPath = `/v1/workspaces/conv:${conversation.id}/files/local-runtime-proof.txt`;
  const file = "local runtime persisted filesystem evidence\n";
  const upload = await request(wsPath, { method: "PUT", headers: { ...headers, "Content-Type": "text/plain" }, body: file });
  assert.equal(upload.status, 200, `filesystem upload ${upload.status}`);
  assert.equal(await (await request(wsPath, { headers: { Cookie: cookie } })).text(), file);
  pass("real_authenticated_filesystem_write_and_read");
  // Node fetch does not reliably preserve a caller-supplied Host header.
  const badHostStatus = await new Promise<number>((resolveStatus, reject) => {
    const req = httpRequest(`${LOCAL_API_BASE}/readyz`, { headers: { Host: "attacker.invalid" } }, (response) => {
      response.resume(); resolveStatus(response.statusCode ?? 0);
    });
    assert.equal(req.getHeader("Host"), "attacker.invalid");
    req.on("error", reject);
    req.setTimeout(15_000, () => req.destroy(new Error("Host guard probe timed out")));
    req.end();
  });
  assert.equal(badHostStatus, 400);
  assert.equal((await request("/readyz", { headers: { Origin: "https://attacker.invalid" } })).status, 403);
  pass("host_and_origin_guards_reject_untrusted_requests");
  const nextPassword = randomBytes(32).toString("hex");
  const changed = await request("/v1/auth/change-password", { method: "POST", headers,
    body: JSON.stringify({ current_password: credentials!.password, new_password: nextPassword }) });
  assert.equal(changed.status, 200);
  const loggedOut = await request("/v1/auth/logout", { method: "POST", headers });
  assert.equal(loggedOut.status, 200);
  await runtime.stop();
  assert.equal(existsSync(join(root, "postgres", "postmaster.pid")), false);
  pass("graceful_api_and_pg_ctl_shutdown");
  const identityBefore = readFileSync(join(root, "identity.json"), "utf8");
  assert.equal(JSON.parse(identityBefore).user_id, tokens!.user.id);
  runtime = new LocalRuntime(options); await runtime.start();
  assert.equal(loginCount, 1);
  assert.equal(readFileSync(join(root, "identity.json"), "utf8"), identityBefore);
  assert.equal((await request("/v1/auth/me")).status, 401);
  assert.equal((await tokenLogin(credentials!)).status, 401);
  const newLogin = await tokenLogin({ username: credentials!.username, password: nextPassword });
  assert.equal(newLogin.status, 200); const newTokens = await newLogin.json() as typeof tokens;
  assert.equal(newTokens.user.id, tokens!.user.id);
  const freshCookie = `access_token=${newTokens.access_token}`;
  assert.equal((await request(`/v1/conversations/${conversation.id}`, { headers: { Cookie: freshCookie } })).status, 200);
  assert.equal(await (await request(wsPath, { headers: { Cookie: freshCookie } })).text(), file);
  pass("restart_preserves_identity_conversation_asset_logout_and_password_change_without_autologin");
  const { profile } = openProfile(root, storage);
  const pg = new LocalPostgres(root, profile.postgresPassword); const client = pg.getPgClient("agentcore");
  try {
    await client.connect();
    assert.equal((await client.query("SELECT count(*)::int AS count FROM users")).rows[0].count, 1);
    const versions = await client.query("SELECT version_num FROM alembic_version");
    assert.equal(versions.rowCount, 1);
    assert.equal(versions.rows[0].version_num, "c6a9e2f4b8d1");
    await client.query("BEGIN");
    try {
      const id = randomUUID();
      const raw = "route/group/" + "x".repeat(2048 - "route/group/".length);
      await client.query("INSERT INTO assemblies (id, user_id, name, main_origin, main_model, worker_origin, worker_model) VALUES ($1, $2, $3, 'magpie', $4, 'magpie', $4)", [id, tokens!.user.id, "Disposable model boundary proof", raw]);
      const stored = (await client.query("SELECT main_model, worker_model, main_provider_id, worker_provider_id FROM assemblies WHERE id=$1", [id])).rows[0];
      assert.deepEqual(stored, { main_model: raw, worker_model: raw, main_provider_id: null, worker_provider_id: null });
      await assert.rejects(client.query("UPDATE assemblies SET main_model=$1 WHERE id=$2", [raw + "x", id]), (error: unknown) => (error as { code?: string }).code === "22001");
    } finally { await client.query("ROLLBACK"); }
    pass("postgres_2048_opaque_main_worker_roundtrip_2049_rejected_transaction_rolled_back");
  } finally { await client.end(); }
  pass("one_persisted_user_one_migration_head_no_reseed");
  await runtime.stop();
  pass("second_clean_pg_shutdown_data_retained");
  writeFileSync(join(evidence, "local-runtime-evidence.json"), JSON.stringify({ platform: process.platform, root, results, inference_requests: 0, electron_e2e: "not_run_by_this_harness" }, null, 2));
  console.log(`EVIDENCE ${join(evidence, "local-runtime-evidence.json")}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "runtime verification failed");
  writeFileSync(join(evidence, "local-runtime-failure.json"), JSON.stringify({ root, results, error: error instanceof Error ? error.message : "failed" }, null, 2));
  process.exitCode = 1;
} finally {
  try { await runtime.stop(); } catch { console.error("Owned runtime shutdown failed; data was retained"); process.exitCode = 1; }
}
}
void main().catch(() => { console.error("Local runtime harness failed before startup"); process.exitCode = 1; });
