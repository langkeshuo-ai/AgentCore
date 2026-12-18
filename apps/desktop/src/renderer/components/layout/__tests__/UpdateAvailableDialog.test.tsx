// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/capabilities", () => ({
  hasAutoUpdater: vi.fn(() => true),
  hasLocalFiles: () => true,
}));
vi.mock("@/lib/clientBuildInfo", () => ({
  clientVersion: vi.fn(() => "0.6.1"),
}));

import { hasAutoUpdater } from "@/lib/capabilities";
import { useUpdatesStore } from "@/stores/updates";
import { UpdateAvailableDialog } from "../UpdateAvailableDialog";

const hasAutoUpdaterMock = vi.mocked(hasAutoUpdater);

beforeEach(() => {
  hasAutoUpdaterMock.mockReturnValue(true);
  useUpdatesStore.setState({
    status: {
      phase: "available",
      version: "0.7.0",
      releaseNotes: "重要修复",
      sizeBytes: 2048,
      autoInstallCapable: true,
    },
    dialogOpen: true,
    outdatedMinVersion: null,
    check: vi.fn(() => Promise.resolve()),
    download: vi.fn(() => Promise.resolve()),
    remindLater: vi.fn(),
    skipVersion: vi.fn(),
    closeUpdateDialog: vi.fn(),
    install: vi.fn(() => Promise.resolve()),
    installNow: vi.fn(() => Promise.resolve()),
  });
});

afterEach(() => {
  cleanup();
  useUpdatesStore.setState({
    status: { phase: "idle", autoInstallCapable: true },
    dialogOpen: false,
    outdatedMinVersion: null,
  });
});

describe("UpdateAvailableDialog", () => {
  it("renders version, notes, size and three actions for auto-install platforms", () => {
    render(<UpdateAvailableDialog />);
    expect(screen.getByText("发现新版本 0.7.0")).toBeTruthy();
    expect(screen.getByText(/当前版本 0\.6\.1/)).toBeTruthy();
    expect(screen.getByText("重要修复")).toBeTruthy();
    expect(screen.getByText(/重启并自动安装/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "下载更新" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "稍后提醒" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "跳过此版本" })).toBeTruthy();
  });

  it("falls back to default notes when feed empty", () => {
    useUpdatesStore.setState({
      status: {
        phase: "available",
        version: "0.7.0",
        releaseNotes: null,
        autoInstallCapable: true,
      },
    });
    render(<UpdateAvailableDialog />);
    expect(screen.getByText("修复与体验改进")).toBeTruthy();
  });

  it("calls download on 下载更新", () => {
    const download = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({ download });
    render(<UpdateAvailableDialog />);
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    expect(download).toHaveBeenCalled();
  });

  it("autoInstallCapable:false still offers in-app installer download", () => {
    const download = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({
      download,
      status: {
        phase: "available",
        version: "0.7.0",
        releaseNotes: "重要修复",
        autoInstallCapable: false,
      },
    });
    render(<UpdateAvailableDialog />);
    expect(screen.queryByText(/此版本需手动下载安装/)).toBeNull();
    expect(screen.getByText(/下载安装包到本机「下载」文件夹/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下载安装包" }));
    expect(download).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "稍后提醒" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "跳过此版本" })).toBeTruthy();
  });

  it("soft update does not keep a download-progress dialog", () => {
    useUpdatesStore.setState({
      status: {
        phase: "downloading",
        version: "0.7.0",
        percent: 42,
        bytesPerSecond: 524_288,
        transferred: 83_886_080,
        total: 198_180_864,
        autoInstallCapable: true,
      },
      dialogOpen: true,
      outdatedMinVersion: null,
    });
    render(<UpdateAvailableDialog />);
    expect(screen.queryByText(/下载进度/)).toBeNull();
    expect(screen.queryByRole("button", { name: "后台下载" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下载安装包" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下载更新" })).toBeNull();
  });

  it("force gate still shows download progress in dialog", () => {
    useUpdatesStore.setState({
      status: {
        phase: "downloading",
        version: "0.7.0",
        percent: 42,
        bytesPerSecond: 524_288,
        transferred: 83_886_080,
        total: 198_180_864,
        autoInstallCapable: true,
      },
      dialogOpen: true,
      outdatedMinVersion: "0.6.5",
    });
    render(<UpdateAvailableDialog />);
    expect(
      screen.getByText(/下载进度 42% · 80 MB \/ 189 MB · 512 KB\/s/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "下载中…" })).toBeTruthy();
  });

  it("force downloaded auto shows 立即重启并安装 and calls installNow", () => {
    const installNow = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({
      installNow,
      status: {
        phase: "downloaded",
        version: "0.7.0",
        installMode: "auto",
        autoInstallCapable: true,
      },
      dialogOpen: true,
      outdatedMinVersion: "0.6.5",
    });
    render(<UpdateAvailableDialog />);
    expect(screen.getByText(/重启应用将自动安装/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "立即重启并安装" }));
    expect(installNow).toHaveBeenCalled();
  });

  it("force downloaded manual shows 打开安装包 and calls install", () => {
    const install = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({
      install,
      status: {
        phase: "downloaded",
        version: "0.7.0",
        installMode: "manual",
        autoInstallCapable: false,
      },
      dialogOpen: true,
      outdatedMinVersion: "0.6.5",
    });
    render(<UpdateAvailableDialog />);
    expect(screen.getByText(/安装包已保存到本机「下载」文件夹/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开安装包" }));
    expect(install).toHaveBeenCalled();
  });

  it("force installing shows installing copy and disabled button", () => {
    useUpdatesStore.setState({
      status: {
        phase: "installing",
        version: "0.7.0",
        autoInstallCapable: true,
      },
      dialogOpen: true,
      outdatedMinVersion: "0.6.5",
    });
    render(<UpdateAvailableDialog />);
    expect(screen.getByText("正在安装更新 0.7.0")).toBeTruthy();
    expect(screen.getByRole("button", { name: "正在安装…" })).toBeTruthy();
  });

  it("force error at install stage offers 重试安装 for auto platforms", () => {
    const installNow = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({
      installNow,
      status: {
        phase: "error",
        message: "自动安装未启动",
        stage: "install",
        retryable: true,
        autoInstallCapable: true,
      },
      dialogOpen: true,
      outdatedMinVersion: "0.6.5",
    });
    render(<UpdateAvailableDialog />);
    fireEvent.click(screen.getByRole("button", { name: "重试安装" }));
    expect(installNow).toHaveBeenCalled();
  });

  it("hides on web clients", () => {
    hasAutoUpdaterMock.mockReturnValue(false);
    const { container } = render(<UpdateAvailableDialog />);
    expect(container.firstChild).toBeNull();
  });

  it("hides skip / later under force-update hard gate", () => {
    useUpdatesStore.setState({ outdatedMinVersion: "0.6.5" });
    render(<UpdateAvailableDialog />);
    expect(screen.getByRole("button", { name: "下载更新" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "稍后提醒" })).toBeNull();
    expect(screen.queryByRole("button", { name: "跳过此版本" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
  });
});
