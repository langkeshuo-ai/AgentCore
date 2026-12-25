import { Button } from "@/components/ui";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { hasAutoUpdater } from "@/lib/capabilities";
import { clientVersion } from "@/lib/clientBuildInfo";
import { formatBytes, formatDownloadProgress } from "@/lib/format";
import {
  clientReleaseChannel,
  desktopDownloadUrlForChannel,
} from "@/lib/releaseChannel";
import {
  UPDATE_NOTES_FALLBACK,
  isForceUpdateActive,
  useUpdatesStore,
  usesAutoInstall,
} from "@/stores/updates";
import { Loader2 } from "lucide-react";

/**
 * Consent-first update explanation dialog (发布与门禁.md §1.6).
 *
 * Soft update: only the `available` consent surface — 用户确认后关窗并后台下载。
 * 自动安装平台（Windows / 已签名 macOS / Linux AppImage）走 electron-updater 下载，
 * 完成后提示重启并自动安装；未签名 macOS 等走 GitHub 安装包 + 打开安装器回退。
 * Force-update hard gate: non-dismissible multi-phase（进度 / 就绪 / 安装中 / 重试）；
 * 任意 phase 都保留下载页作为失败出口。
 */
export function UpdateAvailableDialog() {
  const dialogOpen = useUpdatesStore((s) => s.dialogOpen);
  const status = useUpdatesStore((s) => s.status);
  const outdatedMinVersion = useUpdatesStore((s) => s.outdatedMinVersion);
  const closeUpdateDialog = useUpdatesStore((s) => s.closeUpdateDialog);
  const check = useUpdatesStore((s) => s.check);
  const download = useUpdatesStore((s) => s.download);
  const remindLater = useUpdatesStore((s) => s.remindLater);
  const skipVersion = useUpdatesStore((s) => s.skipVersion);
  const install = useUpdatesStore((s) => s.install);
  const installNow = useUpdatesStore((s) => s.installNow);

  if (!hasAutoUpdater()) return null;

  const force = isForceUpdateActive({ outdatedMinVersion });
  const auto = usesAutoInstall(status);

  const version =
    status.phase === "available" ||
    status.phase === "downloading" ||
    status.phase === "downloaded" ||
    status.phase === "installing"
      ? status.version
      : null;

  // Soft: consent only. Force: keep download / ready / installing / error in-dialog.
  const relevant = force
    ? status.phase === "available" ||
      status.phase === "downloading" ||
      status.phase === "downloaded" ||
      status.phase === "installing" ||
      status.phase === "error"
    : status.phase === "available";

  const open = dialogOpen && relevant;

  const releaseNotes =
    status.phase === "available"
      ? status.releaseNotes?.trim() || UPDATE_NOTES_FALLBACK
      : UPDATE_NOTES_FALLBACK;

  const sizeBytes =
    status.phase === "available" ? (status.sizeBytes ?? null) : null;

  const downloadPageUrl = desktopDownloadUrlForChannel(clientReleaseChannel());

  const current = clientVersion();
  const title =
    status.phase === "installing"
      ? `正在安装更新 ${version}`
      : status.phase === "downloaded"
        ? auto
          ? `更新 ${version} 已下载`
          : `安装包 ${version} 已下载`
        : status.phase === "downloading"
          ? `正在下载 ${version}`
          : status.phase === "error"
            ? "更新失败"
            : `发现新版本 ${version ?? ""}`;

  const errorStage = status.phase === "error" ? status.stage : undefined;
  const showRetry =
    status.phase === "error" &&
    (status.retryable !== false || (errorStage === "install" && !auto));
  const retryLabel =
    errorStage === "check"
      ? "重新检查"
      : errorStage === "install" && auto
        ? "重试安装"
        : errorStage === "install"
          ? "打开安装包"
          : "重试下载";
  const onRetry =
    errorStage === "check"
      ? () => void check()
      : errorStage === "install" && auto
        ? () => void installNow()
        : errorStage === "install"
          ? () => void install()
          : () => void download();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !force) closeUpdateDialog();
      }}
    >
      {relevant ? (
        <DialogContent
          size="md"
          className="flex max-h-[min(80vh,32rem)] flex-col gap-0 p-0"
          showClose={!force}
          onEscapeKeyDown={(e) => {
            if (force) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            if (force) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (force) e.preventDefault();
          }}
        >
          <DialogHeader className={force ? undefined : "pr-10"}>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>

          <DialogBody className="flex-1 space-y-3 pb-2">
            <DialogDescription asChild>
              <div className="space-y-3">
                {status.phase === "available" ? (
                  <>
                    <p className="text-sm text-muted-foreground">
                      当前版本 {current}
                      {sizeBytes != null && sizeBytes > 0
                        ? ` · 安装包约 ${formatBytes(sizeBytes)}`
                        : null}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {auto
                        ? "将下载更新，完成后可重启并自动安装（退出应用时也会自动安装）。"
                        : "将下载安装包到本机「下载」文件夹，打开后按向导完成安装。"}
                    </p>
                    <p className="whitespace-pre-wrap text-sm text-foreground">
                      {releaseNotes}
                    </p>
                  </>
                ) : null}

                {force && status.phase === "downloading" ? (
                  <div className="space-y-2">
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

                {force && status.phase === "downloaded" ? (
                  <p className="text-sm text-muted-foreground">
                    {auto
                      ? "更新已下载，重启应用将自动安装；退出应用时也会自动安装。"
                      : "安装包已保存到本机「下载」文件夹，打开后按向导完成安装。"}
                  </p>
                ) : null}

                {force && status.phase === "installing" ? (
                  <p className="text-sm text-muted-foreground">
                    应用即将重启并完成安装，请稍候…
                  </p>
                ) : null}

                {force && status.phase === "error" ? (
                  <p className="text-sm text-muted-foreground">
                    {status.message}
                  </p>
                ) : null}
              </div>
            </DialogDescription>
          </DialogBody>

          <DialogFooter>
            {status.phase === "available" ? (
              <>
                {force ? null : (
                  <>
                    <Button
                      variant="outline"
                      size="md"
                      onClick={() => skipVersion()}
                    >
                      跳过此版本
                    </Button>
                    <Button
                      variant="outline"
                      size="md"
                      onClick={() => remindLater()}
                    >
                      稍后提醒
                    </Button>
                  </>
                )}
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => void download()}
                >
                  {auto ? "下载更新" : "下载安装包"}
                </Button>
              </>
            ) : null}

            {force && status.phase === "downloading" ? (
              <>
                <Button
                  variant="neutral"
                  size="md"
                  disabled
                  icon={<Loader2 size={14} className="animate-spin" />}
                >
                  下载中…
                </Button>
                <a
                  href={downloadPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-xs font-medium text-foreground underline-offset-2 hover:underline"
                >
                  前往下载页手动安装
                </a>
              </>
            ) : null}

            {force && status.phase === "downloaded" ? (
              auto ? (
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => void installNow()}
                >
                  立即重启并安装
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => void install()}
                >
                  打开安装包
                </Button>
              )
            ) : null}

            {force && status.phase === "installing" ? (
              <Button
                variant="neutral"
                size="md"
                disabled
                icon={<Loader2 size={14} className="animate-spin" />}
              >
                正在安装…
              </Button>
            ) : null}

            {force && status.phase === "error" ? (
              <>
                {showRetry ? (
                  <Button variant="primary" size="md" onClick={onRetry}>
                    {retryLabel}
                  </Button>
                ) : null}
                <a
                  href={downloadPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-xs font-medium text-foreground underline-offset-2 hover:underline"
                >
                  前往下载页手动安装
                </a>
              </>
            ) : null}
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
