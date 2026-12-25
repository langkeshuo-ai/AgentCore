/**
 * [INPUT]: Electron IPC、GitHub 契约与 gh 子进程执行器。
 * [OUTPUT]: GitHub 账户动作、仓库目录、只读仓库内容与提交列表 IPC。
 * [POS]: 主进程 GitHub 边界；文件读取委托 github-repository-reader。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
  GITHUB_CHANNELS,
  type GitHubAccount,
  type GitHubApi,
  type GitHubErrorCode,
  type GitHubRepository,
  type GitHubResult,
} from "@shared/github-contract";
import { ipcMain } from "electron";
import {
  readGitHubRepository,
  readGitHubRepositoryCommits,
} from "./github-repository-reader";

const GH_TIMEOUT_MS = 20_000;
const GH_BIN = process.env.GITHUB_CLI_PATH?.trim() || "gh";
const COMMON = {
  encoding: "utf8" as const,
  windowsHide: true,
  maxBuffer: 4 * 1024 * 1024,
};

class GhFailure extends Error {
  constructor(readonly code: GitHubErrorCode) {
    super(code);
  }
}

function failure(code: GitHubErrorCode): GitHubResult<never> {
  const message =
    code === "GH_MISSING"
      ? "未找到 GitHub CLI，请先安装 gh。"
      : code === "NOT_AUTHENTICATED"
        ? "尚未登录 GitHub。"
        : code === "SIGN_IN_FAILED"
          ? "GitHub 登录未完成，请重试。"
          : code === "TIMEOUT"
            ? "GitHub 响应超时，请重试。"
            : "GitHub 请求失败，请重试。";
  return { ok: false, code, message };
}

function classify(stderr: string): GitHubErrorCode {
  if (/Git Repository is empty|Git repository is empty/i.test(stderr))
    return "EMPTY_REPOSITORY";
  return /not logged in|not authenticated|authentication (?:required|failed)|gh auth login|http 401|bad credentials|requires authentication/i.test(
    stderr,
  )
    ? "NOT_AUTHENTICATED"
    : "CLI_FAILED";
}

function runGh(
  args: readonly string[],
  timeout = GH_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      GH_BIN,
      [...args],
      { ...COMMON, timeout },
      (error, stdout, stderr) => {
        if (error) {
          const errno = (error as NodeJS.ErrnoException).code;
          if (errno === "ENOENT") return reject(new GhFailure("GH_MISSING"));
          if (error.killed && error.signal)
            return reject(new GhFailure("TIMEOUT"));
          reject(new GhFailure(classify(String(stderr ?? ""))));
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

function asResult<T>(data: T): GitHubResult<T> {
  return { ok: true, data };
}

function catchFailure<T>(error: unknown): GitHubResult<T> {
  return error instanceof GhFailure
    ? failure(error.code)
    : failure("CLI_FAILED");
}

let signInProcess: ChildProcess | null = null;
let signInFailed = false;
let signInCancelled = false;

export function parseGitHubAccount(raw: string): GitHubAccount {
  const value = JSON.parse(raw) as Record<string, unknown>;
  if (
    typeof value.login !== "string" ||
    !value.login ||
    typeof value.html_url !== "string"
  ) {
    throw new Error("GitHub account response is incomplete");
  }
  return {
    login: value.login,
    name: typeof value.name === "string" && value.name ? value.name : null,
    avatarUrl:
      typeof value.avatar_url === "string" && value.avatar_url
        ? value.avatar_url
        : null,
    url: value.html_url,
  };
}

export function parseGitHubRepositories(raw: string): GitHubRepository[] {
  const value = JSON.parse(raw) as unknown;
  if (!Array.isArray(value))
    throw new Error("GitHub repositories response is not a list");
  return value.flatMap((item): GitHubRepository[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.nameWithOwner !== "string" || typeof row.url !== "string")
      return [];
    const language = row.primaryLanguage as
      | { name?: unknown }
      | null
      | undefined;
    return [
      {
        nameWithOwner: row.nameWithOwner,
        description:
          typeof row.description === "string" && row.description
            ? row.description
            : null,
        private: row.isPrivate === true,
        fork: row.isFork === true,
        language: typeof language?.name === "string" ? language.name : null,
        pushedAt: typeof row.pushedAt === "string" ? row.pushedAt : null,
        url: row.url,
      },
    ];
  });
}

const service = {
  async getAccount() {
    try {
      const raw = await runGh([
        "api",
        "user",
        "--jq",
        "{login: .login, name: .name, avatar_url: .avatar_url, html_url: .html_url}",
      ]);
      return asResult(parseGitHubAccount(raw));
    } catch (error) {
      if (
        signInFailed &&
        error instanceof GhFailure &&
        error.code === "NOT_AUTHENTICATED"
      ) {
        return failure("SIGN_IN_FAILED");
      }
      return catchFailure(error);
    }
  },

  async readRepository(request) {
    try {
      return await readGitHubRepository(request, runGh);
    } catch (error) {
      return catchFailure(error);
    }
  },

  async listRepositoryCommits(request) {
    try {
      return await readGitHubRepositoryCommits(request, runGh);
    } catch (error) {
      return catchFailure(error);
    }
  },

  async listRepositories() {
    try {
      const raw = await runGh([
        "repo",
        "list",
        "--limit",
        "100",
        "--json",
        "nameWithOwner,description,isPrivate,pushedAt,primaryLanguage,url,isFork",
      ]);
      return asResult(parseGitHubRepositories(raw));
    } catch (error) {
      return catchFailure(error);
    }
  },

  startSignIn() {
    return new Promise((resolve) => {
      if (signInProcess && signInProcess.exitCode === null) {
        resolve(asResult({ started: true as const }));
        return;
      }
      try {
        signInFailed = false;
        signInCancelled = false;
        const child = spawn(
          GH_BIN,
          [
            "auth",
            "login",
            "--hostname",
            "github.com",
            "--git-protocol",
            "https",
            "--web",
            "--clipboard",
            "--skip-ssh-key",
          ],
          { detached: true, stdio: "ignore", windowsHide: true },
        );
        signInProcess = child;
        child.once("error", (error: NodeJS.ErrnoException) => {
          if (signInProcess === child) signInProcess = null;
          signInFailed = false;
          resolve(
            failure(error.code === "ENOENT" ? "GH_MISSING" : "CLI_FAILED"),
          );
        });
        child.once("spawn", () => {
          child.unref();
          resolve(asResult({ started: true as const }));
        });
        child.once("exit", (code) => {
          if (signInProcess === child) signInProcess = null;
          signInFailed = !signInCancelled && code !== 0;
        });
      } catch {
        resolve(failure("CLI_FAILED"));
      }
    });
  },

  async cancelSignIn() {
    const child = signInProcess;
    signInProcess = null;
    signInCancelled = true;
    signInFailed = false;
    if (child && child.exitCode === null) child.kill();
  },

  async signOut() {
    try {
      await runGh(["auth", "logout", "--hostname", "github.com"]);
      signInFailed = false;
      signInCancelled = false;
      return asResult({ signedOut: true as const });
    } catch (error) {
      return catchFailure(error);
    }
  },

  async configureGit() {
    try {
      await runGh(["auth", "setup-git", "--hostname", "github.com"]);
      return asResult({ configured: true as const });
    } catch (error) {
      return catchFailure(error);
    }
  },
} satisfies GitHubApi;

export const githubService: GitHubApi = service;

let registered = false;

/** Main-process only: renderer receives the narrow result shapes above, never a token. */
export function registerGitHubIpc(): void {
  if (registered) return;
  registered = true;
  ipcMain.handle(GITHUB_CHANNELS.account, () => githubService.getAccount());
  ipcMain.handle(GITHUB_CHANNELS.repositories, () =>
    githubService.listRepositories(),
  );
  ipcMain.handle(GITHUB_CHANNELS.readRepository, (_event, request) =>
    service.readRepository(request),
  );
  ipcMain.handle(GITHUB_CHANNELS.listRepositoryCommits, (_event, request) =>
    service.listRepositoryCommits(request),
  );
  ipcMain.handle(GITHUB_CHANNELS.signIn, () => githubService.startSignIn());
  ipcMain.handle(GITHUB_CHANNELS.cancelSignIn, () =>
    githubService.cancelSignIn(),
  );
  ipcMain.handle(GITHUB_CHANNELS.signOut, () => githubService.signOut());
  ipcMain.handle(GITHUB_CHANNELS.configureGit, () =>
    githubService.configureGit(),
  );
}
