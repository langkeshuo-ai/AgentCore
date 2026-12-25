import { Button } from "@/components/ui";
import { createGitHubRepositorySource } from "@/services/sources/githubRepositorySource";
import type { GitHubRepository } from "@shared/github-contract";
import { ArrowLeft, ExternalLink } from "lucide-react";
/**
 * [INPUT]: Selected repository metadata and read-only GitHub file/commit sources.
 * [OUTPUT]: Repository navigation with project files and push-status tabs.
 * [POS]: Keyed repository-only host; isolates pending reads and tabs per selection.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { useMemo, useState } from "react";
import { FileWorkbench } from "./FileWorkbench";
import { RepositoryPushStatus } from "./RepositoryPushStatus";
const EMPTY_WORKSPACES: [] = [];
export function RepositoryFileWorkbench({
  repository,
  onBack,
}: {
  repository: GitHubRepository;
  onBack: () => void;
}) {
  const [view, setView] = useState<"files" | "pushes">("files");
  const source = useMemo(
    () => createGitHubRepositorySource(repository.nameWithOwner),
    [repository.nameWithOwner],
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2">
        <Button
          variant="ghost"
          size="sm"
          icon={<ArrowLeft size={14} />}
          onClick={onBack}
        >
          仓库项目
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {repository.nameWithOwner}
        </span>
        <a
          href={repository.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`在 GitHub 打开 ${repository.nameWithOwner}`}
          className="rounded p-1 text-muted-foreground hover:bg-accent"
        >
          <ExternalLink size={14} />
        </a>
      </div>
      <div
        role="tablist"
        aria-label="仓库项目视图"
        className="flex shrink-0 items-center gap-1 border-b px-4 py-1.5"
      >
        <Button
          role="tab"
          aria-selected={view === "files"}
          variant={view === "files" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setView("files")}
        >
          仓库项目文件
        </Button>
        <Button
          role="tab"
          aria-selected={view === "pushes"}
          variant={view === "pushes" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setView("pushes")}
        >
          推送情况
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {view === "files" ? (
          <FileWorkbench
            key={source.id}
            externalSource={source}
            workspaces={EMPTY_WORKSPACES}
            isLoading={false}
            isError={false}
            onRetry={() => {}}
            fsAvailable={false}
          />
        ) : (
          <RepositoryPushStatus repository={repository} />
        )}
      </div>
    </div>
  );
}
