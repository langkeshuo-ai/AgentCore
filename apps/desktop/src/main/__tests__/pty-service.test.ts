import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { on: vi.fn() },
  ipcMain: { handle: vi.fn() },
}));

vi.mock("../fs-service", () => ({
  getStoredRoot: vi.fn(),
}));

import {
  PTY_PROCESS_NAME_PREFIX,
  PTY_STOP_REJECTED_DETAIL,
} from "@shared/pty-contract";
import { PTY_CHANNELS } from "@shared/pty-contract";
import { ipcMain } from "electron";
import { getStoredRoot } from "../fs-service";
import {
  PTY_BUFFER_CAP,
  PTY_CONCURRENCY_CAP,
  PTY_STOP_REJECTED_KIND,
  WIN_PS_MUTE_BELL_COMMAND,
  appendRingBuffer,
  ptyService,
  registerPtyIpc,
  resolveDefaultShell,
  resolvePtyCwd,
  setPtySpawnerForTests,
  shellDisplayName,
  stripAnsi,
  tailLines,
} from "../pty-service";

function mockPtyHandle() {
  let onData: ((d: string) => void) | null = null;
  let onExit: ((e: { exitCode: number }) => void) | null = null;
  return {
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(() => {
      onExit?.({ exitCode: 0 });
    }),
    onData: (cb: (d: string) => void) => {
      onData = cb;
    },
    onExit: (cb: (e: { exitCode: number }) => void) => {
      onExit = cb;
    },
    emitData: (d: string) => onData?.(d),
  };
}

describe("appendRingBuffer / stripAnsi / shell helpers", () => {
  it("rings at cap", () => {
    expect(appendRingBuffer("AAAA", "BBBB", 6)).toBe("AABBBB");
    expect(appendRingBuffer("", "x".repeat(PTY_BUFFER_CAP + 10)).length).toBe(
      PTY_BUFFER_CAP,
    );
  });

  it("strips ANSI for AI read", () => {
    expect(stripAnsi("\u001b[31mred\u001b[0m")).toBe("red");
  });

  it("tailLines", () => {
    expect(tailLines("a\nb\nc", 2)).toBe("b\nc");
  });

  it("resolveDefaultShell", () => {
    const win = resolveDefaultShell("win32", {});
    expect(win.file).toBe("powershell.exe");
    expect(win.args).toEqual([
      "-NoLogo",
      "-NoExit",
      "-Command",
      WIN_PS_MUTE_BELL_COMMAND,
    ]);
    expect(WIN_PS_MUTE_BELL_COMMAND).toContain("BellStyle None");
    const posix = resolveDefaultShell("linux", { SHELL: "/bin/zsh" });
    expect(posix.file).toBe("/bin/zsh");
    const fallback = resolveDefaultShell("linux", {});
    expect(fallback.file).toBe("/bin/sh");
  });

  it("shellDisplayName", () => {
    expect(shellDisplayName("/bin/bash")).toBe("bash");
  });
});

describe("ptyService accounting", () => {
  beforeEach(() => {
    ptyService.killAll();
    setPtySpawnerForTests(() => mockPtyHandle());
  });

  it("spawns with 用户终端 #N name and shell command", () => {
    const r = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.item.name).toBe(`${PTY_PROCESS_NAME_PREFIX}1`);
    expect(r.value.item.index).toBe(1);
    const list = ptyService.listAsProcessItems("c1");
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe("用户终端 #1");
    expect(list[0]?.command).toBeTruthy();
  });

  it("enforces concurrency cap", () => {
    for (let i = 0; i < PTY_CONCURRENCY_CAP; i++) {
      const r = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
      expect(r.ok).toBe(true);
    }
    const over = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.error.detail).toContain("上限");
    }
  });

  it("rejects AI stop with typed error", () => {
    const r = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rejected = ptyService.rejectStopIfUserTerminal(r.value.session_id);
    expect(rejected).toEqual({
      ok: false,
      error: {
        kind: PTY_STOP_REJECTED_KIND,
        detail: PTY_STOP_REJECTED_DETAIL,
      },
    });
    expect(ptyService.rejectStopIfUserTerminal("not-a-pty")).toBeNull();
  });

  it("readAsProcess strips ANSI", () => {
    const handle = mockPtyHandle();
    setPtySpawnerForTests(() => handle);
    const r = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    handle.emitData("\u001b[32mhi\u001b[0m");
    const value = ptyService.readAsProcess(r.value.session_id);
    expect(value?.output).toBe("hi");
  });

  it("read keeps raw ANSI for hydrate replay", () => {
    const handle = mockPtyHandle();
    setPtySpawnerForTests(() => handle);
    const r = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    handle.emitData("\u001b[32mhi\u001b[0m");
    const value = ptyService.read(r.value.session_id);
    expect(value.ok).toBe(true);
    if (!value.ok) return;
    expect(value.value.output).toBe("\u001b[32mhi\u001b[0m");
    expect(value.value.session_id).toBe(r.value.session_id);
    expect(value.value.status).toBe("running");
  });

  it("read rejects unknown session", () => {
    const value = ptyService.read("missing");
    expect(value.ok).toBe(false);
  });

  it("killConversation clears sessions", () => {
    ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    ptyService.spawn({ conversation_id: "c2", cwd: "/tmp" });
    ptyService.killConversation("c1");
    expect(ptyService.list("c1").sessions).toHaveLength(0);
    expect(ptyService.list("c2").sessions).toHaveLength(1);
  });

  it("indexes do not reuse after kill", () => {
    const a = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    ptyService.kill(a.value.session_id);
    ptyService.killConversation("c1");
    // killConversation resets nextIndex — fresh conversation accounting
    const b = ptyService.spawn({ conversation_id: "c1", cwd: "/tmp" });
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.value.item.index).toBe(1);
  });
});

describe("resolvePtyCwd", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "pty-cwd-")));
    await mkdir(join(dir, "apps"), { recursive: true });
    vi.mocked(getStoredRoot).mockResolvedValue({
      id: "r1",
      name: "ws",
      absPath: dir,
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    vi.mocked(getStoredRoot).mockReset();
  });

  it("resolves subpath under authorized root", async () => {
    const r = await resolvePtyCwd("r1", "apps");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.cwd.replace(/\\/g, "/")).toMatch(/\/apps$/);
    }
  });

  it("rejects lexical escape", async () => {
    const r = await resolvePtyCwd("r1", "../outside");
    expect(r.ok).toBe(false);
  });

  it("rejects cwd that escapes through a symlink ancestor", async () => {
    const outside = await realpath(await mkdtemp(join(tmpdir(), "pty-out-")));
    let linked = true;
    try {
      await symlink(outside, join(dir, "link"), "junction");
    } catch {
      linked = false;
    }
    if (linked) {
      const r = await resolvePtyCwd("r1", "link");
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.detail).toContain("越出");
    }
    await rm(outside, { recursive: true, force: true });
  });
});

describe("pty-contract constants", () => {
  it("exposes stable stop-reject copy", () => {
    expect(PTY_STOP_REJECTED_DETAIL).toContain("仅可由用户关闭");
    expect(PTY_PROCESS_NAME_PREFIX).toBe("用户终端 #");
  });
});

describe("PTY creation disabled at IPC boundary", () => {
  beforeEach(() => ptyService.killAll());
  afterEach(() => {
    ptyService.killAll();
    vi.mocked(getStoredRoot).mockReset();
  });

  it.each([
    { conversation_id: "c1", root_id: "root" },
    null,
    { conversation_id: "", root_id: "" },
  ])(
    "rejects spawn without resolving cwd or launching a shell: %j",
    async (request) => {
      const spawn = vi.fn(() => mockPtyHandle());
      setPtySpawnerForTests(spawn);
      vi.mocked(getStoredRoot).mockResolvedValue({
        id: "root",
        name: "root",
        absPath: process.cwd(),
      });
      vi.mocked(ipcMain.handle).mockClear();
      registerPtyIpc();
      const handler = vi
        .mocked(ipcMain.handle)
        .mock.calls.find(([channel]) => channel === PTY_CHANNELS.spawn)?.[1];
      expect(handler).toBeDefined();
      const result = await handler?.({} as never, request);
      expect(result).toEqual({
        ok: false,
        error: {
          kind: "WorkspaceIOError",
          detail: "用户终端已停用，无法新建 PTY 会话",
        },
      });
      expect(spawn).not.toHaveBeenCalled();
      expect(getStoredRoot).not.toHaveBeenCalled();
      expect(ptyService.list("c1").sessions).toEqual([]);
    },
  );

  it("keeps IPC read, input, resize and close for an existing session", async () => {
    const handle = mockPtyHandle();
    setPtySpawnerForTests(() => handle);
    const created = ptyService.spawn({
      conversation_id: "legacy",
      cwd: process.cwd(),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const id = created.value.session_id;
    handle.emitData("existing output");
    vi.mocked(ipcMain.handle).mockClear();
    registerPtyIpc();
    const invoke = async (channel: string, request: unknown) => {
      const handler = vi
        .mocked(ipcMain.handle)
        .mock.calls.find(([c]) => c === channel)?.[1];
      expect(handler).toBeDefined();
      return handler?.({} as never, request);
    };
    expect(await invoke(PTY_CHANNELS.read, { session_id: id })).toMatchObject({
      ok: true,
      value: { output: "existing output" },
    });
    expect(
      await invoke(PTY_CHANNELS.input, { session_id: id, data: "hello" }),
    ).toMatchObject({ ok: true });
    expect(handle.write).toHaveBeenCalledWith("hello");
    expect(
      await invoke(PTY_CHANNELS.resize, { session_id: id, cols: 90, rows: 30 }),
    ).toMatchObject({ ok: true });
    expect(handle.resize).toHaveBeenCalledWith(90, 30);
    expect(await invoke(PTY_CHANNELS.kill, { session_id: id })).toMatchObject({
      ok: true,
    });
    expect(handle.kill).toHaveBeenCalledOnce();
    expect(ptyService.list("legacy").sessions).toEqual([]);
  });
});
