import { Button } from "@/components/ui";
import { hasAutoUpdater } from "@/lib/capabilities";
import { clientVersion } from "@/lib/clientBuildInfo";
import { formatDownloadProgress } from "@/lib/format";
import {
  clientReleaseChannel,
  desktopDownloadUrlForChannel,
} from "@/lib/releaseChannel";
import { useUpdatesStore, usesAutoInstall } from "@/stores/updates";
import { AlertTriangle, Loader2 } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Hard force-update gate (发布与门禁 §1.6).
 * Shown when local Electron build < policy.min_desktop_version. Blocks AppShell
 * until the client is updated; web clients never render ({@link hasAutoUpdater}
 * is false). Fail-open: missing policy leaves this hidden.
 *
 * Always exposes a secondary link to this channel’s download page so users are
 * never permanently locked if in-app installer download cannot complete.
 */
export function ForceUpdateGate() {
  const minVersion = useUpdatesStore((s) => s.outdatedMinVersion);
  const status = useUpdatesStore((s) => s.status);
  const check = useUpdatesStore((s) => s.check);
  const download = useUpdatesStore((s) => s.download);
  const install = useUpdatesStore((s) => s.install);
  const installNow = useUpdatesStore((s) => s.installNow);
  const openUpdateDialog = useUpdatesStore((s) => s.openUpdateDialog);

  if (!hasAutoUpdater() || !minVersion) return null;

  const current = clientVersion();
  const auto = usesAutoInstall(status);
  const checking = status.phase === "checking";
  const downloading = status.phase === "downloading";
  const available = status.phase === "available";
  const downloaded = status.phase === "downloaded";
  const installing = status.phase === "installing";
  const downloadPageUrl = desktopDownloadUrlForChannel(clientReleaseChannel());

  let ctaLabel = "检查更新";
  let ctaDisabled = false;
  let ctaIcon: ReactNode = null;
  let onCta: (() => void) | null = () => {
    void check();
  };

  if (installing) {
    ctaLabel = "正在安装…";
    ctaDisabled = true;
    ctaIcon = <Loader2 size={14} className="animate-spin" />;
    onCta = () => {};
  } else if (downloaded) {
    ctaLabel = auto ? "立即重启并安装" : "打开安装包";
    onCta = () => {
      void (auto ? installNow() : install());
    };
  } else if (downloading) {
    ctaLabel = "下载中…";
    ctaDisabled = true;
    ctaIcon = <Loader2 size={14} className="animate-spin" />;
    onCta = () => {};
  } else if (available) {
    ctaLabel = auto ? "下载更新" : "下载安装包";
    onCta = () => {
      openUpdateDialog();
      void download();
    };
  } else if (checking) {
    ctaLabel = "检查中…";
    ctaDisabled = true;
    ctaIcon = <Loader2 size={14} className="animate-spin" />;
    onCta = () => {};
  } else if (status.phase === "error") {
    if (status.stage === "check") {
      ctaLabel = "重新检查";
      onCta = () => {
        void check();
      };
    } else if (status.stage === "install" && auto) {
      ctaLabel = "重试安装";
      onCta = () => {
        void installNow();
      };
    } else if (status.stage === "install") {
      ctaLabel = "打开安装包";
      onCta = () => {
        void install();
      };
    } else {
      ctaLabel = "重试下载";
      onCta = () => {
        void download();
      };
    }
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="force-update-title"
      aria-describedby="force-update-desc"
      className="fixed inset-0 z-40 flex items-center justify-center bg-background/95 p-6"
    >
      <div className="flex w-full max-w-md flex-col items-center gap-4 text-center">
        <AlertTriangle size={28} className="text-primary" aria-hidden />
        <h1
          id="force-update-title"
          className="text-base font-semibold text-foreground"
        >
          当前版本过旧，须更新后才能继续使用
        </h1>
        <p id="force-update-desc" className="text-sm text-muted-foreground">
          当前版本 {current} · 最低要求 {minVersion}
        </p>

        {downloading ? (
          <div className="w-full space-y-2 text-left">
            <p className="text-sm text-muted-foreground">
              下载进度{" "}
              {formatDownloadProgress({
                percent: status.percent,
                transferred: status.transferred,
                total: status.total,
                bytesPerSecond: status.bytesPerSecond,
              })}
            </p>
            <progress
              className="h-2 w-full overflow-hidden rounded-full bg-muted [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary"
              value={Math.min(100, status.percent)}
              max={100}
            />
          </div>
        ) : null}

        {downloaded ? (
          <p className="text-sm text-muted-foreground">
            {auto
              ? "更新已下载，重启应用将自动安装；退出应用时也会自动安装。"
              : "安装包已保存到本机「下载」文件夹，打开后按向导完成安装。"}
          </p>
        ) : null}

        {installing ? (
          <p className="text-sm text-muted-foreground">
            应用即将重启并完成安装，请稍候…
          </p>
        ) : null}

        {status.phase === "error" ? (
          <p className="text-sm text-muted-foreground">{status.message}</p>
        ) : null}

        <Button
          variant="primary"
          size="md"
          disabled={ctaDisabled}
          icon={ctaIcon}
          onClick={onCta ?? undefined}
        >
          {ctaLabel}
        </Button>

        <p className="text-sm text-muted-foreground">
          若无法完成更新，可
          <a
            href={downloadPageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline-offset-2 hover:underline"
          >
            前往下载页手动安装
          </a>
        </p>
      </div>
    </div>
  );
}
