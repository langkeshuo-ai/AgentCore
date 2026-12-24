import {
  SettingRow,
  SettingsSection,
  SettingsStack,
} from "@/components/settings";
import { Button, Card, ConfirmDialog, PageHeader } from "@/components/ui";
import { Switch } from "@/components/ui/Switch";
import {
  configureGitHubGit,
  githubAvatarSrc,
  githubKeys,
  signOutGitHub,
  useGitHubRepositories,
  useGitHubSession,
} from "@/hooks/useGitHub";
import { useUIStore } from "@/stores/ui";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Github, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

type AccountAction = "configureGit" | "switch" | "signOut";

const ACTION_COPY: Record<
  AccountAction,
  {
    title: string;
    description: string;
    confirm: string;
    tone: "default" | "danger";
  }
> = {
  configureGit: {
    title: "配置 GitHub HTTPS 凭据？",
    description:
      "将运行 gh auth setup-git --hostname github.com，只为当前用户的全局 Git 配置 github.com 的 HTTPS 凭据助手（gh credential helper）。只影响使用系统或全局 GitHub HTTPS 凭据助手的 github.com 操作；不配置 SSH，也不会覆盖仓库自己的凭据设置。要移除 gh 的凭据助手配置，可运行 git config --global --unset-all credential.https://github.com.helper：它只移除 gh 的 credential.helper 配置条目，不会自动恢复之前使用的 GCM 等凭据助手。",
    confirm: "配置凭据助手",
    tone: "default",
  },
  switch: {
    title: "切换 GitHub 账号？",
    description:
      "会先退出当前 GitHub CLI 账号，再打开浏览器登录新账号。若取消登录，当前账号也已经退出。",
    confirm: "退出并切换",
    tone: "danger",
  },
  signOut: {
    title: "退出 GitHub 账号？",
    description:
      "会从本机 GitHub CLI 删除登录凭据，不会撤销 GitHub 网站上的授权。不会删除本地项目、对话或仓库，也不影响系统 Git 已有凭据。",
    confirm: "退出 GitHub",
    tone: "danger",
  },
};

/** Private desktop build: the visible account is the local GitHub CLI identity. */
export function GitHubAccountSettings() {
  const queryClient = useQueryClient();
  const autoRefresh = useUIStore((s) => s.githubAutoRefresh);
  const setAutoRefresh = useUIStore((s) => s.setGithubAutoRefresh);
  const { accountQuery, waiting, signInError, startSignIn, cancelSignIn } =
    useGitHubSession(autoRefresh);
  const result = accountQuery.data;
  const avatarSrc = result?.ok
    ? githubAvatarSrc(result.data.avatarUrl, accountQuery.dataUpdatedAt)
    : null;
  const repositories = useGitHubRepositories(result?.ok === true, autoRefresh);
  const count = repositories.data?.ok ? repositories.data.data.length : null;
  const [accountAction, setAccountAction] = useState<AccountAction | null>(
    null,
  );
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const invalidateGitHub = async () => {
    await queryClient.invalidateQueries({ queryKey: githubKeys.account });
    await queryClient.invalidateQueries({ queryKey: githubKeys.repositories });
  };

  const runAccountAction = async () => {
    if (!accountAction) return;
    const action = accountAction;
    setActionPending(true);
    setActionError(null);
    setActionMessage(null);
    try {
      if (action === "configureGit") {
        const configured = await configureGitHubGit();
        if (configured.ok) {
          setActionMessage(
            "已为 github.com 的 HTTPS Git 操作配置 gh 凭据助手。",
          );
        } else {
          setActionError(configured.message);
        }
        return;
      }
      const signedOut = await signOutGitHub();
      if (!signedOut.ok) {
        setActionError(signedOut.message);
        return;
      }
      await invalidateGitHub();
      if (action === "switch") {
        await startSignIn();
        return;
      }
      setActionMessage("已退出 GitHub；本地项目和对话未受影响。");
    } finally {
      setActionPending(false);
      setAccountAction(null);
    }
  };

  return (
    <div>
      <PageHeader title="GitHub" />
      <SettingsStack className="mt-6 space-y-6">
        <SettingsSection>
          {accountQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 size={16} className="animate-spin" />
              正在读取 GitHub 账户…
            </div>
          ) : result?.ok ? (
            <>
              <Card className="flex flex-wrap items-center gap-4 p-4">
                <span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
                  {avatarSrc ? (
                    <img
                      src={avatarSrc}
                      alt=""
                      className="size-14 object-cover"
                    />
                  ) : (
                    <Github size={24} className="text-muted-foreground" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-medium text-foreground">
                    {result.data.name ?? result.data.login}
                  </p>
                  <p className="truncate text-sm text-muted-foreground">
                    @{result.data.login}
                    {count === null ? "" : ` · ${count} 个仓库`}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="md"
                    aria-label="刷新 GitHub 账户"
                    disabled={
                      accountQuery.isFetching || repositories.isFetching
                    }
                    onClick={() => {
                      void accountQuery.refetch();
                      void repositories.refetch();
                    }}
                    icon={
                      <RefreshCw
                        size={14}
                        className={
                          accountQuery.isFetching || repositories.isFetching
                            ? "animate-spin"
                            : undefined
                        }
                      />
                    }
                  >
                    刷新
                  </Button>
                  <a
                    href={result.data.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    GitHub 主页
                    <ExternalLink size={14} aria-hidden />
                  </a>
                </div>
              </Card>
              <div className="mt-2 flex items-center justify-between gap-3 px-1">
                <div className="min-w-0">
                  <p className="text-sm text-muted-foreground">已连接</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    账户页查询走 GitHub CLI；本地提交、推送仍由系统 Git
                    凭据决定，可在下方为 github.com 的 HTTPS Git 操作配置 gh
                    凭据助手。
                  </p>
                </div>
                <Link
                  to="/repos"
                  className="shrink-0 text-sm font-medium text-primary hover:underline"
                >
                  查看仓库
                </Link>
              </div>
              <div className="mt-4 flex flex-wrap gap-2 px-1">
                <Button
                  size="sm"
                  variant="neutral"
                  onClick={() => setAccountAction("configureGit")}
                >
                  配置 GitHub HTTPS 凭据
                </Button>
                <Button
                  size="sm"
                  variant="neutral"
                  onClick={() => setAccountAction("switch")}
                >
                  切换 GitHub 账号
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => setAccountAction("signOut")}
                >
                  退出 GitHub
                </Button>
              </div>
            </>
          ) : result && result.code !== "NOT_AUTHENTICATED" ? (
            <p role="alert" className="text-sm text-muted-foreground">
              {result.message}
            </p>
          ) : (
            <div className="flex max-w-md flex-col items-start gap-3">
              <span className="flex size-12 items-center justify-center rounded-full bg-muted">
                <Github size={22} className="text-foreground" />
              </span>
              <p className="text-sm text-muted-foreground">
                在浏览器中完成 GitHub 授权。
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
        </SettingsSection>

        <SettingsSection title="Git 与刷新">
          <SettingRow
            surface="bare"
            className="py-1"
            label="自动刷新"
            description="打开 GitHub 或仓库项目页面时，每 60 秒刷新一次；手动刷新始终可用。"
            control={
              <Switch
                checked={autoRefresh}
                label="自动刷新"
                onCheckedChange={setAutoRefresh}
              />
            }
          />
          {actionError ? (
            <p role="alert" className="text-sm text-muted-foreground">
              {actionError}
            </p>
          ) : null}
          {actionMessage ? (
            <output className="block text-sm text-muted-foreground">
              {actionMessage}
            </output>
          ) : null}
        </SettingsSection>
      </SettingsStack>

      <ConfirmDialog
        open={accountAction !== null}
        onOpenChange={(open) => {
          if (!open) setAccountAction(null);
        }}
        title={accountAction ? ACTION_COPY[accountAction].title : ""}
        description={
          accountAction ? ACTION_COPY[accountAction].description : ""
        }
        confirmLabel={
          accountAction ? ACTION_COPY[accountAction].confirm : "确定"
        }
        tone={accountAction ? ACTION_COPY[accountAction].tone : "default"}
        busy={actionPending}
        onConfirm={() => void runAccountAction()}
      />
    </div>
  );
}
