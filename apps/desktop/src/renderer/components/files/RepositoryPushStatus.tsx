/**
 * [INPUT]: Selected GitHub repository and the read-only commits bridge.
 * [OUTPUT]: Latest push time and bounded recent commit list with retry.
 * [POS]: Repository push view; read-only, no Git writes or credentials.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { Button } from "@/components/ui";
import { useGitHubRepositoryCommits } from "@/hooks/useGitHub";
import type { GitHubRepository } from "@shared/github-contract";
import { ExternalLink, GitCommit, Loader2, RefreshCw } from "lucide-react";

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

export function RepositoryPushStatus({
  repository,
}: {
  repository: GitHubRepository;
}) {
  const query = useGitHubRepositoryCommits(repository.nameWithOwner);
  const result = query.data;
  const commits = result?.ok ? result.data : [];
  const error = result && !result.ok ? result.message : null;
  const pushedAt = formatTime(repository.pushedAt);

  return (
    <div className="h-full min-h-0 overflow-y-auto p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium text-foreground">推送情况</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {pushedAt ? `最近推送 ${pushedAt}` : "暂无推送时间记录"}
            {" · "}
            最近提交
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
