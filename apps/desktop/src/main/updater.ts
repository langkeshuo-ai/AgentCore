import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  UPDATER_CHANNELS,
  type UpdaterErrorStage,
  type UpdaterPhase,
  type UpdaterStatus,
} from "@shared/updater-contract";
import {
  net,
  type BrowserWindow,
  app,
  ipcMain,
  powerMonitor,
  shell,
} from "electron";
import { type UpdateInfo, autoUpdater } from "electron-updater";
import { detectAutoInstallCapability } from "./auto-install-capability";
import {
  downloadHttpToFile,
  fetchLatestDesktopJson,
} from "./installer-download";
import {
  desktopLatestJsonUrl,
  releaseChannelFromDefine,
  resolveInstallerArtifact,
} from "./installer-feed";
import { logDesktop } from "./log-service";

declare const __DESKTOP_RELEASE_CHANNEL__: string | undefined;

// 检查频率（发布与门禁.md §1.6）：启动 + 每 4h + 系统唤醒。
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** 远程熔断查询上限；策略服务抖动不能拖死更新检查。 */
const POLICY_TIMEOUT_MS = 5_000;
/** download-progress 落盘节流，避免刷盘。 */
const PROGRESS_LOG_MIN_MS = 1000;
/** UI 速度用近期窗口，避免全程平均被续传冲高。 */
const SPEED_SAMPLE_MIN_MS = 1500;
/** 单样本速度上限：挡住续传首包把已有字节算进瞬时速率的离谱尖峰。 */
const SPEED_CAP_BPS = 50 * 1024 * 1024;
/** quitAndInstall 后应用仍存活超过此时间 → 视为自动安装未启动，显式报错。 */
const INSTALL_START_TIMEOUT_MS = 15_000;

type CheckTrigger = "startup" | "interval" | "resume" | "manual";
type DownloadMode = "auto" | "manual";

let mainWindow: BrowserWindow | null = null;
/** 与 phase 正交的本机自动安装能力；每次 push 都附带。false 时走 GitHub 手动回退。 */
let autoInstallCapable = true;
let status: UpdaterStatus = { phase: "idle", autoInstallCapable: true };
let pendingVersion = "";
let pendingSizeBytes: number | null = null;
/** 手动回退路径已下载安装包的本机路径；不下发 renderer。 */
let pendingInstallerPath: string | null = null;
let intervalTimer: ReturnType<typeof setInterval> | null = null;
let apiBaseUrl: string | null = null;
let scheduleStarted = false;
let downloadInFlight = false;
let activeDownloadMode: DownloadMode | null = null;
let downloadSettled = false;
let autoUpdateReady = false;
let installInFlight = false;
let installTimer: ReturnType<typeof setTimeout> | null = null;
let checkInFlight: Promise<void> | null = null;
let checkStartedAt = 0;
let lastCheckTrigger: CheckTrigger | null = null;
let availableGeneration = 0;
let lastProgressLogAt = 0;
let downloadStartedAt = 0;
let speedSampleAt = 0;
let speedSampleTransferred = 0;
let displayBytesPerSecond = 0;

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  const text = String(err ?? "").trim();
  return text || fallback;
}

function causeOf(
  err: unknown,
): { name: string; message: string } | string | null {
  if (err == null) return null;
  if (err instanceof Error) return { name: err.name, message: err.message };
  return String(err);
}

function classifyDownloadError(err: unknown): "download" | "verify" {
  const message = errorMessage(err, "");
  if (
    /不完整|网页|校验|长度|content-length|sha512|sha256|checksum|signature|签名/i.test(
      message,
    )
  ) {
    return "verify";
  }
  return "download";
}

function resetSpeedTracker(): void {
  speedSampleAt = 0;
  speedSampleTransferred = 0;
  displayBytesPerSecond = 0;
}

function recentBytesPerSecond(now: number, transferred: number): number {
  if (speedSampleAt === 0) {
    speedSampleAt = now;
    speedSampleTransferred = transferred;
    return displayBytesPerSecond;
  }
  const dt = now - speedSampleAt;
  const dBytes = transferred - speedSampleTransferred;
  if (dBytes < 0) {
    speedSampleAt = now;
    speedSampleTransferred = transferred;
    displayBytesPerSecond = 0;
    return 0;
  }
  if (dt >= SPEED_SAMPLE_MIN_MS) {
    const rate = (dBytes / dt) * 1000;
    displayBytesPerSecond = Math.min(
      SPEED_CAP_BPS,
      Math.max(0, Math.round(rate)),
    );
    speedSampleAt = now;
    speedSampleTransferred = transferred;
  }
  return displayBytesPerSecond;
}

function pushStatus(next: UpdaterPhase): void {
  const full: UpdaterStatus = { ...next, autoInstallCapable };
  status = full;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(UPDATER_CHANNELS.status, full);
  }
}

function currentPhase(): UpdaterPhase {
  const { autoInstallCapable: _capable, ...phase } = status;
  return phase;
}

function sinceCheckMs(): number | null {
  return checkStartedAt > 0 ? Date.now() - checkStartedAt : null;
}

/** 所有 updater 日志统一带 platform；调用方补 stage / version / cause。 */
function logUpdater(
  level: "info" | "warn" | "error",
  event: string,
  fields?: Record<string, unknown>,
): void {
  logDesktop({
    level,
    event,
    fields: { platform: process.platform, ...fields },
  });
}

function desktopChannel(): "stable" | "beta" {
  return releaseChannelFromDefine(
    typeof __DESKTOP_RELEASE_CHANNEL__ !== "undefined"
      ? __DESKTOP_RELEASE_CHANNEL__
      : undefined,
  );
}

/** Normalize electron-updater releaseNotes (string | note list) to plain text. */
function normalizeReleaseNotes(info: UpdateInfo): string | null {
  const raw = info.releaseNotes;
  if (raw == null) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(raw)) {
    const parts: string[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const note = (item as { note?: string | null }).note;
      if (typeof note === "string" && note.trim()) parts.push(note.trim());
    }
    return parts.length > 0 ? parts.join("\n\n") : null;
  }
  return null;
}

function packageSizeBytes(info: UpdateInfo): number | null {
  const files = info.files;
  if (!Array.isArray(files) || files.length === 0) return null;
  let total = 0;
  let any = false;
  for (const f of files) {
    const size = (f as { size?: number }).size;
    if (typeof size === "number" && Number.isFinite(size) && size > 0) {
      total += size;
      any = true;
    }
  }
  return any ? total : null;
}

/**
 * 远程熔断查询（发布与门禁.md §1.6）：检查前查后端策略
 * `GET /updates/policy`，`enabled:false` 即暂停检查（坏版本急停闸）。**fail-open**。
 */
async function updatesEnabled(): Promise<boolean> {
  if (!apiBaseUrl) {
    logUpdater("info", "updater.policy", {
      result: "skip_no_base",
      enabled: true,
      failOpen: true,
      stage: "check",
      durationMs: 0,
    });
    return true;
  }
  const t0 = Date.now();
  try {
    const res = await net.fetch(`${apiBaseUrl}/updates/policy`, {
      signal: AbortSignal.timeout(POLICY_TIMEOUT_MS),
    });
    const durationMs = Date.now() - t0;
    if (!res.ok) {
      logUpdater("warn", "updater.policy", {
        result: "http_fail_open",
        status: res.status,
        enabled: true,
        failOpen: true,
        stage: "check",
        durationMs,
      });
      return true;
    }
    const policy = (await res.json()) as { enabled?: boolean };
    const enabled = policy.enabled !== false;
    logUpdater("info", "updater.policy", {
      result: "ok",
      status: res.status,
      enabled,
      failOpen: false,
      stage: "check",
      durationMs,
    });
    return enabled;
  } catch (err) {
    logUpdater("warn", "updater.policy", {
      result: "network_fail_open",
      enabled: true,
      failOpen: true,
      stage: "check",
      durationMs: Date.now() - t0,
      message: errorMessage(err, "policy request failed"),
      cause: causeOf(err),
    });
    return true;
  }
}

function isDownloadInFlight(): boolean {
  return downloadInFlight || status.phase === "downloading";
}

/** 手动回退路径已落到本机的安装包：检查事件不得冲掉路径。 */
function hasPendingInstaller(): boolean {
  return pendingInstallerPath != null && pendingInstallerPath.length > 0;
}

function hasReadyUpdate(): boolean {
  return (
    status.phase === "downloaded" ||
    status.phase === "installing" ||
    (autoUpdateReady && status.phase === "error" && status.stage === "install")
  );
}

function isInstalling(): boolean {
  return status.phase === "installing";
}

function pushError(
  stage: UpdaterErrorStage,
  message: string,
  opts: {
    retryable?: boolean;
    cause?: unknown;
    extra?: Record<string, unknown>;
  } = {},
): void {
  const phaseBefore = status.phase;
  pushStatus({
    phase: "error",
    message,
    stage,
    retryable: opts.retryable ?? stage !== "check",
  });
  logUpdater("error", "updater.error", {
    stage,
    message,
    phaseBefore,
    version: pendingVersion || undefined,
    cause: causeOf(opts.cause),
    ...opts.extra,
  });
}

function settleDownloadError(
  stage: "download" | "verify",
  message: string,
  cause?: unknown,
): void {
  if (downloadSettled) return;
  downloadSettled = true;
  downloadInFlight = false;
  activeDownloadMode = null;
  pendingInstallerPath = null;
  const durationMs =
    downloadStartedAt > 0 ? Date.now() - downloadStartedAt : null;
  pushError(stage, message, {
    retryable: true,
    cause,
    extra: { durationMs },
  });
  logUpdater("warn", "updater.download_end", {
    result: "rejected",
    stage,
    message,
    cause: causeOf(cause),
    version: pendingVersion || undefined,
    durationMs,
  });
}

function pushDownloaded(mode: DownloadMode, version = pendingVersion): void {
  downloadSettled = true;
  downloadInFlight = false;
  activeDownloadMode = null;
  autoUpdateReady = mode === "auto";
  pushStatus({ phase: "downloaded", version, installMode: mode });
  logUpdater("info", "updater.phase", {
    phase: "downloaded",
    stage: "download",
    version: version || undefined,
    installMode: mode,
    autoInstallCapable,
    durationMs: downloadStartedAt > 0 ? Date.now() - downloadStartedAt : null,
  });
}

async function runCheckOnce(trigger: CheckTrigger): Promise<void> {
  lastCheckTrigger = trigger;
  checkStartedAt = Date.now();
  logUpdater("info", "updater.check_begin", { trigger, stage: "check" });
  if (!(await updatesEnabled())) {
    logUpdater("info", "updater.check_end", {
      trigger,
      result: "skipped_disabled",
      stage: "check",
      durationMs: Date.now() - checkStartedAt,
    });
    return;
  }
  try {
    await autoUpdater.checkForUpdates();
    logUpdater("info", "updater.check_end", {
      trigger,
      result: "resolved",
      stage: "check",
      durationMs: Date.now() - checkStartedAt,
      phase: status.phase,
    });
  } catch (err) {
    logUpdater("warn", "updater.check_end", {
      trigger,
      result: "rejected",
      stage: "check",
      durationMs: Date.now() - checkStartedAt,
      message: errorMessage(err, "check failed"),
      cause: causeOf(err),
    });
  }
}

async function runCheck(trigger: CheckTrigger): Promise<void> {
  if (checkInFlight) {
    logUpdater("info", "updater.check_skipped", {
      trigger,
      reason: "in_flight",
      stage: "check",
    });
    return checkInFlight;
  }
  if (isDownloadInFlight()) {
    logUpdater("info", "updater.check_end", {
      trigger,
      result: "skipped_downloading",
      stage: "check",
      phase: status.phase,
    });
    return;
  }
  if (hasReadyUpdate()) {
    logUpdater("info", "updater.check_end", {
      trigger,
      result: "skipped_ready",
      stage: "check",
      phase: status.phase,
    });
    return;
  }
  checkInFlight = runCheckOnce(trigger).finally(() => {
    checkInFlight = null;
  });
  return checkInFlight;
}

function pushDownloadProgress(transferred: number, total: number): void {
  if (downloadSettled) return;
  const now = Date.now();
  const safeTotal = Math.max(0, Math.round(total || pendingSizeBytes || 0));
  const safeTransferred = Math.max(0, Math.round(transferred));
  const percent =
    safeTotal > 0
      ? Math.min(100, Math.round((safeTransferred / safeTotal) * 100))
      : 0;
  const bytesPerSecond = recentBytesPerSecond(now, safeTransferred);
  pushStatus({
    phase: "downloading",
    version: pendingVersion,
    percent,
    bytesPerSecond,
    transferred: safeTransferred,
    total: safeTotal,
  });
  if (
    lastProgressLogAt === 0 ||
    now - lastProgressLogAt >= PROGRESS_LOG_MIN_MS ||
    percent >= 100
  ) {
    lastProgressLogAt = now;
    logUpdater("info", "updater.download_progress", {
      stage: "download",
      mode: activeDownloadMode ?? undefined,
      version: pendingVersion || undefined,
      percent,
      bytesPerSecond,
      transferred: safeTransferred,
      total: safeTotal,
      sinceDownloadMs: downloadStartedAt > 0 ? now - downloadStartedAt : null,
    });
  }
}

async function resolvePendingInstaller(): Promise<{
  url: string;
  filename: string;
  sha512?: string;
}> {
  const version = pendingVersion.trim();
  if (!version) {
    throw new Error("当前无法开始下载，请重新检查更新");
  }
  const latest = await fetchLatestDesktopJson(
    desktopLatestJsonUrl(desktopChannel()),
  );
  const artifact = resolveInstallerArtifact(version, process.platform, latest);
  if (!artifact) {
    throw new Error("当前平台请前往下载页获取安装包");
  }
  return artifact;
}

async function runAutoDownload(): Promise<void> {
  try {
    await autoUpdater.downloadUpdate();
    // electron-updater 正常会先发 update-downloaded；若事件未到但 Promise 已 resolve，
    // 仍按已下载处理，避免停在 downloading 静默卡死。
    if (!downloadSettled && status.phase === "downloading") {
      pushDownloaded("auto");
    }
  } catch (err) {
    settleDownloadError(
      classifyDownloadError(err),
      `下载更新失败：${errorMessage(err, "未知错误")}。请重试或前往下载页手动安装`,
      err,
    );
  }
}

async function runManualDownload(): Promise<void> {
  try {
    const artifact = await resolvePendingInstaller();
    const destPath = join(app.getPath("downloads"), artifact.filename);
    logUpdater("info", "updater.download_artifact", {
      stage: "download",
      mode: "manual",
      version: pendingVersion || undefined,
      filename: artifact.filename,
      source: "github",
    });
    await downloadHttpToFile({
      url: artifact.url,
      destPath,
      expectedSha512: artifact.sha512,
      onProgress: ({ transferred, total }) => {
        if (activeDownloadMode !== "manual" || downloadSettled) return;
        pushDownloadProgress(transferred, total);
      },
    });
    if (downloadSettled) return;
    downloadSettled = true;
    downloadInFlight = false;
    activeDownloadMode = null;
    pendingInstallerPath = destPath;
    pushStatus({
      phase: "downloaded",
      version: pendingVersion,
      installMode: "manual",
    });
    logUpdater("info", "updater.download_end", {
      result: "resolved",
      stage: "download",
      mode: "manual",
      verification: artifact.sha512
        ? "content-length+min-bytes+sha512"
        : "content-length+min-bytes",
      durationMs: Date.now() - downloadStartedAt,
      version: pendingVersion || undefined,
      filename: artifact.filename,
      phase: "downloaded",
    });
  } catch (err) {
    settleDownloadError(
      classifyDownloadError(err),
      `下载安装包失败：${errorMessage(err, "未知错误")}。请重试或前往下载页手动安装`,
      err,
    );
  }
}

async function runDownload(): Promise<void> {
  if (downloadInFlight) {
    logUpdater("info", "updater.download_skipped", {
      reason: "in_flight",
      stage: "download",
      phase: status.phase,
      version: pendingVersion || undefined,
    });
    return;
  }
  if (installInFlight || status.phase === "installing") {
    logUpdater("info", "updater.download_skipped", {
      reason: "installing",
      stage: "download",
      phase: status.phase,
      version: pendingVersion || undefined,
    });
    return;
  }
  if (status.phase !== "available" && status.phase !== "error") {
    logUpdater("info", "updater.download_skipped", {
      reason: "wrong_phase",
      stage: "download",
      phase: status.phase,
      version: pendingVersion || undefined,
    });
    if (status.phase !== "downloading" && status.phase !== "downloaded") {
      pushError("download", "当前无法开始下载，请重新检查更新", {
        retryable: false,
      });
    }
    return;
  }
  const mode: DownloadMode = autoInstallCapable ? "auto" : "manual";
  activeDownloadMode = mode;
  downloadSettled = false;
  autoUpdateReady = false;
  downloadInFlight = true;
  downloadStartedAt = Date.now();
  lastProgressLogAt = 0;
  pendingInstallerPath = null;
  resetSpeedTracker();
  pushStatus({
    phase: "downloading",
    version: pendingVersion,
    percent: 0,
    bytesPerSecond: 0,
    transferred: 0,
    total: pendingSizeBytes ?? 0,
  });
  logUpdater("info", "updater.download_begin", {
    stage: "download",
    mode,
    version: pendingVersion || undefined,
    sizeBytes: pendingSizeBytes ?? undefined,
    source: mode === "auto" ? "electron-updater" : "github",
  });
  try {
    if (mode === "auto") await runAutoDownload();
    else await runManualDownload();
  } finally {
    if (downloadInFlight && activeDownloadMode === mode && !downloadSettled) {
      if (mode === "auto") {
        pushDownloaded("auto");
      } else {
        settleDownloadError(
          "download",
          "下载安装包失败，请重试或前往下载页手动安装",
        );
      }
    }
    downloadInFlight = false;
    activeDownloadMode = null;
  }
}

function failInstall(message: string, cause?: unknown): void {
  if (installTimer) {
    clearTimeout(installTimer);
    installTimer = null;
  }
  installInFlight = false;
  pushError("install", message, { retryable: true, cause });
  logUpdater("warn", "updater.install_end", {
    result: "rejected",
    stage: "install",
    message,
    cause: causeOf(cause),
    version: pendingVersion || undefined,
  });
}

async function runInstallNow(): Promise<void> {
  if (installInFlight || status.phase === "installing") {
    logUpdater("info", "updater.install_skipped", {
      reason: "in_flight",
      stage: "install",
      phase: status.phase,
      version: pendingVersion || undefined,
    });
    return;
  }
  const canInstall =
    status.phase === "downloaded" ||
    (autoUpdateReady && status.phase === "error" && status.stage === "install");
  if (!canInstall) {
    pushError("install", "更新尚未下载完成，请先下载更新", {
      retryable: status.phase === "available" || status.phase === "error",
    });
    return;
  }
  if (!autoInstallCapable) {
    pushError(
      "install",
      "当前平台不支持自动安装，请点击「打开安装包」或前往下载页手动安装",
      { retryable: false },
    );
    return;
  }
  installInFlight = true;
  pushStatus({ phase: "installing", version: pendingVersion });
  logUpdater("info", "updater.install_begin", {
    stage: "install",
    mode: "auto",
    version: pendingVersion || undefined,
  });
  try {
    // 非静默：保留安装向导，避免用户自定义安装目录被静默覆盖；安装后自动重启。
    autoUpdater.quitAndInstall(false, true);
  } catch (err) {
    failInstall(
      `自动安装启动失败：${errorMessage(err, "未知错误")}。请重试或前往下载页手动安装`,
      err,
    );
    return;
  }
  installTimer = setTimeout(() => {
    installTimer = null;
    if (installInFlight || status.phase === "installing") {
      failInstall(
        "自动安装未启动，请重试或前往下载页手动安装",
        new Error("quitAndInstall did not exit within timeout"),
      );
    }
  }, INSTALL_START_TIMEOUT_MS);
  if (
    typeof installTimer === "object" &&
    installTimer &&
    "unref" in installTimer
  ) {
    (installTimer as NodeJS.Timeout).unref();
  }
}

async function runOpenInstaller(): Promise<void> {
  if (!pendingInstallerPath || !existsSync(pendingInstallerPath)) {
    pendingInstallerPath = null;
    logUpdater("warn", "updater.open_installer", {
      result: "no_file",
      stage: "open",
      version: pendingVersion || undefined,
    });
    pushError("open", "安装包已不存在，请重新下载", { retryable: true });
    return;
  }
  logUpdater("info", "updater.open_installer", {
    stage: "open",
    version: pendingVersion || undefined,
  });
  const err = await shell.openPath(pendingInstallerPath);
  if (err) {
    logUpdater("error", "updater.open_installer", {
      result: "failed",
      stage: "open",
      err,
      cause: err,
      version: pendingVersion || undefined,
    });
    pushError("open", `无法打开安装包：${err}`, {
      retryable: true,
      cause: err,
    });
  }
}

function startSchedule(): void {
  if (scheduleStarted) return;
  scheduleStarted = true;
  logUpdater("info", "updater.schedule_start", {
    firstCheck: true,
    stage: "init",
  });
  void runCheck("startup");
  intervalTimer = setInterval(
    () => void runCheck("interval"),
    CHECK_INTERVAL_MS,
  );
  powerMonitor.on("resume", () => void runCheck("resume"));
}

/**
 * 初始化自动更新。**始终**注册 IPC 句柄；仅打包态接入检查调度与安装包下载。
 */
export function initUpdater(window: BrowserWindow, enabled = true): void {
  mainWindow = window;

  ipcMain.handle(UPDATER_CHANNELS.getStatus, () => status);

  if (!enabled || !app.isPackaged) {
    autoInstallCapable = false;
    status = { phase: "unsupported", autoInstallCapable: false };
    ipcMain.handle(UPDATER_CHANNELS.configure, () => {});
    ipcMain.handle(UPDATER_CHANNELS.check, () => {});
    ipcMain.handle(UPDATER_CHANNELS.download, () => {});
    ipcMain.handle(UPDATER_CHANNELS.openInstaller, () => {});
    ipcMain.handle(UPDATER_CHANNELS.installNow, () => {});
    return;
  }

  void detectAutoInstallCapability().then((capable) => {
    autoInstallCapable = capable;
    autoUpdater.autoInstallOnAppQuit = capable;
    logUpdater("info", "updater.capability", {
      stage: "init",
      autoInstallCapable: capable,
      autoInstallOnAppQuit: capable,
    });
    if (status.phase !== "unsupported") pushStatus(currentPhase());
  });

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableDifferentialDownload = true;

  autoUpdater.on("checking-for-update", () => {
    if (isDownloadInFlight() || hasPendingInstaller() || hasReadyUpdate())
      return;
    availableGeneration += 1;
    pushStatus({ phase: "checking" });
    logUpdater("info", "updater.phase", {
      phase: "checking",
      stage: "check",
      trigger: lastCheckTrigger,
      sinceCheckMs: sinceCheckMs(),
    });
  });
  autoUpdater.on("update-available", (info) => {
    if (isDownloadInFlight() || isInstalling()) return;
    if (hasPendingInstaller() && info.version === pendingVersion) return;
    if (hasReadyUpdate() && info.version === pendingVersion) return;
    const generation = ++availableGeneration;
    void (async () => {
      autoInstallCapable = await detectAutoInstallCapability();
      autoUpdater.autoInstallOnAppQuit = autoInstallCapable;
      if (generation !== availableGeneration) return;
      if (isDownloadInFlight() || isInstalling()) return;
      if (hasPendingInstaller() && info.version === pendingVersion) return;
      if (hasReadyUpdate() && info.version === pendingVersion) return;
      pendingVersion = info.version;
      pendingSizeBytes = packageSizeBytes(info);
      pendingInstallerPath = null;
      autoUpdateReady = false;
      pushStatus({
        phase: "available",
        version: info.version,
        releaseNotes: normalizeReleaseNotes(info),
        sizeBytes: pendingSizeBytes,
      });
      logUpdater("info", "updater.phase", {
        phase: "available",
        stage: "check",
        version: info.version,
        sizeBytes: pendingSizeBytes ?? undefined,
        autoInstallCapable,
        trigger: lastCheckTrigger,
        sinceCheckMs: sinceCheckMs(),
      });
    })();
  });
  autoUpdater.on("update-not-available", () => {
    if (isDownloadInFlight() || hasPendingInstaller() || hasReadyUpdate())
      return;
    availableGeneration += 1;
    pushStatus({ phase: "not-available" });
    logUpdater("info", "updater.phase", {
      phase: "not-available",
      stage: "check",
      trigger: lastCheckTrigger,
      sinceCheckMs: sinceCheckMs(),
    });
  });
  autoUpdater.on("download-progress", (progress) => {
    if (activeDownloadMode !== "auto" || !downloadInFlight || downloadSettled)
      return;
    pushDownloadProgress(progress.transferred, progress.total);
  });
  autoUpdater.on("update-downloaded", (info) => {
    if (activeDownloadMode !== "auto" || downloadSettled) return;
    const version =
      typeof info?.version === "string" && info.version
        ? info.version
        : pendingVersion;
    if (version) pendingVersion = version;
    pushDownloaded("auto", version);
  });
  autoUpdater.on("error", (err) => {
    const message = errorMessage(err, "更新失败");
    if (activeDownloadMode === "auto" && downloadInFlight) {
      settleDownloadError(
        classifyDownloadError(err),
        `下载更新失败：${message}。请重试或前往下载页手动安装`,
        err,
      );
      return;
    }
    if (installInFlight || status.phase === "installing") {
      failInstall(
        `自动安装启动失败：${message}。请重试或前往下载页手动安装`,
        err,
      );
      return;
    }
    // 手动下载期间 electron-updater 的检查错误不得打断下载。
    if (activeDownloadMode === "manual" && downloadInFlight) return;
    if (isDownloadInFlight() || hasPendingInstaller() || hasReadyUpdate())
      return;
    availableGeneration += 1;
    pushError("check", `更新检查失败：${message}。请稍后重试`, {
      retryable: true,
      cause: err,
      extra: {
        trigger: lastCheckTrigger,
        sinceCheckMs: sinceCheckMs(),
        sinceDownloadMs:
          downloadStartedAt > 0 ? Date.now() - downloadStartedAt : null,
      },
    });
  });

  ipcMain.handle(UPDATER_CHANNELS.configure, (_e, baseUrl: unknown) => {
    if (typeof baseUrl !== "string") return;
    apiBaseUrl = baseUrl;
    logUpdater("info", "updater.configure", {
      stage: "init",
      hasBaseUrl: baseUrl.length > 0,
      installerSource: autoInstallCapable ? "electron-updater" : "github",
      channel: desktopChannel(),
    });
    startSchedule();
  });
  ipcMain.handle(UPDATER_CHANNELS.check, () => runCheck("manual"));
  ipcMain.handle(UPDATER_CHANNELS.download, () => runDownload());
  ipcMain.handle(UPDATER_CHANNELS.openInstaller, () => runOpenInstaller());
  ipcMain.handle(UPDATER_CHANNELS.installNow, () => runInstallNow());

  app.on("before-quit", () => {
    if (intervalTimer) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
    if (installTimer) {
      clearTimeout(installTimer);
      installTimer = null;
    }
  });
}
