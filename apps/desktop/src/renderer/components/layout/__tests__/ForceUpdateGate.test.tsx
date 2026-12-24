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
import {
  clientReleaseChannel,
  desktopDownloadUrlForChannel,
} from "@/lib/releaseChannel";
import { useUpdatesStore } from "@/stores/updates";
import { ForceUpdateGate } from "../ForceUpdateGate";

const hasAutoUpdaterMock = vi.mocked(hasAutoUpdater);

const downloadPageUrl = desktopDownloadUrlForChannel(clientReleaseChannel());

beforeEach(() => {
  hasAutoUpdaterMock.mockReturnValue(true);
  useUpdatesStore.setState({
    status: { phase: "idle", autoInstallCapable: true },
    outdatedMinVersion: "0.6.5",
    dialogOpen: false,
    check: vi.fn(() => Promise.resolve()),
    download: vi.fn(() => Promise.resolve()),
    install: vi.fn(() => Promise.resolve()),
    installNow: vi.fn(() => Promise.resolve()),
    openUpdateDialog: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  useUpdatesStore.setState({
    outdatedMinVersion: null,
    status: { phase: "idle", autoInstallCapable: true },
    dialogOpen: false,
  });
});

describe("ForceUpdateGate", () => {
  it("renders hard-gate copy and min version when outdated and Electron", () => {
    render(<ForceUpdateGate />);
    expect(screen.getByText("当前版本过旧，须更新后才能继续使用")).toBeTruthy();
    expect(screen.getByText(/最低要求 0\.6\.5/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "检查更新" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
  });

  it("always exposes a secondary download-page escape hatch", () => {
    render(<ForceUpdateGate />);
    const link = screen.getByRole("link", { name: "前往下载页手动安装" });
    expect(link.getAttribute("href")).toBe(downloadPageUrl);
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("keeps escape hatch when update download fails", () => {
    useUpdatesStore.setState({
      status: {
        phase: "error",
        message: "download failed",
        autoInstallCapable: true,
      },
    });
    render(<ForceUpdateGate />);
    expect(screen.getByText("download failed")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "前往下载页手动安装" }),
    ).toBeTruthy();
  });

  it("hides on web clients", () => {
    hasAutoUpdaterMock.mockReturnValue(false);
    const { container } = render(<ForceUpdateGate />);
    expect(container.firstChild).toBeNull();
  });

  it("hides when outdatedMinVersion is null", () => {
    useUpdatesStore.setState({ outdatedMinVersion: null });
    const { container } = render(<ForceUpdateGate />);
    expect(container.firstChild).toBeNull();
  });

  it("triggers check on 检查更新", () => {
    const check = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({
      check,
      status: { phase: "idle", autoInstallCapable: true },
    });
    render(<ForceUpdateGate />);
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    expect(check).toHaveBeenCalled();
  });

  it("shows 下载更新 and downloads on auto-install platforms", () => {
    const download = vi.fn(() => Promise.resolve());
    const openUpdateDialog = vi.fn();
    useUpdatesStore.setState({
      download,
      openUpdateDialog,
      status: {
        phase: "available",
        version: "0.7.0",
        autoInstallCapable: true,
      },
    });
    render(<ForceUpdateGate />);
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    expect(openUpdateDialog).toHaveBeenCalled();
    expect(download).toHaveBeenCalled();
  });

  it("autoInstallCapable:false still downloads the installer in-app", () => {
    const download = vi.fn(() => Promise.resolve());
    const openUpdateDialog = vi.fn();
    useUpdatesStore.setState({
      download,
      openUpdateDialog,
      status: {
        phase: "available",
        version: "0.7.0",
        autoInstallCapable: false,
      },
    });
    render(<ForceUpdateGate />);
    expect(screen.queryByText(/此版本需手动下载安装/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下载安装包" }));
    expect(download).toHaveBeenCalled();
    expect(openUpdateDialog).toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "前往下载页手动安装" }),
    ).toBeTruthy();
  });

  it("shows 立即重启并安装 for auto downloaded and calls installNow", () => {
    const installNow = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({
      installNow,
      status: {
        phase: "downloaded",
        version: "0.7.0",
        installMode: "auto",
        autoInstallCapable: true,
      },
    });
    render(<ForceUpdateGate />);
    expect(screen.getByText(/重启应用将自动安装/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "立即重启并安装" }));
    expect(installNow).toHaveBeenCalled();
  });

  it("shows 打开安装包 for manual downloaded and calls install", () => {
    const install = vi.fn(() => Promise.resolve());
    useUpdatesStore.setState({
      install,
      status: {
        phase: "downloaded",
        version: "0.7.0",
        installMode: "manual",
        autoInstallCapable: false,
      },
    });
    render(<ForceUpdateGate />);
    fireEvent.click(screen.getByRole("button", { name: "打开安装包" }));
    expect(install).toHaveBeenCalled();
  });

  it("shows installing state with disabled CTA", () => {
    useUpdatesStore.setState({
      status: {
        phase: "installing",
        version: "0.7.0",
        autoInstallCapable: true,
      },
    });
    render(<ForceUpdateGate />);
    expect(screen.getByText(/应用即将重启并完成安装/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "正在安装…" })).toBeTruthy();
  });

  it("install failure offers 重试安装 on auto platforms", () => {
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
    });
    render(<ForceUpdateGate />);
    fireEvent.click(screen.getByRole("button", { name: "重试安装" }));
    expect(installNow).toHaveBeenCalled();
  });
});
