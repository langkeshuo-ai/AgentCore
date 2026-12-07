import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_API_BASE, LOCAL_API_PORT, LOCAL_PG_PORT } from "./constants";
import { atomicPrivateWrite, localChildEnvironment, localEnvText, openProfile, saveProfile, type LocalProfile, type SecretStorage } from "./profile";
import type { LocalPostgres } from "./postgres";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/** Read complete UTF-8 lines so child pipe chunks cannot split a secret. */
export function pipeRuntimeLog(input: Readable, secrets: readonly string[], write: (line: string) => void) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    for (const secret of secrets) line = line.replaceAll(secret, "[redacted]");
    write(line + "\n");
  });
  return lines;
}

export async function assertPortFree(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", () => reject(new Error(`Local runtime port ${port} is occupied; no existing process was stopped`)));
    server.listen(port, "127.0.0.1", () => server.close((error) => error ? reject(error) : resolve()));
  });
}

export interface LocalRuntimeOptions {
  root: string;
  serverDir: string;
  python: string;
  pythonPath?: string;
  rendererDir?: string;
  storage: SecretStorage;
  authenticate: (credentials: { username: string; password: string }) => Promise<void>;
  onUnexpectedExit?: () => void;
}

/** Owns only the cluster and anonymous-pipe API child it started, never Magpie. */
export class LocalRuntime {
  private postgres?: LocalPostgres;
  private api?: ChildProcess;
  private apiClosed?: Promise<void>;
  private stopping = false;
  private ready = false;
  constructor(private readonly options: LocalRuntimeOptions) {}

  async start(): Promise<void> {
    const { root, storage, python, serverDir, rendererDir, pythonPath } = this.options;
    if (!existsSync(python)) throw new Error("Local API Python is missing; install the server venv or build the separate API runtime bundle");
    await assertPortFree(LOCAL_API_PORT);
    await assertPortFree(LOCAL_PG_PORT);
    const { profile, fresh } = openProfile(root, storage);
    if (fresh) atomicPrivateWrite(join(root, "local.env"), localEnvText(root, profile));
    this.assertEnv(root, profile);
    try {
      const { LocalPostgres } = await import("./postgres");
      this.postgres = new LocalPostgres(root, profile.postgresPassword);
      if (fresh) await this.postgres.initialise();
      await this.postgres.start();
      if (fresh) await this.postgres.createDatabase("agentcore");
      // Do not silently recreate a deleted application database on restart.
      const db = this.postgres.getPgClient("agentcore");
      try { await db.connect(); await db.query("SELECT 1"); } finally { await db.end(); }
      atomicPrivateWrite(join(root, "bootstrap.json"), JSON.stringify({ version: 1,
        established: profile.established, username: profile.username,
        ...(!profile.established ? { password: profile.password } : {}) }));
      const env = localChildEnvironment(root, {
        ...(pythonPath ? { PYTHONPATH: pythonPath } : {}),
        ...(rendererDir ? { AGENTCORE_LOCAL_RENDERER_DIR: rendererDir } : {}),
      });
      const child = spawn(python, ["-m", "agentcore.local_runtime"], { cwd: serverDir, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      this.api = child;
      let spawnFailed = false;
      this.apiClosed = new Promise<void>((resolve) => {
        child.once("error", () => { spawnFailed = true; resolve(); });
        child.once("close", () => {
          resolve();
          if (this.ready && !this.stopping) this.options.onUnexpectedExit?.();
        });
      });
      const secrets = [profile.password, profile.postgresPassword, profile.jwtSecret, profile.encryptionKey];
      const write = (line: string) => appendFileSync(join(root, "runtime.log"), line, { mode: 0o600 });
      if (child.stdout) pipeRuntimeLog(child.stdout, secrets, write);
      if (child.stderr) pipeRuntimeLog(child.stderr, secrets, write);
      const deadline = Date.now() + 120_000;
      while (true) {
        if (spawnFailed || child.exitCode !== null || child.signalCode !== null) throw new Error("Local API exited before readiness; inspect the private runtime.log");
        try {
          const response = await fetch(`${LOCAL_API_BASE}/readyz`, { redirect: "error", signal: AbortSignal.timeout(1500) });
          if (response.ok && (await response.json() as { database?: boolean }).database === true) break;
        } catch { /* startup is bounded, and readiness never follows redirects */ }
        if (Date.now() > deadline) throw new Error("Local API readiness timed out; inspect the private runtime.log");
        await delay(150);
      }
      unlinkSync(join(root, "bootstrap.json"));
      if (!profile.established) {
        // No restart auto-login: logout and password changes remain authoritative.
        await this.options.authenticate({ username: profile.username, password: profile.password });
        profile.established = true;
        saveProfile(root, profile, storage);
      }
      this.ready = true;
    } catch {
      await this.stop();
      throw new Error("Local runtime startup failed; existing data was preserved (see private runtime.log)");
    }
  }

  private assertEnv(root: string, profile: LocalProfile): void {
    const path = join(root, "local.env");
    const actual = readFileSync(path, "utf8");
    // This profile is app-owned, not an operator dotenv. Never repair it by reset.
    if (actual !== localEnvText(root, profile) && actual !== localEnvText(root, profile).replace('LOCAL_NETWORK_POLICY="magpie_managed"', 'LOCAL_NETWORK_POLICY="strict_local"')) {
      throw new Error("Local env profile was changed or is incomplete; refusing unsafe fallback");
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.ready = false;
    const child = this.api;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin?.end("shutdown\n");
      const exited = await Promise.race([this.apiClosed?.then(() => true), delay(30_000).then(() => false)]);
      if (!exited) throw new Error("Local API did not shut down; PostgreSQL and data were left intact");
    }
    this.api = undefined;
    await this.postgres?.stop();
    this.postgres = undefined;
  }
}
