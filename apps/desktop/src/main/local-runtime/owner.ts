import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_API_BASE, LOCAL_API_PORT, LOCAL_PG_PORT } from "./constants";
import { atomicPrivateWrite, localChildEnvironment, localEnvText, openProfile, saveProfile, type LocalProfile, type SecretStorage } from "./profile";
import type { LocalPostgres } from "./postgres";
import { inspectPort, readPostmasterPid, stopPostgresCluster, terminateProcess, type PortOwner } from "./process-info";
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

function redactText(text: string, secrets: readonly string[]): string {
  let value = text;
  for (const secret of secrets) {
    if (secret) value = value.replaceAll(secret, "[redacted]");
  }
  return value;
}

function appendStartupLog(root: string, message: string, secrets: readonly string[] = []): void {
  const line = `[startup] ${redactText(message, secrets)}\n`;
  try {
    appendFileSync(join(root, "runtime.log"), line, { mode: 0o600 });
  } catch {
    // Logging must never replace the real startup error that is about to be thrown.
  }
}

function normalizeMatch(value: string): string {
  return value.replace(/\\/g, "/").toLowerCase();
}

async function isPortFree(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/** Pure port check: never stops anything, even when occupied. */
export async function assertPortFree(port: number): Promise<void> {
  if (!(await isPortFree(port))) {
    throw new Error(`Local runtime port ${port} is occupied; no existing process was stopped`);
  }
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
  private apiSpawnFailed = false;
  private stopping = false;
  private ready = false;
  constructor(private readonly options: LocalRuntimeOptions) {}

  async start(): Promise<void> {
    const { root, storage, python, serverDir, rendererDir, pythonPath } = this.options;
    if (!existsSync(python)) throw new Error("Local API Python is missing; install the server venv or build the separate API runtime bundle");
    let secrets: string[] = [];
    try {
      const { profile, fresh } = openProfile(root, storage);
      secrets = [profile.password, profile.postgresPassword, profile.jwtSecret, profile.encryptionKey];
      if (fresh) atomicPrivateWrite(join(root, "local.env"), localEnvText(root, profile));
      this.assertEnv(root, profile);
      // Reclaim only processes proven to be our own previous runtime; never touch external owners.
      await this.reclaimPort(LOCAL_API_PORT, "api", secrets);
      await this.reclaimPort(LOCAL_PG_PORT, "pg", secrets);
      await assertPortFree(LOCAL_API_PORT);
      await assertPortFree(LOCAL_PG_PORT);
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
      this.apiSpawnFailed = false;
      let spawnError: Error | undefined;
      this.apiClosed = new Promise<void>((resolve) => {
        child.once("error", (error?: Error) => {
          this.apiSpawnFailed = true;
          spawnError = error;
          appendStartupLog(root, `Local API spawn error: ${error?.message ?? "unknown spawn error"}`, secrets);
          resolve();
        });
        child.once("close", () => {
          resolve();
          if (this.ready && !this.stopping) this.options.onUnexpectedExit?.();
        });
      });
      const recent: string[] = [];
      const logPath = join(root, "runtime.log");
      const write = (line: string) => {
        appendFileSync(logPath, line, { mode: 0o600 });
        const trimmed = line.trimEnd();
        if (trimmed) {
          recent.push(trimmed);
          if (recent.length > 20) recent.shift();
        }
      };
      if (child.stdout) pipeRuntimeLog(child.stdout, secrets, write);
      if (child.stderr) pipeRuntimeLog(child.stderr, secrets, write);
      const recentDetail = () => recent.length ? `; recent output: ${recent.slice(-8).join(" | ")}` : "";
      // Cold Python imports and migrations can exceed two minutes; upgrades also replace the bundle.
      const deadline = Date.now() + 300_000;
      let lastReadiness = "no response yet";
      while (true) {
        if (this.apiSpawnFailed || child.exitCode !== null || child.signalCode !== null) {
          const reason = this.apiSpawnFailed
            ? `Local API failed to spawn${spawnError ? `: ${spawnError.message}` : ""}`
            : `Local API exited before readiness (exitCode=${child.exitCode ?? "null"}, signal=${child.signalCode ?? "none"})`;
          throw new Error(`${reason}${recentDetail()}`);
        }
        try {
          const response = await fetch(`${LOCAL_API_BASE}/readyz`, { redirect: "error", signal: AbortSignal.timeout(1500) });
          if (response.ok && (await response.json() as { database?: boolean }).database === true) break;
          lastReadiness = `HTTP ${response.status}`;
        } catch (error) {
          lastReadiness = error instanceof Error ? error.message : String(error);
        }
        if (Date.now() > deadline) {
          throw new Error(`Local API readiness timed out after 300000ms (last readiness: ${lastReadiness})${recentDetail()}`);
        }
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
    } catch (error) {
      const detail = redactText(error instanceof Error ? error.message : String(error), secrets);
      appendStartupLog(root, `startup failed: ${detail}`, secrets);
      try {
        await this.stop();
      } catch (stopError) {
        appendStartupLog(root, `cleanup failed: ${stopError instanceof Error ? stopError.message : String(stopError)}`, secrets);
      }
      throw new Error(`Local runtime startup failed: ${detail} (existing data was preserved; see private runtime.log)`);
    }
  }

  private async reclaimPort(port: number, kind: "api" | "pg", secrets: readonly string[]): Promise<void> {
    if (await isPortFree(port)) return;
    const owner = await inspectPort(port);
    if (!owner) {
      if (await this.waitPortFree(port, 1_000)) return;
      throw new Error(`Local runtime port ${port} is occupied but its owning process could not be identified; no process was stopped`);
    }
    if (kind === "api" && this.isOwnApi(owner)) {
      appendStartupLog(this.options.root, `port ${port} held by previous AgentCore API pid=${owner.pid}; stopping own process`, secrets);
      await terminateProcess(owner.pid);
      if (!(await this.waitPortFree(port, 10_000))) {
        throw new Error(`Local runtime port ${port} is still occupied by previous AgentCore API pid=${owner.pid} after termination`);
      }
      appendStartupLog(this.options.root, `port ${port} released after stopping previous AgentCore API pid=${owner.pid}`, secrets);
      return;
    }
    if (kind === "pg" && this.isOwnPostgres(owner)) {
      appendStartupLog(this.options.root, `port ${port} held by previous AgentCore PostgreSQL pid=${owner.pid}; stopping own cluster`, secrets);
      await stopPostgresCluster(this.options.root);
      if (!(await this.waitPortFree(port, 20_000))) {
        throw new Error(`Local runtime port ${port} is still occupied by previous AgentCore PostgreSQL pid=${owner.pid} after pg_ctl stop`);
      }
      appendStartupLog(this.options.root, `port ${port} released after stopping previous AgentCore PostgreSQL pid=${owner.pid}`, secrets);
      return;
    }
    const command = owner.commandLine.length > 160 ? `${owner.commandLine.slice(0, 160)}...` : owner.commandLine;
    throw new Error(`Local runtime port ${port} is occupied by external process pid=${owner.pid} name=${owner.name || "unknown"} command=${command || "unknown"}; refusing to stop it`);
  }

  private isOwnApi(owner: PortOwner): boolean {
    const command = normalizeMatch(owner.commandLine);
    if (!command.includes("agentcore.local_runtime")) return false;
    const python = normalizeMatch(this.options.python);
    return python.length > 0 && command.includes(python);
  }

  private isOwnPostgres(owner: PortOwner): boolean {
    const dataDir = normalizeMatch(join(this.options.root, "postgres"));
    if (normalizeMatch(owner.commandLine).includes(dataDir)) return true;
    const pid = readPostmasterPid(this.options.root);
    return pid !== null && pid === owner.pid;
  }

  private async waitPortFree(port: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      if (await isPortFree(port)) return true;
      if (Date.now() >= deadline) return false;
      await delay(100);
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
    if (child && !this.apiSpawnFailed && child.exitCode === null && child.signalCode === null) {
      child.stdin?.end("shutdown\n");
      const closed = this.apiClosed ?? Promise.resolve();
      const exited = await Promise.race([closed.then(() => true), delay(30_000).then(() => false)]);
      if (!exited) {
        appendStartupLog(this.options.root, `Local API pid=${child.pid ?? "unknown"} did not exit after shutdown; force-killing own child`);
        if (typeof child.kill === "function") {
          try {
            child.kill();
          } catch (error) {
            appendStartupLog(this.options.root, `force-kill failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        } else if (child.pid !== undefined) {
          try {
            await terminateProcess(child.pid);
          } catch (error) {
            appendStartupLog(this.options.root, `force-kill failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        await Promise.race([closed.then(() => true), delay(2_000).then(() => false)]);
      }
    }
    this.api = undefined;
    this.apiClosed = undefined;
    this.apiSpawnFailed = false;
    try {
      await this.postgres?.stop();
    } finally {
      this.postgres = undefined;
    }
  }
}
