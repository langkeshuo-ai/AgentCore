import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalRuntime } from "../local-runtime/owner";
import { type LocalProfile, localEnvText } from "../local-runtime/profile";

const { spawn, openProfile, stopDb, clock } = vi.hoisted(() => ({
  spawn: vi.fn(),
  openProfile: vi.fn(),
  stopDb: vi.fn(),
  clock: { ms: 0 },
}));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:net", () => ({
  createServer: () => ({
    once() {},
    listen(_port: number, _host: string, cb: () => void) {
      cb();
    },
    close(cb: () => void) {
      cb();
    },
  }),
}));
vi.mock("../local-runtime/profile", async (original) => ({
  ...(await original<typeof import("../local-runtime/profile")>()),
  openProfile,
}));
vi.mock("../local-runtime/postgres", () => ({
  LocalPostgres: class {
    initialise() {}
    start() {}
    createDatabase() {}
    stop = stopDb;
    getPgClient() {
      return { connect() {}, query() {}, end() {} };
    }
  },
}));
vi.mock("node:timers/promises", () => ({
  setTimeout: async (ms: number) => {
    // A successful shutdown wins the race without consuming its watchdog budget.
    if (ms === 30_000) return new Promise(() => {});
    clock.ms += ms;
    if (clock.ms > 310_000) throw new Error("Unbounded startup");
  },
}));

let root: string;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function setup(established = false) {
  root = mkdtempSync(join(tmpdir(), "local-start-"));
  const profile: LocalProfile = {
    version: 1,
    username: "test",
    password: "test",
    postgresPassword: "test",
    jwtSecret: "test",
    encryptionKey: "test",
    established,
  };
  if (established)
    writeFileSync(join(root, "local.env"), localEnvText(root, profile));
  openProfile.mockReturnValue({ profile, fresh: !established });
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null,
    stdin: {
      end: vi.fn(() => {
        child.exitCode = 0;
        child.emit("close");
      }),
    },
  });
  spawn.mockReturnValue(child);
  clock.ms = 0;
  vi.spyOn(Date, "now").mockImplementation(() => clock.ms);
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
  return { runtime, child, authenticate, probe };
}

const reply = (ok: boolean, database: boolean) => ({
  ok,
  json: async () => ({ database }),
});

it.each([false, true])(
  "waits for a cold API on a new program copy (established=%s)",
  async (established) => {
    const { runtime, authenticate, probe, child } = setup(established);
    probe.mockImplementation(async () => {
      if (clock.ms < 210_000) throw new TypeError("not listening yet");
      return reply(true, true);
    });
    await runtime.start();
    expect(authenticate).toHaveBeenCalledTimes(established ? 0 : 1);
    expect(child.stdin.end).not.toHaveBeenCalled();
    expect(existsSync(join(root, "bootstrap.json"))).toBe(false);
    await runtime.stop();
    expect(child.stdin.end).toHaveBeenCalledWith("shutdown\n");
    expect(stopDb).toHaveBeenCalledOnce();
  },
);

it("accepts a ready API immediately", async () => {
  const { runtime, probe } = setup();
  probe.mockResolvedValue(reply(true, true));
  await runtime.start();
  expect(clock.ms).toBe(0);
  await runtime.stop();
});

it.each([
  [true, false],
  [false, true],
])("bounds an unready API (ok=%s, database=%s)", async (ok, db) => {
  const { runtime, probe, authenticate } = setup();
  probe.mockResolvedValue(reply(ok, db));
  await expect(runtime.start()).rejects.toThrow("startup failed");
  expect(clock.ms).toBeLessThan(305_000);
  expect(authenticate).not.toHaveBeenCalled();
  expect(stopDb).toHaveBeenCalledOnce();
});

it.each(["error", "close"])(
  "fails promptly when the API emits %s before readiness",
  async (event) => {
    const { runtime, probe, child, authenticate } = setup();
    probe.mockImplementation(async () => {
      if (event === "close") child.exitCode = 1;
      child.emit(event);
      throw new TypeError("not listening");
    });
    await expect(runtime.start()).rejects.toThrow("startup failed");
    expect(clock.ms).toBeLessThan(2_000);
    expect(authenticate).not.toHaveBeenCalled();
    expect(stopDb).toHaveBeenCalledOnce();
  },
);
