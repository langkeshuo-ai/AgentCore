import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { LocalRuntime } from "../local-runtime/owner";
import { type LocalProfile, localEnvText } from "../local-runtime/profile";

const {
  spawn,
  openProfile,
  inspectPort,
  terminateProcess,
  stopPostgresCluster,
  readPostmasterPid,
  pg,
  state,
} = vi.hoisted(() => ({
  spawn: vi.fn(),
  openProfile: vi.fn(),
  inspectPort: vi.fn(),
  terminateProcess: vi.fn(),
  stopPostgresCluster: vi.fn(),
  readPostmasterPid: vi.fn(),
  pg: {
    start: vi.fn(),
    stop: vi.fn(),
    initialise: vi.fn(),
    createDatabase: vi.fn(),
  },
  state: {
    occupied: new Set<number>(),
    clock: { ms: 0 },
    shutdownTimeoutResolves: false,
  },
}));

vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:net", () => ({
  createServer: () => {
    const handlers: Record<string, () => void> = {};
    return {
      once(event: string, cb: () => void) {
        handlers[event] = cb;
      },
      listen(port: number, _host: string, cb: () => void) {
        if (state.occupied.has(port)) handlers.error?.();
        else cb();
      },
      close(cb: () => void) {
        cb();
      },
    };
  },
}));
vi.mock("../local-runtime/profile", async (original) => ({
  ...(await original<typeof import("../local-runtime/profile")>()),
  openProfile,
}));
vi.mock("../local-runtime/postgres", () => ({
  LocalPostgres: class {
    initialise = pg.initialise;
    start = pg.start;
    createDatabase = pg.createDatabase;
    stop = pg.stop;
    getPgClient() {
      return { connect() {}, query() {}, end() {} };
    }
  },
}));
vi.mock("../local-runtime/process-info", () => ({
  inspectPort,
  terminateProcess,
  stopPostgresCluster,
  readPostmasterPid,
}));
vi.mock("node:timers/promises", () => ({
  setTimeout: async (ms: number) => {
    if (ms === 30_000) {
      if (!state.shutdownTimeoutResolves) return new Promise(() => {});
      state.clock.ms += ms;
      return;
    }
    state.clock.ms += ms;
    if (state.clock.ms > 400_000) throw new Error("Unbounded startup");
  },
}));

let root: string;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  state.occupied.clear();
  state.shutdownTimeoutResolves = false;
  if (root) rmSync(root, { recursive: true, force: true });
});

function makeChild(respondToShutdown = true) {
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null as string | null,
    pid: 4242,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: {
      end: vi.fn((_text: string) => {
        if (respondToShutdown) {
          child.exitCode = 0;
          child.emit("close");
        }
      }),
    },
    kill: vi.fn(() => {
      child.signalCode = "SIGKILL";
      child.emit("close");
    }),
  });
  return child;
}

function setup(
  options: {
    established?: boolean;
    occupied?: number[];
    respondToShutdown?: boolean;
  } = {},
) {
  root = mkdtempSync(join(tmpdir(), "local-recovery-"));
  const profile: LocalProfile = {
    version: 1,
    username: "test",
    password: "test",
    postgresPassword: "test",
    jwtSecret: "test",
    encryptionKey: "test",
    established: options.established ?? false,
  };
  if (profile.established)
    writeFileSync(join(root, "local.env"), localEnvText(root, profile));
  openProfile.mockReturnValue({ profile, fresh: !profile.established });
  state.occupied.clear();
  for (const port of options.occupied ?? []) state.occupied.add(port);
  state.clock.ms = 0;
  state.shutdownTimeoutResolves = false;
  inspectPort.mockResolvedValue(null);
  terminateProcess.mockResolvedValue(undefined);
  stopPostgresCluster.mockResolvedValue(undefined);
  readPostmasterPid.mockReturnValue(null);
  pg.start.mockResolvedValue(undefined);
  pg.stop.mockResolvedValue(undefined);
  pg.initialise.mockResolvedValue(undefined);
  pg.createDatabase.mockResolvedValue(undefined);
  const child = makeChild(options.respondToShutdown ?? true);
  spawn.mockReturnValue(child);
  vi.spyOn(Date, "now").mockImplementation(() => state.clock.ms);
  const probe = vi.fn();
  vi.stubGlobal("fetch", probe);
  const authenticate = vi.fn(async () => {});
  const runtime = new LocalRuntime({
    root,
    python: process.execPath,
    serverDir: root,
    authenticate,
    storage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString(),
    },
  });
  return { runtime, child, probe, authenticate, profile };
}

const reply = (ok: boolean, database: boolean, status = ok ? 200 : 503) => ({
  ok,
  status,
  json: async () => ({ database }),
});
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

it("starts normally when both local ports are free", async () => {
  const { runtime, probe, child, authenticate } = setup();
  probe.mockResolvedValue(reply(true, true));
  await runtime.start();
  expect(inspectPort).not.toHaveBeenCalled();
  expect(terminateProcess).not.toHaveBeenCalled();
  expect(stopPostgresCluster).not.toHaveBeenCalled();
  expect(spawn).toHaveBeenCalledOnce();
  expect(authenticate).toHaveBeenCalledOnce();
  await runtime.stop();
  expect(child.stdin.end).toHaveBeenCalledWith("shutdown\n");
  expect(pg.stop).toHaveBeenCalledOnce();
});

it("reclaims a previous own API holding 18474 and starts", async () => {
  const { runtime, probe } = setup({ occupied: [18474] });
  inspectPort.mockImplementation(async (port: number) =>
    port === 18474
      ? {
          port,
          pid: 7777,
          name: "python.exe",
          commandLine: `"${process.execPath}" -m agentcore.local_runtime`,
        }
      : null,
  );
  terminateProcess.mockImplementation(async (pid: number) => {
    expect(pid).toBe(7777);
    state.occupied.delete(18474);
  });
  probe.mockResolvedValue(reply(true, true));
  await runtime.start();
  expect(terminateProcess).toHaveBeenCalledTimes(1);
  expect(terminateProcess).toHaveBeenCalledWith(7777);
  expect(stopPostgresCluster).not.toHaveBeenCalled();
  expect(spawn).toHaveBeenCalledOnce();
  const log = readFileSync(join(root, "runtime.log"), "utf8");
  expect(log).toContain("[startup]");
  expect(log).toContain("18474");
  expect(log).toContain("7777");
  await runtime.stop();
});

it("stops a previous own PostgreSQL holding 18475 before restarting it", async () => {
  const { runtime, probe } = setup({ occupied: [18475] });
  inspectPort.mockImplementation(async (port: number) =>
    port === 18475
      ? {
          port,
          pid: 8888,
          name: "postgres.exe",
          commandLine: `postgres.exe -D "${join(root, "postgres")}" -p 18475`,
        }
      : null,
  );
  stopPostgresCluster.mockImplementation(async (dir: string) => {
    expect(dir).toBe(root);
    state.occupied.delete(18475);
  });
  probe.mockResolvedValue(reply(true, true));
  await runtime.start();
  expect(stopPostgresCluster).toHaveBeenCalledTimes(1);
  expect(stopPostgresCluster).toHaveBeenCalledWith(root);
  expect(terminateProcess).not.toHaveBeenCalled();
  expect(pg.start).toHaveBeenCalledOnce();
  const log = readFileSync(join(root, "runtime.log"), "utf8");
  expect(log).toContain("[startup]");
  expect(log).toContain("8888");
  await runtime.stop();
});

it("recognizes own PostgreSQL by postmaster.pid even when command line omits the data dir", async () => {
  const { runtime, probe } = setup({ occupied: [18475] });
  readPostmasterPid.mockReturnValue(8888);
  inspectPort.mockImplementation(async (port: number) =>
    port === 18475
      ? {
          port,
          pid: 8888,
          name: "postgres.exe",
          commandLine: "postgres.exe -p 18475",
        }
      : null,
  );
  stopPostgresCluster.mockImplementation(async () => {
    state.occupied.delete(18475);
  });
  probe.mockResolvedValue(reply(true, true));
  await runtime.start();
  expect(readPostmasterPid).toHaveBeenCalledWith(root);
  expect(stopPostgresCluster).toHaveBeenCalledTimes(1);
  expect(terminateProcess).not.toHaveBeenCalled();
  await runtime.stop();
});

it("refuses an external process on 18474 without stopping it", async () => {
  const { runtime } = setup({ occupied: [18474] });
  inspectPort.mockResolvedValue({
    port: 18474,
    pid: 9999,
    name: "other.exe",
    commandLine: "other.exe --serve",
  });
  const error = await runtime.start().then(
    () => null,
    (e: Error) => e,
  );
  expect(error?.message).toMatch(/startup failed/);
  expect(error?.message).toMatch(/18474/);
  expect(error?.message).toMatch(/9999/);
  expect(error?.message).toMatch(/external/);
  expect(terminateProcess).not.toHaveBeenCalled();
  expect(stopPostgresCluster).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(state.occupied.has(18474)).toBe(true);
  const log = readFileSync(join(root, "runtime.log"), "utf8");
  expect(log).toContain("[startup]");
  expect(log).toContain("18474");
  expect(log).toContain("9999");
});

it("refuses an external process on 18475 without stopping it", async () => {
  const { runtime } = setup({ occupied: [18475] });
  inspectPort.mockResolvedValue({
    port: 18475,
    pid: 5555,
    name: "postgres.exe",
    commandLine: 'postgres.exe -D "D:/other/postgres"',
  });
  readPostmasterPid.mockReturnValue(null);
  const error = await runtime.start().then(
    () => null,
    (e: Error) => e,
  );
  expect(error?.message).toMatch(/18475/);
  expect(error?.message).toMatch(/5555/);
  expect(stopPostgresCluster).not.toHaveBeenCalled();
  expect(terminateProcess).not.toHaveBeenCalled();
  expect(state.occupied.has(18475)).toBe(true);
});

it("stops only the own API PID and refuses the external PostgreSQL PID", async () => {
  const { runtime } = setup({ occupied: [18474, 18475] });
  inspectPort.mockImplementation(async (port: number) =>
    port === 18474
      ? {
          port,
          pid: 7777,
          name: "python.exe",
          commandLine: `"${process.execPath}" -m agentcore.local_runtime`,
        }
      : {
          port,
          pid: 5555,
          name: "otherpg.exe",
          commandLine: "otherpg.exe --data D:/other",
        },
  );
  terminateProcess.mockImplementation(async (pid: number) => {
    if (pid === 7777) state.occupied.delete(18474);
  });
  readPostmasterPid.mockReturnValue(null);
  const error = await runtime.start().then(
    () => null,
    (e: Error) => e,
  );
  expect(error?.message).toMatch(/18475/);
  expect(error?.message).toMatch(/5555/);
  expect(terminateProcess).toHaveBeenCalledTimes(1);
  expect(terminateProcess).toHaveBeenCalledWith(7777);
  expect(stopPostgresCluster).not.toHaveBeenCalled();
  expect(state.occupied.has(18475)).toBe(true);
  expect(spawn).not.toHaveBeenCalled();
});

it("surfaces real stderr when the API fails to spawn and stops PostgreSQL", async () => {
  const { runtime, probe, child } = setup();
  probe.mockImplementation(async () => {
    child.stderr.write("ModuleNotFoundError: No module named 'agentcore'\n");
    await flush();
    child.emit("error", new Error("spawn ENOENT"));
    throw new TypeError("not listening");
  });
  const error = await runtime.start().then(
    () => null,
    (e: Error) => e,
  );
  expect(error?.message).toMatch(/startup failed/);
  expect(error?.message).toMatch(/ModuleNotFoundError/);
  expect(error?.message).toMatch(/spawn ENOENT/);
  expect(pg.stop).toHaveBeenCalledOnce();
  const log = readFileSync(join(root, "runtime.log"), "utf8");
  expect(log).toContain("[startup]");
  expect(log).toContain("ModuleNotFoundError");
});

it("surfaces real stderr when the API exits before readiness and stops PostgreSQL", async () => {
  const { runtime, probe, child } = setup();
  probe.mockImplementation(async () => {
    child.stderr.write("FATAL: database connection refused\n");
    await flush();
    child.exitCode = 2;
    child.emit("close");
    throw new TypeError("not listening");
  });
  const error = await runtime.start().then(
    () => null,
    (e: Error) => e,
  );
  expect(error?.message).toMatch(/exited before readiness/);
  expect(error?.message).toMatch(/exitCode=2/);
  expect(error?.message).toMatch(/database connection refused/);
  expect(pg.stop).toHaveBeenCalledOnce();
  const log = readFileSync(join(root, "runtime.log"), "utf8");
  expect(log).toContain("[startup]");
  expect(log).toContain("database connection refused");
});

it("times out an unready API with recent stderr, logs startup and stops PostgreSQL", async () => {
  const { runtime, probe, child } = setup();
  let wrote = false;
  probe.mockImplementation(async () => {
    if (!wrote) {
      wrote = true;
      child.stderr.write("uvicorn: waiting for database\n");
      await flush();
    }
    return reply(false, false);
  });
  const error = await runtime.start().then(
    () => null,
    (e: Error) => e,
  );
  expect(error?.message).toMatch(/readiness timed out/);
  expect(error?.message).toMatch(/uvicorn: waiting for database/);
  expect(state.clock.ms).toBeLessThan(305_000);
  expect(pg.stop).toHaveBeenCalledOnce();
  const log = readFileSync(join(root, "runtime.log"), "utf8");
  expect(log).toContain("[startup]");
  expect(log).toContain("uvicorn: waiting for database");
});

it("stops its own API and PostgreSQL on stop()", async () => {
  const { runtime, probe, child } = setup();
  probe.mockResolvedValue(reply(true, true));
  await runtime.start();
  await runtime.stop();
  expect(child.stdin.end).toHaveBeenCalledWith("shutdown\n");
  expect(child.kill).not.toHaveBeenCalled();
  expect(pg.stop).toHaveBeenCalledOnce();
  expect(terminateProcess).not.toHaveBeenCalled();
});

it("force-kills only its own unresponsive API child and still stops PostgreSQL", async () => {
  const { runtime, probe, child } = setup({ respondToShutdown: false });
  state.shutdownTimeoutResolves = true;
  probe.mockResolvedValue(reply(true, true));
  await runtime.start();
  await runtime.stop();
  expect(child.stdin.end).toHaveBeenCalledWith("shutdown\n");
  expect(child.kill).toHaveBeenCalledOnce();
  expect(pg.stop).toHaveBeenCalledOnce();
  expect(terminateProcess).not.toHaveBeenCalled();
  const log = readFileSync(join(root, "runtime.log"), "utf8");
  expect(log).toContain("[startup]");
  expect(log).toContain("force-killing own child");
});
