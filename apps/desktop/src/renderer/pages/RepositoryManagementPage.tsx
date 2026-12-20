/**
 * [INPUT]: GitHub 账户和仓库查询、现有 UI 与仓库文件工作台。
 * [OUTPUT]: 仓库筛选目录、应用内文件入口与独立 GitHub 外链。
 * [POS]: repos 路由页面；所选仓库交由 RepositoryFileWorkbench 展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { RepositoryFileWorkbench } from "@/components/files/RepositoryFileWorkbench";
import { Button, Card, PageHeader } from "@/components/ui";
import {
  githubKeys,
  useGitHubRepositories,
  useGitHubSession,
} from "@/hooks/useGitHub";
import { useUIStore } from "@/stores/ui";
import type { GitHubRepository } from "@shared/github-contract";
import { useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  ExternalLink,
  FolderGit2,
  Github,
  Loader2,
  Lock,
  RefreshCw,
} from "lucide-react";
import { useState } from "react";

type RepositoryOrigin = "all" | "owned" | "fork";
type RepositoryVisibility = "all" | "public" | "private";

export function filterGitHubRepositories(
  repositories: readonly GitHubRepository[],
  filters: {
    origin: RepositoryOrigin;
    visibility: RepositoryVisibility;
    language: string;
  },
): GitHubRepository[] {
  return repositories.filter((repo) => {
    if (filters.origin === "owned" && repo.fork) return false;
    if (filters.origin === "fork" && !repo.fork) return false;
    if (filters.visibility === "private" && !repo.private) return false;
    if (filters.visibility === "public" && repo.private) return false;
    if (filters.language !== "all" && repo.language !== filters.language)
      return false;
    return true;
  });
}

function FilterButtons<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset
      aria-label={label}
      className="m-0 flex min-w-0 items-center gap-1 border-0 p-0"
    >
      <span className="mr-1 text-xs text-muted-foreground">{label}</span>
      {options.map((option) => (
        <Button
          key={option.value}
          size="sm"
          variant={value === option.value ? "primary" : "ghost"}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </fieldset>
  );
}

function pushedLabel(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : `最近推送 ${date.toLocaleDateString("zh-CN")}`;
}

/** Private desktop build: sidebar entry replaces the upstream IM inbox. */
export function RepositoryManagementPage() {
  const queryClient = useQueryClient();
  const autoRefresh = useUIStore((s) => s.githubAutoRefresh);
  const { accountQuery, waiting, signInError, startSignIn, cancelSignIn } =
    useGitHubSession(autoRefresh);
  const account = accountQuery.data;
  const repositories = useGitHubRepositories(account?.ok === true, autoRefresh);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedRepository, setSelectedRepository] =
    useState<GitHubRepository | null>(null);
  const [origin, setOrigin] = useState<RepositoryOrigin>("all");
  const [visibility, setVisibility] = useState<RepositoryVisibility>("all");
  const [selectedLanguage, setSelectedLanguage] = useState("all");
  const allRepositories =
    repositories.data?.ok === true ? repositories.data.data : [];
  const languages = Array.from(
    new Set(
      allRepositories
        .map((repo) => repo.language)
        .filter((language): language is string => Boolean(language)),
    ),
  ).sort((a, b) => a.localeCompare(b));
  const language = languages.includes(selectedLanguage)
    ? selectedLanguage
    : "all";
  const filteredRepositories = filterGitHubRepositories(allRepositories, {
    origin,
    visibility,
    language,
  });
  const filtersActive =
    origin !== "all" || visibility !== "all" || language !== "all";
  const clearFilters = () => {
    setOrigin("all");
    setVisibility("all");
    setSelectedLanguage("all");
  };
  const refresh = async () => {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: githubKeys.account });
      await queryClient.invalidateQueries({
        queryKey: githubKeys.repositories,
      });
    } finally {
      setRefreshing(false);
    }
  };

  if (selectedRepository)
    return (
      <RepositoryFileWorkbench
        key={selectedRepository.nameWithOwner}
        repository={selectedRepository}
        onBack={() => setSelectedRepository(null)}
      />
    );

  return (
    <div className="h-full w-full overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-6 py-6">
        <PageHeader
          title="仓库项目管理"
          action={
            <Button
              variant="neutral"
              size="md"
              disabled={refreshing || accountQuery.isFetching}
              icon={
                <RefreshCw
                  size={14}
                  className={refreshing ? "animate-spin" : undefined}
                />
              }
              onClick={() => void refresh()}
            >
              刷新
            </Button>
          }
        />

        {accountQuery.isLoading ? (
          <div className="mt-10 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 size={16} className="animate-spin" />
            正在读取仓库…
          </div>
        ) : account?.ok ? (
          <>
            <div className="mt-6 flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
                {account.data.avatarUrl ? (
                  <img
                    src={account.data.avatarUrl}
                    alt=""
                    className="size-9 object-cover"
                  />
                ) : (
                  <Github size={18} className="text-muted-foreground" />
                )}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {account.data.name ?? account.data.login}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  @{account.data.login}
                  {" · "}推送使用系统 Git 凭据
                </p>
              </div>
            </div>

            {repositories.isLoading ? (
              <div className="mt-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 size={16} className="animate-spin" />
                正在同步仓库…
              </div>
            ) : repositories.data?.ok ? (
              allRepositories.length > 0 ? (
                <>
                  <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2">
                    <FilterButtons
                      label="来源"
                      value={origin}
                      onChange={setOrigin}
                      options={[
                        { value: "all", label: "全部" },
                        { value: "owned", label: "自建" },
                        { value: "fork", label: "Fork" },
                      ]}
                    />
                    <FilterButtons
                      label="可见性"
                      value={visibility}
                      onChange={setVisibility}
                      options={[
                        { value: "all", label: "全部" },
                        { value: "public", label: "公开" },
                        { value: "private", label: "私有" },
                      ]}
                    />
                    <FilterButtons
                      label="语言"
                      value={language}
                      onChange={setSelectedLanguage}
                      options={[
                        { value: "all", label: "全部" },
                        ...languages.map((name) => ({
                          value: name,
                          label: name,
                        })),
                      ]}
                    />
                    <span className="ml-auto text-xs text-muted-foreground">
                      显示 {filteredRepositories.length} /{" "}
                      {allRepositories.length} 个
                    </span>
                  </div>
                  {filteredRepositories.length > 0 ? (
                    <Card className="mt-4 divide-y divide-border overflow-hidden p-0">
                      {filteredRepositories.map((repo) => {
                        const pushed = pushedLabel(repo.pushedAt);
                        const details = [
                          repo.language,
                          repo.private ? "私有" : "公开",
                          repo.fork ? "Fork" : null,
                          pushed,
                        ].filter(Boolean);
                        return (
                          <div
                            key={repo.nameWithOwner}
                            className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-accent/50"
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedRepository(repo)}
                              className="flex min-w-0 flex-1 items-start gap-3 text-left"
                            >
                              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                                {repo.private ? (
                                  <Lock size={15} />
                                ) : (
                                  <BookOpen size={15} />
                                )}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium text-foreground">
                                  {repo.nameWithOwner}
                                </span>
                                {repo.description ? (
                                  <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                                    {repo.description}
                                  </span>
                                ) : null}
                                <span className="mt-1 block text-xs text-muted-foreground">
                                  {details.join(" · ")}
                                </span>
                              </span>
                            </button>
                            <a
                              href={repo.url}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`在 GitHub 打开 ${repo.nameWithOwner}`}
                              className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent"
                            >
                              <ExternalLink
                                size={14}
                                className="mt-1 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            </a>
                          </div>
                        );
                      })}
                    </Card>
                  ) : (
                    <div className="mt-10 flex flex-col items-center gap-3 text-sm text-muted-foreground">
                      <FolderGit2 size={26} className="opacity-50" />
                      没有符合筛选条件的仓库
                      {filtersActive ? (
                        <Button
                          size="sm"
                          variant="neutral"
                          onClick={clearFilters}
                        >
                          清除筛选
                        </Button>
                      ) : null}
                    </div>
                  )}
                </>
              ) : (
                <div className="mt-10 flex flex-col items-center gap-2 text-sm text-muted-foreground">
                  <FolderGit2 size={26} className="opacity-50" />
                  还没有仓库
                </div>
              )
            ) : (
              <p role="alert" className="mt-8 text-sm text-muted-foreground">
                {repositories.data?.message ?? "暂时无法读取仓库。"}
              </p>
            )}
          </>
        ) : account && account.code !== "NOT_AUTHENTICATED" ? (
          <p role="alert" className="mt-8 text-sm text-muted-foreground">
            {account.message}
          </p>
        ) : (
          <div className="mt-12 flex flex-col items-center gap-3 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-muted">
              <Github size={22} className="text-foreground" />
            </span>
            <p className="text-sm text-muted-foreground">
              登录 GitHub 查看账户仓库。
            </p>
            <Button
              size="md"
              disabled={waiting}
              icon={
                waiting ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Github size={14} />
                )
              }
              onClick={() => void startSignIn()}
            >
              {waiting ? "等待 GitHub 登录…" : "使用 GitHub 登录"}
            </Button>
            {waiting ? (
              <Button
                size="md"
                variant="neutral"
                onClick={() => void cancelSignIn()}
              >
                取消登录
              </Button>
            ) : null}
            {signInError ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {signInError}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
