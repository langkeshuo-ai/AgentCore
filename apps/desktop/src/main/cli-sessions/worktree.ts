/**
 * 会话级受管 git worktree 与代码快照（桌面主进程）。
 *
 * - worktree 由 `git worktree add -b <branch> <path> HEAD` 创建，放在宿主配置的
 *   worktree 根目录或调用方给出的已授权路径下；默认校验拒绝相对路径、磁盘根与
 *   用户主目录。
 * - 每轮结束后把 worktree 当前工作区（含未跟踪但未忽略的文件）写成 git 对象，
 *   记录在 `refs/local-cli/snapshots/<sessionId>/<turnId>`，不移动用户分支或 HEAD。
 * - 回退代码前先把当前工作区（含未跟踪文件）备份到
 *   `refs/local-cli/backups/<sessionId>/<stamp>`，再用 `git clean -fd` +
 *   `git read-tree --reset -u <snapshot>` 恢复快照，因此不会丢失用户未提交改动。
 * - 删除 worktree 前用 `git status --porcelain` 检查未提交改动，有改动直接拒绝。
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, rm, unlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { LocalCliWorktreeInfo } from "@shared/local-cli-contract";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_BUFFER = 2 * 1024 * 1024;
const branchPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

interface GitOutput {
  stdout: string;
  stderr: string;
}

async function git(
  args: readonly string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
): Promise<GitOutput> {
  try {
    const { stdout, stderr } = await execFileAsync("git", [...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      ...(env ? { env } : {}),
    });
    return { stdout: stdout ?? "", stderr: stderr ?? "" };
  } catch (err) {
    const detail = err as { stderr?: string; message?: string };
    const message = (detail.stderr || detail.message || "").trim();
    throw new Error(`git 命令失败：${args[0] ?? ""} ${message}`.trim());
  }
}

/** 校验 worktree 检出目录：绝对路径、非磁盘根、非用户主目录。 */
export function assertSafeWorktreePath(target: string): string {
  if (typeof target !== "string" || !isAbsolute(target)) {
    throw new Error("worktree 路径必须是绝对路径");
  }
  const resolved = resolve(target);
  if (dirname(resolved) === resolved) {
    throw new Error("worktree 路径不能是磁盘根目录");
  }
  if (resolved === resolve(homedir())) {
    throw new Error("worktree 路径不能是用户主目录");
  }
  return resolved;
}

/** 生成默认分支名：local-cli/<sessionId 前 8 位>。 */
export function defaultWorktreeBranch(sessionId: string): string {
  return `local-cli/${sessionId.slice(0, 8)}`;
}

export function assertValidBranchName(branch: string): string {
  if (
    typeof branch !== "string" ||
    !branchPattern.test(branch) ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.endsWith("/") ||
    branch.endsWith(".lock") ||
    branch.endsWith(".")
  ) {
    throw new Error("worktree 分支名不合法");
  }
  return branch;
}

/** 解析工作区所属 git 仓库的顶层目录；非 git 仓库给出清晰错误。 */
export async function gitTopLevel(cwd: string): Promise<string> {
  try {
    const { stdout } = await git(
      ["-C", cwd, "rev-parse", "--is-inside-work-tree"],
      cwd,
    );
    if (stdout.trim() !== "true") throw new Error("not a work tree");
  } catch {
    throw new Error("工作区不是 Git 仓库，无法创建 worktree");
  }
  const { stdout } = await git(
    ["-C", cwd, "rev-parse", "--show-toplevel"],
    cwd,
  );
  const top = stdout.trim();
  if (!top) throw new Error("工作区不是 Git 仓库，无法创建 worktree");
  return resolve(top);
}

export interface CreateWorktreeInput {
  repoCwd: string;
  worktreePath: string;
  branch: string;
}

/** 创建会话级 worktree 并检出独立分支。 */
export async function createWorktree(
  input: CreateWorktreeInput,
): Promise<LocalCliWorktreeInfo> {
  const target = assertSafeWorktreePath(input.worktreePath);
  const branch = assertValidBranchName(input.branch);
  const top = await gitTopLevel(input.repoCwd);
  // 分支已存在时拒绝，避免覆盖或检出到未知历史。
  try {
    await git(
      ["-C", top, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
      top,
    );
    throw new Error(`分支已存在：${branch}`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("分支已存在")) throw err;
  }
  try {
    await lstat(target);
    throw new Error(`worktree 目录已存在：${basename(target)}`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("worktree 目录已存在"))
      throw err;
  }
  await mkdir(dirname(target), { recursive: true });
  await git(["-C", top, "worktree", "add", "-b", branch, target, "HEAD"], top);
  return {
    path: target,
    branch,
    baseCwd: top,
    createdAt: new Date().toISOString(),
  };
}

export interface ListedWorktree {
  path: string;
  branch: string;
}

/** 列出某仓库（或其子目录）登记的全部 worktree。 */
export async function listWorktrees(
  repoCwd: string,
): Promise<ListedWorktree[]> {
  const top = await gitTopLevel(repoCwd);
  const { stdout } = await git(
    ["-C", top, "worktree", "list", "--porcelain"],
    top,
  );
  const result: ListedWorktree[] = [];
  let current: { path?: string; branch?: string } = {};
  const flush = () => {
    if (current.path) {
      result.push({
        path: resolve(current.path),
        branch: current.branch ?? "(detached)",
      });
    }
    current = {};
  };
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) current.path = line.slice(9).trim();
    else if (line.startsWith("branch refs/heads/"))
      current.branch = line.slice("branch refs/heads/".length).trim();
  }
  flush();
  return result;
}

/** 检查 worktree 是否有未提交改动（含未跟踪文件）。 */
export async function worktreeHasChanges(
  worktreePath: string,
): Promise<boolean> {
  if (!existsSync(worktreePath)) return false;
  const { stdout } = await git(
    ["-C", worktreePath, "status", "--porcelain"],
    worktreePath,
  );
  return stdout.trim().length > 0;
}

/**
 * 把当前工作区（含未跟踪但未忽略文件）写成 git 对象并返回 commit，不移动 HEAD。
 * 使用临时 index，避免触碰工作区的真实 index / 暂存区。
 */
async function commitWorktreeState(
  worktreePath: string,
  message: string,
): Promise<string> {
  const tempIndex = join(tmpdir(), `agentcore-cli-index-${randomUUID()}`);
  const env = { ...process.env, GIT_INDEX_FILE: tempIndex };
  try {
    await git(["-C", worktreePath, "add", "-A"], worktreePath, env);
    const { stdout: treeOut } = await git(
      ["-C", worktreePath, "write-tree"],
      worktreePath,
      env,
    );
    const tree = treeOut.trim();
    if (!tree) throw new Error("无法生成 worktree 快照树");
    const { stdout: commitOut } = await git(
      [
        "-C",
        worktreePath,
        "-c",
        "user.name=AgentCore",
        "-c",
        "user.email=agentcore@local",
        "commit-tree",
        tree,
        "-m",
        message,
      ],
      worktreePath,
      env,
    );
    const commit = commitOut.trim();
    if (!commit) throw new Error("无法生成 worktree 快照提交");
    return commit;
  } finally {
    await unlink(tempIndex).catch(() => undefined);
  }
}

export interface CapturedSnapshot {
  ref: string;
  commit: string;
}

/** 记录受管 worktree 在指定轮次后的代码快照。 */
export async function captureWorktreeSnapshot(
  worktreePath: string,
  sessionId: string,
  turnId: string,
): Promise<CapturedSnapshot> {
  const commit = await commitWorktreeState(
    worktreePath,
    `local-cli snapshot ${sessionId} ${turnId}`,
  );
  const ref = `refs/local-cli/snapshots/${sessionId}/${turnId}`;
  await git(["-C", worktreePath, "update-ref", ref, commit], worktreePath);
  return { ref, commit };
}

/** 删除受管 worktree；有未提交改动时拒绝。分支保留不删除。 */
export async function removeWorktree(input: {
  baseCwd: string;
  worktreePath: string;
}): Promise<void> {
  const target = assertSafeWorktreePath(input.worktreePath);
  const top = await gitTopLevel(input.baseCwd);
  if (!existsSync(target)) {
    await git(["-C", top, "worktree", "prune"], top);
    return;
  }
  if (await worktreeHasChanges(target)) {
    throw new Error(
      "worktree 有未提交改动，拒绝删除。请先提交或备份改动后再删除。",
    );
  }
  try {
    await git(["-C", top, "worktree", "remove", target], top);
  } catch (err) {
    throw new Error(
      `删除 worktree 失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export interface RestoreSnapshotResult {
  backupRef: string;
  backupCommit: string;
}

/**
 * 将 worktree 工作区恢复到指定快照提交。
 * 恢复前先把当前工作区（含未跟踪文件）备份到 backups ref，返回该 ref 供用户找回。
 */
export async function restoreWorktreeSnapshot(input: {
  worktreePath: string;
  sessionId: string;
  commit: string;
  stamp?: string;
}): Promise<RestoreSnapshotResult> {
  const { worktreePath, sessionId, commit } = input;
  const target = assertSafeWorktreePath(worktreePath);
  if (!existsSync(target)) {
    throw new Error("worktree 目录不存在，无法恢复代码");
  }
  try {
    await git(["-C", target, "cat-file", "-e", `${commit}^{commit}`], target);
  } catch {
    throw new Error("代码快照不存在或已损坏，无法恢复");
  }
  const stamp = input.stamp ?? `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const backupRef = `refs/local-cli/backups/${sessionId}/${stamp}`;
  const backupCommit = await commitWorktreeState(
    target,
    `local-cli backup before code rewind ${sessionId}`,
  );
  await git(["-C", target, "update-ref", backupRef, backupCommit], target);
  // 先清掉未被快照跟踪的文件（已备份），再让 index 与工作区匹配快照。
  await git(["-C", target, "clean", "-fd"], target);
  await git(["-C", target, "read-tree", "--reset", "-u", commit], target);
  return { backupRef, backupCommit };
}

/** 清理 worktree 检查目录（测试辅助）。 */
export async function rmWorktreeDir(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}
