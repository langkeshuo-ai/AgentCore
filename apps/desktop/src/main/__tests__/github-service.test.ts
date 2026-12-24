import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const cp = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execFile: cp.execFile,
  spawn: cp.spawn,
}));
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
}));

import { githubService } from "../github-service";

type ExecFailure = Error & {
  code?: string;
  killed?: boolean;
  signal?: string;
};
type ExecCallback = (
  error: ExecFailure | null,
  stdout: string,
  stderr: string,
) => void;

function stdout(text: string) {
  cp.execFile.mockImplementation(
    (_cmd: string, _args: string[], _options: unknown, cb: ExecCallback) =>
      cb(null, text, ""),
  );
}

describe("githubService", () => {
  beforeEach(() => {
    cp.execFile.mockReset();
    cp.spawn.mockReset();
  });

  it("reads only the allowlisted GitHub account fields", async () => {
    stdout(
      JSON.stringify({
        login: "octocat",
        name: "Mona",
        avatar_url: "https://avatars.example/o",
        html_url: "https://github.com/octocat",
        email: "private@example.test",
        token: "must-not-cross-ipc",
      }),
    );
    const result = await githubService.getAccount();
    expect(result).toEqual({
      ok: true,
      data: {
        login: "octocat",
        name: "Mona",
        avatarUrl: "https://avatars.example/o",
        url: "https://github.com/octocat",
      },
    });
    expect(cp.execFile).toHaveBeenCalledWith(
      expect.any(String),
      ["api", "user", "--jq", expect.any(String)],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    );
  });

  it("maps repository rows without exposing unknown fields", async () => {
    stdout(
      JSON.stringify([
        {
          nameWithOwner: "octocat/demo",
          description: "Demo",
          isPrivate: true,
          isFork: false,
          primaryLanguage: { name: "TypeScript" },
          pushedAt: "2026-12-18T00:00:00Z",
          url: "https://github.com/octocat/demo",
          token: "must-not-cross-ipc",
        },
      ]),
    );
    const result = await githubService.listRepositories();
    expect(result).toEqual({
      ok: true,
      data: [
        {
          nameWithOwner: "octocat/demo",
          description: "Demo",
          private: true,
          fork: false,
          language: "TypeScript",
          pushedAt: "2026-12-18T00:00:00Z",
          url: "https://github.com/octocat/demo",
        },
      ],
    });
  });

  it.each([
    [
      Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }),
      "",
      "GH_MISSING",
    ],
    [
      new Error("exit 1"),
      "To get started with GitHub CLI, please run: gh auth login",
      "NOT_AUTHENTICATED",
    ],
    [
      Object.assign(new Error("timed out"), {
        killed: true,
        signal: "SIGTERM",
      }),
      "",
      "TIMEOUT",
    ],
    [new Error("exit 1"), "unexpected upstream response", "CLI_FAILED"],
  ])("classifies a CLI failure as %s", async (error, stderr, code) => {
    cp.execFile.mockImplementation(
      (_cmd: string, _args: string[], _options: unknown, cb: ExecCallback) =>
        cb(error as ExecFailure, "", stderr),
    );
    const result = await githubService.getAccount();
    expect(result).toMatchObject({ ok: false, code });
    if (!result.ok) expect(result.message).not.toContain("exit 1");
  });

  it("starts gh's browser login without passing any token in arguments", async () => {
    const child = Object.assign(new EventEmitter(), {
      unref: vi.fn(),
      exitCode: null as number | null,
      kill: vi.fn(),
    });
    cp.spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });
    await expect(githubService.startSignIn()).resolves.toEqual({
      ok: true,
      data: { started: true },
    });
    expect(cp.spawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([
        "auth",
        "login",
        "--hostname",
        "github.com",
        "--web",
        "--clipboard",
        "--skip-ssh-key",
      ]),
      expect.objectContaining({ detached: true, stdio: "ignore" }),
    );
    expect(child.unref).toHaveBeenCalled();
    child.exitCode = 0;
    child.emit("exit", 0);
  });

  it("reports a failed login once the helper exits non-zero", async () => {
    const child = Object.assign(new EventEmitter(), {
      unref: vi.fn(),
      exitCode: null as number | null,
      kill: vi.fn(),
    });
    cp.spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });
    await expect(githubService.startSignIn()).resolves.toMatchObject({
      ok: true,
    });
    child.exitCode = 1;
    child.emit("exit", 1);
    cp.execFile.mockImplementation(
      (_cmd: string, _args: string[], _options: unknown, cb: ExecCallback) =>
        cb(
          new Error("exit 1"),
          "",
          "To get started with GitHub CLI, please run: gh auth login",
        ),
    );
    await expect(githubService.getAccount()).resolves.toMatchObject({
      ok: false,
      code: "SIGN_IN_FAILED",
    });
  });

  it("cancels a pending login and keeps the normal unauthenticated state", async () => {
    const child = Object.assign(new EventEmitter(), {
      unref: vi.fn(),
      exitCode: null as number | null,
      kill: vi.fn(),
    });
    cp.spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });
    await expect(githubService.startSignIn()).resolves.toMatchObject({
      ok: true,
    });
    await githubService.cancelSignIn();
    expect(child.kill).toHaveBeenCalledTimes(1);
    cp.execFile.mockImplementation(
      (_cmd: string, _args: string[], _options: unknown, cb: ExecCallback) =>
        cb(new Error("exit 1"), "", "HTTP 401 requires authentication"),
    );
    await expect(githubService.getAccount()).resolves.toMatchObject({
      ok: false,
      code: "NOT_AUTHENTICATED",
    });
  });

  it("signs out only the github.com CLI account", async () => {
    stdout("");
    await expect(githubService.signOut()).resolves.toEqual({
      ok: true,
      data: { signedOut: true },
    });
    expect(cp.execFile).toHaveBeenCalledWith(
      expect.any(String),
      ["auth", "logout", "--hostname", "github.com"],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    );
  });

  it("configures Git for github.com through gh without exposing a token", async () => {
    stdout("");
    await expect(githubService.configureGit()).resolves.toEqual({
      ok: true,
      data: { configured: true },
    });
    expect(cp.execFile).toHaveBeenCalledWith(
      expect.any(String),
      ["auth", "setup-git", "--hostname", "github.com"],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    );
  });
});
