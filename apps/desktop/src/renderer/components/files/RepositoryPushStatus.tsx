/**
 * [INPUT]: Selected GitHub repository, read-only commits bridge and optional local root.
 * [OUTPUT]: Remote push history plus local ahead/behind and pending worktree summary.
 * [POS]: Repository push view; all Git reads are read-only, no fetch/push/write.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { Button } from "@/components/ui";
import { useGitHubRepositoryCommits } from "@/hooks/useGitHub";
import {
  type PresentGitRepoStatus,
  fetchGitRepoStatus,
} from "@/lib/gitRepoStatus";
import type { GitHubRepository } from "@shared/github-contract";
import type { FsRoot } from "@shared/ipc-contract";
import { ExternalLink, GitCommit, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export function findMatchingLocalRoot(
  repository: GitHubRepository,
  roots: readonly FsRoot[],
): FsRoot | null {
  const expected = repository.nameWithOwner
    .split("/")
    .pop()
    ?.toLocaleLowerCase();
  if (!expected) return null;
  return (
    roots.find((root) => {
      if (!root.absPath || root.missing) return false;
      const name = root.absPath
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop();
      return name?.toLocaleLowerCase() === expected;
    }) ?? null
  );
}

function formatTime(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function LocalStatus({ root }: { root: FsRoot | null }) {
  const [status, setStatus] = useState<PresentGitRepoStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(async () => {
    if (!root) return;
    setLoading(true);
    try {
      setStatus(await fetchGitRepoStatus(root.id));
    } finally {
      setLoading(false);
    }
  }, [root]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section className="mt-4 rounded-lg border p-3" aria-label="本机仓库状态">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-foreground">本机仓库状态</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {root ? `已匹配本机文件夹：${root.name}` : "未匹配同名本机文件夹"}
          </p>
        </div>
        {root ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void refresh()}
            aria-label="刷新本机仓库状态"
          >
            <RefreshCw
              size={14}
              className={loading ? "animate-spin" : undefined}
            />
          </Button>
        ) : null}
      </div>
      {!root ? (
        <p className="mt-3 text-xs text-muted-foreground">
          当前只展示 GitHub 远端提交；绑定本机目录后才显示 ahead/behind
          和待推送改动。
        </p>
      ) : !status ? (
        <p className="mt-3 text-xs text-muted-foreground">
          本机目录不是 Git 仓库，或 Git 状态暂时不可用。
        </p>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-muted-foreground">
          <span>
            分支 <b className="text-foreground">{status.branch}</b>
          </span>
          <span>
            工作区{" "}
            <b className="text-foreground">
              {status.dirty ? "有改动" : "干净"}
            </b>
          </span>
          <span>
            领先远端 <b className="text-foreground">{status.ahead}</b>
          </span>
          <span>
            落后远端 <b className="text-foreground">{status.behind}</b>
          </span>
          <span>
            暂存文件 <b className="text-foreground">{status.staged.length}</b>
          </span>
          <span>
            未暂存文件{" "}
            <b className="text-foreground">{status.unstaged.length}</b>
          </span>
          {status.conflicted.length ? (
            <span className="col-span-2 text-destructive">
              冲突文件 {status.conflicted.length}
            </span>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function RepositoryPushStatus({
  repository,
}: { repository: GitHubRepository }) {
  const query = useGitHubRepositoryCommits(repository.nameWithOwner);
  const [roots, setRoots] = useState<FsRoot[]>([]);
  useEffect(() => {
    void window.fsApi
      ?.listRoots()
      .then((value) => setRoots(value))
      .catch(() => setRoots([]));
  }, []);
  const result = query.data;
  const commits = result?.ok ? result.data : [];
  const error = result && !result.ok ? result.message : null;
  const pushedAt = formatTime(repository.pushedAt);
  const localRoot = findMatchingLocalRoot(repository, roots);

  return (
    <div className="h-full min-h-0 overflow-y-auto p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium text-foreground">推送情况</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {pushedAt ? `最近推送 ${pushedAt}` : "暂无推送时间记录"} · 最近提交
          </p>
        </div>
        <Button
          variant="neutral"
          size="sm"
          disabled={query.isFetching}
          icon={
            <RefreshCw
              size={14}
              className={query.isFetching ? "animate-spin" : undefined}
            />
          }
          onClick={() => void query.refetch()}
        >
          刷新推送
        </Button>
      </div>
      <LocalStatus root={localRoot} />
      {query.isLoading ? (
        <div className="mt-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 size={16} className="animate-spin" />
          正在读取推送情况…
        </div>
      ) : error ? (
        <div className="mt-8 flex flex-col items-center gap-2 text-sm text-muted-foreground">
          <p role="alert">{error}</p>
          <Button
            variant="neutral"
            size="sm"
            onClick={() => void query.refetch()}
          >
            重试
          </Button>
        </div>
      ) : commits.length === 0 ? (
        <div className="mt-8 flex flex-col items-center gap-2 text-sm text-muted-foreground">
          <GitCommit size={24} className="opacity-50" />
          暂无提交记录
        </div>
      ) : (
        <ol className="mt-4 divide-y divide-border rounded-lg border">
          {commits.map((commit) => {
            const when = formatTime(commit.authoredAt);
            const message = commit.message.split("\n")[0] || "未命名提交";
            return (
              <li
                key={commit.sha}
                className="flex items-start gap-3 px-3 py-2.5"
              >
                <GitCommit
                  size={15}
                  className="mt-0.5 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground">{message}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {commit.sha.slice(0, 7)}
                    {commit.authorName ? ` · ${commit.authorName}` : ""}
                    {when ? ` · ${when}` : ""}
                  </p>
                </div>
                {commit.url ? (
                  <a
                    href={commit.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`在 GitHub 打开提交 ${commit.sha.slice(0, 7)}`}
                    className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent"
                  >
                    <ExternalLink size={14} aria-hidden />
                  </a>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
