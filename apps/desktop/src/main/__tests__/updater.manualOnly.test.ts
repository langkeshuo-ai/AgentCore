/**
 * updater 状态机：平台能力分支（自动安装 vs 手动回退）、失败显式化、并发/重复触发、
 * 下载中断与安装超时。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    isPackaged: true,
    capable: true as boolean,
    appVersion: "1.0.0",
    userDataDir: "",
    probeGate: null as Promise<void> | null,
    downloadUpdate: vi.fn(async () => undefined),
    quitAndInstall: vi.fn(),
    downloadHttpToFile: vi.fn(
      async (opts: {
        url: string;
        destPath: string;
        expectedSha512?: string;
        onProgress?: (p: { transferred: number; total: number }) => void;
      }) => {
        mkdirSync(dirname(opts.destPath), { recursive: true });
        writeFileSync(opts.destPath, "installer");
        opts.onProgress?.({ transferred: 2_000_000, total: 2_000_000 });
        return { transferred: 2_000_000, total: 2_000_000 };
      },
    ),
    fetchLatestDesktopJson: vi.fn(async () => ({
      version: "1.2.3",
      winUrl:
        "https://github.com/Lawofall/AgentCore-releases/releases/download/v1.2.3/AgentCore-1.2.3-win-x64.exe",
      winFilename: "AgentCore-1.2.3-win-x64.exe",
      winSha512: "feed-win-hash",
      macUrl:
        "https://github.com/Lawofall/AgentCore-releases/releases/download/v1.2.3/AgentCore-1.2.3-mac-arm64.dmg",
      macFilename: "AgentCore-1.2.3-mac-arm64.dmg",
      macSha512: "feed-mac-hash",
    })),
    openPath: vi.fn(async (_path: string) => ""),
    probeCalls: 0,
    listeners,
    on(event: string, cb: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    },
    emit(event: string, ...args: unknown[]) {
      for (const cb of listeners.get(event) ?? []) cb(...args);
    },
    clearListeners() {
      listeners.clear();
    },
  };
});

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return h.isPackaged;
    },
    getVersion: () => h.appVersion,
    on: vi.fn(),
    getPath: (name: string) =>
      name === "downloads" ? "/tmp/downloads" : h.userDataDir,
  },
  ipcMain: { handle: vi.fn() },
  net: { fetch: vi.fn() },
  powerMonitor: { on: vi.fn() },
  shell: { openPath: (path: string) => h.openPath(path) },
}));

vi.mock("electron-updater", () => ({
  autoUpdater: {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    disableDifferentialDownload: false,
    checkForUpdates: vi.fn(async () => undefined),
    downloadUpdate: () => h.downloadUpdate(),
    quitAndInstall: (...args: unknown[]) => h.quitAndInstall(...args),
    on: (event: string, cb: (...args: unknown[]) => void) => h.on(event, cb),
  },
}));

vi.mock("../installer-download", () => ({
  downloadHttpToFile: (opts: {
    url: string;
    destPath: string;
    expectedSha512?: string;
    onProgress?: (p: { transferred: number; total: number }) => void;
  }) => h.downloadHttpToFile(opts),
  fetchLatestDesktopJson: () => h.fetchLatestDesktopJson(),
}));

vi.mock("../auto-install-capability", () => ({
  detectAutoInstallCapability: async () => {
    h.probeCalls += 1;
    if (h.probeGate) await h.probeGate;
    return h.capable;
  },
}));

vi.mock("../log-service", () => ({ logDesktop: vi.fn() }));

type Status = {
  phase: string;
  version?: string;
  autoInstallCapable?: boolean;
  installMode?: "auto" | "manual";
  stage?: string;
  retryable?: boolean;
  message?: string;
};

async function loadUpdater(enabled = true) {
  const { initUpdater } = await import("../updater");
  const { ipcMain } = await import("electron");
  const { UPDATER_CHANNELS } = await import("@shared/updater-contract");
  vi.mocked(ipcMain.handle).mockClear();
  h.clearListeners();
  h.probeCalls = 0;

  const sent: Status[] = [];
  const window = {
    isDestroyed: () => false,
    webContents: {
      send: (_ch: string, status: Status) => {
        sent.push(status);
      },
    },
  };

  initUpdater(window as never, enabled);

  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  for (const [ch, fn] of vi.mocked(ipcMain.handle).mock.calls) {
    handlers.set(ch as string, fn as (...args: unknown[]) => unknown);
  }
  const invoke = (channel: string, ...args: unknown[]): unknown => {
    const handler = handlers.get(channel);
    if (!handler)
      throw new Error(`updater IPC channel not registered: ${channel}`);
    return handler(...args);
  };
  const lastStatus = (): Status => {
    const status = sent.at(-1);
    if (!status) throw new Error("no updater status pushed to the renderer");
    return status;
  };

  return {
    sent,
    lastStatus,
    channels: UPDATER_CHANNELS,
    configure: () =>
      invoke(UPDATER_CHANNELS.configure, undefined, "http://127.0.0.1:18474"),
    getStatus: () => invoke(UPDATER_CHANNELS.getStatus) as Status,
    check: () => invoke(UPDATER_CHANNELS.check) as Promise<void>,
    download: () => invoke(UPDATER_CHANNELS.download) as Promise<void>,
    openInstaller: () =>
      invoke(UPDATER_CHANNELS.openInstaller) as Promise<void>,
    installNow: () => invoke(UPDATER_CHANNELS.installNow) as Promise<void>,
    emitAvailable: (version = "1.2.3") => {
      h.emit("update-available", {
        version,
        files: [{ url: "x.exe", size: 190_000_000 }],
        releaseNotes: "notes",
      });
    },
    emitChecking: () => h.emit("checking-for-update"),
    emitNotAvailable: () => h.emit("update-not-available"),
    emitProgress: (transferred: number, total: number) =>
      h.emit("download-progress", {
        transferred,
        total,
        percent: Math.round((transferred / total) * 100),
        bytesPerSecond: 1024,
        delta: 0,
      }),
    emitDownloaded: (version = "1.2.3") =>
      h.emit("update-downloaded", { version }),
    emitError: (message = "update check failed") =>
      h.emit("error", new Error(message)),
  };
}

async function waitForPhase(
  u: Awaited<ReturnType<typeof loadUpdater>>,
  phase: string,
) {
  await vi.waitFor(() => {
    expect(u.lastStatus().phase).toBe(phase);
  });
}

describe("updater state machine", () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    // Artifact names are Win/Mac only; GitHub CI runs Linux.
    Object.defineProperty(process, "platform", { value: "win32" });
    h.isPackaged = true;
    h.capable = true;
    h.appVersion = "1.0.0";
    h.userDataDir = mkdtempSync(join(tmpdir(), "agentcore-userdata-"));
    h.probeGate = null;
    h.downloadUpdate.mockReset();
    h.downloadUpdate.mockImplementation(async () => undefined);
    h.quitAndInstall.mockReset();
    h.downloadHttpToFile.mockReset();
    h.downloadHttpToFile.mockImplementation(
      async (opts: {
        url: string;
        destPath: string;
        onProgress?: (p: { transferred: number; total: number }) => void;
      }) => {
        mkdirSync(dirname(opts.destPath), { recursive: true });
        writeFileSync(opts.destPath, "installer");
        opts.onProgress?.({ transferred: 2_000_000, total: 2_000_000 });
        return { transferred: 2_000_000, total: 2_000_000 };
      },
    );
    h.openPath.mockClear();
    h.fetchLatestDesktopJson.mockClear();
    h.clearListeners();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    vi.useRealTimers();
    vi.resetModules();
    if (h.userDataDir) {
      rmSync(h.userDataDir, { recursive: true, force: true });
      h.userDataDir = "";
    }
  });

  it("keeps every updater IPC inert when a packaged local build disables updates", async () => {
    const { autoUpdater } = await import("electron-updater");
    const { net, powerMonitor } = await import("electron");
    vi.mocked(autoUpdater.checkForUpdates).mockClear();
    vi.mocked(net.fetch).mockClear();
    vi.mocked(powerMonitor.on).mockClear();
    const u = await loadUpdater(false);
    expect(u.getStatus()).toEqual({
      phase: "unsupported",
      autoInstallCapable: false,
    });
    await u.configure();
    await u.check();
    await u.download();
    await u.openInstaller();
    await u.installNow();
    expect(h.listeners.size).toBe(0);
    expect(h.probeCalls).toBe(0);
    expect(powerMonitor.on).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(net.fetch).not.toHaveBeenCalled();
    expect(h.fetchLatestDesktopJson).not.toHaveBeenCalled();
    expect(h.downloadHttpToFile).not.toHaveBeenCalled();
    expect(h.downloadUpdate).not.toHaveBeenCalled();
    expect(h.quitAndInstall).not.toHaveBeenCalled();
    expect(h.openPath).not.toHaveBeenCalled();
  });

  it("unsigned mac keeps manual fallback: GitHub installer + openInstaller", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    h.capable = false;
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");
    expect(u.lastStatus()).toMatchObject({
      phase: "available",
      version: "1.2.3",
      autoInstallCapable: false,
    });

    await u.download();
    expect(h.downloadUpdate).not.toHaveBeenCalled();
    expect(h.downloadHttpToFile).toHaveBeenCalledTimes(1);
    expect(h.downloadHttpToFile.mock.calls[0]?.[0]?.expectedSha512).toBe(
      "feed-mac-hash",
    );
    expect(u.getStatus()).toMatchObject({
      phase: "downloaded",
      version: "1.2.3",
      installMode: "manual",
      autoInstallCapable: false,
    });

    await u.openInstaller();
    expect(h.openPath).toHaveBeenCalledTimes(1);
    expect(h.openPath.mock.calls[0]?.[0]).toMatch(/AgentCore-1\.2\.3-/);

    await u.installNow();
    expect(h.quitAndInstall).not.toHaveBeenCalled();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "install",
      retryable: false,
      message: expect.stringMatching(/不支持自动安装/),
    });
  });

  it("signed mac uses electron-updater download and quitAndInstall", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    h.capable = true;
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");
    expect(u.lastStatus().autoInstallCapable).toBe(true);

    await u.download();
    expect(h.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(h.downloadHttpToFile).not.toHaveBeenCalled();
    expect(u.getStatus()).toMatchObject({
      phase: "downloaded",
      version: "1.2.3",
      installMode: "auto",
    });

    vi.useFakeTimers();
    await u.installNow();
    expect(h.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(u.getStatus().phase).toBe("installing");
    vi.clearAllTimers();
  });

  it("windows sets installDirectory to current install dir for silent updates", async () => {
    const { autoUpdater } = await import("electron-updater");
    Reflect.deleteProperty(autoUpdater, "installDirectory");
    await loadUpdater();
    expect(
      (autoUpdater as { installDirectory?: string }).installDirectory,
    ).toBe(dirname(process.execPath));
  });

  it("non-windows does not set installDirectory", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    const { autoUpdater } = await import("electron-updater");
    Reflect.deleteProperty(autoUpdater, "installDirectory");
    await loadUpdater();
    expect(
      (autoUpdater as { installDirectory?: string }).installDirectory,
    ).toBeUndefined();
  });

  it("windows auto path reports progress, marks downloaded, and installs on demand", async () => {
    h.capable = true;
    let releaseDownload: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    h.downloadUpdate.mockImplementationOnce(async () => {
      await held;
    });

    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");

    const downloading = u.download();
    await vi.waitFor(() => {
      expect(u.getStatus().phase).toBe("downloading");
    });
    u.emitProgress(95_000_000, 190_000_000);
    expect(u.getStatus()).toMatchObject({
      phase: "downloading",
      percent: 50,
      transferred: 95_000_000,
      total: 190_000_000,
    });

    u.emitDownloaded("1.2.3");
    expect(u.getStatus()).toMatchObject({
      phase: "downloaded",
      version: "1.2.3",
      installMode: "auto",
    });
    releaseDownload();
    await downloading;
    expect(u.getStatus().phase).toBe("downloaded");

    vi.useFakeTimers();
    await u.installNow();
    expect(h.quitAndInstall).toHaveBeenCalledWith(true, true);
    vi.clearAllTimers();
  });

  it("auto download rejection is explicit and retryable", async () => {
    h.capable = true;
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");

    h.downloadUpdate.mockRejectedValueOnce(
      new Error("sha512 checksum mismatch"),
    );
    await u.download();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "verify",
      retryable: true,
      message: expect.stringMatching(/下载更新失败.*请重试或前往下载页/),
    });

    await u.download();
    expect(h.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(u.getStatus()).toMatchObject({
      phase: "downloaded",
      installMode: "auto",
    });
  });

  it("auto download error event fails the download and is not overwritten by late resolve", async () => {
    h.capable = true;
    let releaseDownload: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    h.downloadUpdate.mockImplementationOnce(async () => {
      await held;
    });

    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");
    const downloading = u.download();
    await vi.waitFor(() => {
      expect(u.getStatus().phase).toBe("downloading");
    });

    u.emitError("network reset");
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "download",
      retryable: true,
      message: expect.stringMatching(/下载更新失败.*network reset/),
    });

    releaseDownload();
    await downloading;
    expect(u.getStatus().phase).toBe("error");
  });

  it("coalesces duplicate download clicks and skips checks while downloading", async () => {
    const { autoUpdater } = await import("electron-updater");
    vi.mocked(autoUpdater.checkForUpdates).mockClear();
    h.capable = true;
    let releaseDownload: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    h.downloadUpdate.mockImplementationOnce(async () => {
      await held;
    });

    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");

    const p1 = u.download();
    const p2 = u.download();
    await vi.waitFor(() => {
      expect(h.downloadUpdate).toHaveBeenCalledTimes(1);
    });
    await u.check();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();

    releaseDownload();
    await Promise.all([p1, p2]);
    expect(h.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(u.getStatus().phase).toBe("downloaded");
  });

  it("manual download failure surfaces stage/retryable and clears pending installer", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    h.capable = false;
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");

    h.downloadHttpToFile.mockRejectedValueOnce(
      new Error("下载失败：安装包不完整（收到 1/10 字节）"),
    );
    await u.download();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "verify",
      retryable: true,
      message: expect.stringMatching(/下载安装包失败.*请重试或前往下载页/),
    });

    await u.openInstaller();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "open",
      message: expect.stringMatching(/安装包已不存在/),
    });
  });

  it("manual download failure followed by retry succeeds and opens the new installer", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    h.capable = false;
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");

    h.downloadHttpToFile.mockRejectedValueOnce(new Error("network reset"));
    await u.download();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "download",
      retryable: true,
      message: expect.stringMatching(/下载安装包失败.*请重试或前往下载页/),
    });

    await u.download();
    expect(h.downloadHttpToFile).toHaveBeenCalledTimes(2);
    expect(u.getStatus()).toMatchObject({
      phase: "downloaded",
      version: "1.2.3",
      installMode: "manual",
      autoInstallCapable: false,
    });

    const destPath = h.downloadHttpToFile.mock.calls[1]?.[0]?.destPath;
    await u.openInstaller();
    expect(h.openPath).toHaveBeenCalledTimes(1);
    expect(h.openPath).toHaveBeenCalledWith(destPath);
    expect(destPath).toMatch(/AgentCore-1.2.3-mac-arm64.dmg$/);
  });

  it("coalesces duplicate manual download clicks into one request", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    h.capable = false;
    let releaseDownload: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    h.downloadHttpToFile.mockImplementation(
      async (opts: {
        url: string;
        destPath: string;
        onProgress?: (p: { transferred: number; total: number }) => void;
      }) => {
        await held;
        mkdirSync(dirname(opts.destPath), { recursive: true });
        writeFileSync(opts.destPath, "installer");
        opts.onProgress?.({ transferred: 2_000_000, total: 2_000_000 });
        return { transferred: 2_000_000, total: 2_000_000 };
      },
    );

    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");

    const p1 = u.download();
    const p2 = u.download();
    await vi.waitFor(() => {
      expect(h.downloadHttpToFile).toHaveBeenCalledTimes(1);
    });
    expect(u.getStatus().phase).toBe("downloading");

    releaseDownload();
    await Promise.all([p1, p2]);
    expect(h.downloadHttpToFile).toHaveBeenCalledTimes(1);
    expect(u.getStatus()).toMatchObject({
      phase: "downloaded",
      version: "1.2.3",
      installMode: "manual",
    });
  });

  it("openInstaller without a file pushes error", async () => {
    const u = await loadUpdater();
    await u.openInstaller();
    expect(h.openPath).not.toHaveBeenCalled();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "open",
      message: expect.stringMatching(/安装包已不存在/),
    });
  });

  it("check events during manual download do not interrupt; openInstaller still works", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    h.capable = false;
    const { autoUpdater } = await import("electron-updater");
    vi.mocked(autoUpdater.checkForUpdates).mockClear();

    let releaseDownload: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    h.downloadHttpToFile.mockImplementation(
      async (opts: {
        url: string;
        destPath: string;
        onProgress?: (p: { transferred: number; total: number }) => void;
      }) => {
        await held;
        mkdirSync(dirname(opts.destPath), { recursive: true });
        writeFileSync(opts.destPath, "installer");
        opts.onProgress?.({ transferred: 2_000_000, total: 2_000_000 });
        return { transferred: 2_000_000, total: 2_000_000 };
      },
    );

    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");

    const downloading = u.download();
    await vi.waitFor(() => {
      expect(u.getStatus().phase).toBe("downloading");
    });

    await u.check();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();

    u.emitChecking();
    u.emitAvailable("1.2.3");
    u.emitNotAvailable();
    u.emitError();
    expect(u.getStatus().phase).toBe("downloading");

    releaseDownload();
    await downloading;
    expect(u.getStatus().phase).toBe("downloaded");

    await u.openInstaller();
    expect(h.openPath).toHaveBeenCalledTimes(1);
    expect(h.openPath.mock.calls[0]?.[0]).toMatch(/AgentCore-1\.2\.3-/);
  });

  it("same version update-available after manual download keeps installer; different version clears", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    h.capable = false;
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");
    await u.download();
    const destPath = h.downloadHttpToFile.mock.calls[0]?.[0]?.destPath;
    expect(u.getStatus().phase).toBe("downloaded");

    u.emitChecking();
    u.emitAvailable("1.2.3");
    u.emitNotAvailable();
    u.emitError();
    expect(u.getStatus().phase).toBe("downloaded");

    await u.openInstaller();
    expect(h.openPath).toHaveBeenCalledWith(destPath);

    u.emitAvailable("2.0.0");
    await vi.waitFor(() => {
      expect(u.getStatus()).toMatchObject({
        phase: "available",
        version: "2.0.0",
      });
    });

    h.openPath.mockClear();
    await u.openInstaller();
    expect(h.openPath).not.toHaveBeenCalled();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      message: expect.stringMatching(/安装包已不存在/),
    });
  });

  it("installNow before download completes surfaces an explicit error", async () => {
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");
    await u.installNow();
    expect(h.quitAndInstall).not.toHaveBeenCalled();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "install",
      retryable: true,
      message: expect.stringMatching(/尚未下载完成/),
    });
  });

  it("quitAndInstall throw and timeout both surface install errors", async () => {
    h.capable = true;
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    await waitForPhase(u, "available");
    await u.download();
    expect(u.getStatus().phase).toBe("downloaded");

    h.quitAndInstall.mockImplementationOnce(() => {
      throw new Error("installer missing");
    });
    await u.installNow();
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "install",
      retryable: true,
      message: expect.stringMatching(/自动安装启动失败.*installer missing/),
    });

    // Retry install directly from the install-error state, then simulate quitAndInstall doing nothing.
    vi.useFakeTimers();
    h.quitAndInstall.mockImplementationOnce(() => undefined);
    await u.installNow();
    expect(u.getStatus().phase).toBe("installing");
    vi.advanceTimersByTime(15_000);
    expect(u.getStatus()).toMatchObject({
      phase: "error",
      stage: "install",
      message: expect.stringMatching(/自动安装未启动/),
    });
    vi.clearAllTimers();
  });

  it("coalesces concurrent checks", async () => {
    const { autoUpdater } = await import("electron-updater");
    vi.mocked(autoUpdater.checkForUpdates).mockClear();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(autoUpdater.checkForUpdates).mockImplementationOnce(async () => {
      await held;
      return null;
    });
    const u = await loadUpdater();
    const p1 = u.check();
    const p2 = u.check();
    await vi.waitFor(() => {
      expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    });
    release();
    await Promise.all([p1, p2]);
  });

  it("silent install failure is recovered on next launch and retries with non-silent wizard", async () => {
    h.capable = true;
    const markerPath = join(h.userDataDir, "update-install-attempt.json");
    const first = await loadUpdater();
    first.emitAvailable("1.2.3");
    await waitForPhase(first, "available");
    await first.download();
    expect(first.getStatus().phase).toBe("downloaded");

    vi.useFakeTimers();
    await first.installNow();
    expect(h.quitAndInstall).toHaveBeenCalledWith(true, true);
    vi.clearAllTimers();
    vi.useRealTimers();

    expect(existsSync(markerPath)).toBe(true);
    expect(JSON.parse(readFileSync(markerPath, "utf8"))).toMatchObject({
      version: "1.2.3",
      attempts: 1,
    });

    // 安装失败后应用仍是旧版：重新加载模块模拟下次启动。
    vi.resetModules();
    const second = await loadUpdater();
    expect(second.getStatus()).toMatchObject({
      phase: "error",
      stage: "download",
      retryable: true,
      message: expect.stringMatching(/上次自动更新.*未完成/),
    });

    await second.download();
    expect(second.getStatus()).toMatchObject({
      phase: "downloaded",
      version: "1.2.3",
      installMode: "auto",
    });

    vi.useFakeTimers();
    await second.installNow();
    expect(h.quitAndInstall).toHaveBeenLastCalledWith(false, true);
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("clears install attempt marker once the app version reaches the attempted version", async () => {
    const markerPath = join(h.userDataDir, "update-install-attempt.json");
    writeFileSync(
      markerPath,
      JSON.stringify({
        version: "1.2.3",
        attempts: 1,
        attemptedAt: Date.now(),
      }),
      "utf8",
    );
    h.appVersion = "1.2.3";
    const u = await loadUpdater();
    expect(u.getStatus().phase).toBe("idle");
    expect(existsSync(markerPath)).toBe(false);
  });

  it("stale update-available probe does not overwrite a newer not-available result", async () => {
    let releaseProbe: () => void = () => {};
    h.probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const u = await loadUpdater();
    u.emitAvailable("1.2.3");
    u.emitNotAvailable();
    expect(u.getStatus().phase).toBe("not-available");
    releaseProbe();
    await Promise.resolve();
    await Promise.resolve();
    expect(u.getStatus().phase).toBe("not-available");
  });
});
