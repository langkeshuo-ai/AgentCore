import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ macCapable: true, macCalls: 0 }));

vi.mock("../mac-auto-update-capable", () => ({
  isMacAutoUpdateInstallCapable: async () => {
    h.macCalls += 1;
    return h.macCapable;
  },
}));

import {
  autoInstallCapableForPlatform,
  detectAutoInstallCapability,
} from "../auto-install-capability";

describe("auto-install-capability", () => {
  it("windows always supports auto install", () => {
    expect(autoInstallCapableForPlatform("win32", {})).toBe(true);
  });

  it("linux only supports AppImage", () => {
    expect(autoInstallCapableForPlatform("linux", {})).toBe(false);
    expect(
      autoInstallCapableForPlatform("linux", {
        APPIMAGE: "/home/u/AgentCore.AppImage",
      }),
    ).toBe(true);
  });

  it("darwin defers to the codesign probe", () => {
    expect(autoInstallCapableForPlatform("darwin", {})).toBeNull();
  });

  it("other platforms are unsupported", () => {
    expect(autoInstallCapableForPlatform("freebsd", {})).toBe(false);
  });

  it("detect uses platform rules and the mac probe", async () => {
    const originalPlatform = process.platform;
    const originalAppImage = process.env.APPIMAGE;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      await expect(detectAutoInstallCapability()).resolves.toBe(true);

      Object.defineProperty(process, "platform", { value: "linux" });
      process.env.APPIMAGE = "";
      await expect(detectAutoInstallCapability()).resolves.toBe(false);
      process.env.APPIMAGE = "/opt/AgentCore.AppImage";
      await expect(detectAutoInstallCapability()).resolves.toBe(true);

      Object.defineProperty(process, "platform", { value: "darwin" });
      h.macCapable = false;
      await expect(detectAutoInstallCapability()).resolves.toBe(false);
      expect(h.macCalls).toBe(1);
      h.macCapable = true;
      await expect(detectAutoInstallCapability()).resolves.toBe(true);
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
      if (originalAppImage === undefined) process.env.APPIMAGE = "";
      else process.env.APPIMAGE = originalAppImage;
    }
  });
});
