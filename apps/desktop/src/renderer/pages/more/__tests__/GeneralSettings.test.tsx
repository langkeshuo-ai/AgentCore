// @vitest-environment jsdom
/**
 * Tests for 设置·通用 — 胶囊切换（通用设置 / 外观 / 发送 / 字号）、模式、默认权限、插话、通知、开发者模式。
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/useNarrowLayout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/useNarrowLayout")>();
  return {
    ...actual,
    useNarrowLayout: vi.fn(() => false),
  };
});

vi.mock("@/lib/capabilities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/capabilities")>();
  return {
    ...actual,
    hasLocalEngine: vi.fn(() => true),
  };
});

vi.mock("@/hooks/useLlmModelProfiles", () => ({
  useLlmModelProfiles: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  notifyError: vi.fn(),
}));

vi.mock("@/services/permissionAxes", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/permissionAxes")>();
  return {
    ...actual,
    resolveDefaultPermissionAxes: vi.fn(async () => ({
      boundary: "computer" as const,
    })),
    rememberBoundarySelection: vi.fn(),
    confirmComputerIfNeeded: vi.fn(() => true),
  };
});

vi.mock("@/services/llmModelProfiles", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/llmModelProfiles")>();
  return {
    ...actual,
    rememberAssemblySelection: vi.fn(async () => ({})),
  };
});

import { useLlmModelProfiles } from "@/hooks/useLlmModelProfiles";
import { useComposerProfileDraftStore } from "@/lib/composerModelProfile";
import { useNarrowLayout } from "@/lib/useNarrowLayout";
import { rememberAssemblySelection } from "@/services/llmModelProfiles";
import {
  rememberBoundarySelection,
  resolveDefaultPermissionAxes,
} from "@/services/permissionAxes";
import { useUIStore } from "@/stores/ui";
import { GeneralSettings } from "../GeneralSettings";

const profiles = {
  data: [
    {
      id: "sys-standard",
      name: "标准",
      kind: "system",
      recipe: "standard",
      is_default: true,
      main: { origin: "platform", provider_id: null, model: "glm-5.2" },
      enabled_mcp_server_ids: [],
    },
    {
      id: "sys-full",
      name: "完整",
      kind: "system",
      recipe: "full",
      is_default: false,
      main: { origin: "platform", provider_id: null, model: "glm-5.2" },
      enabled_mcp_server_ids: [],
    },
    {
      id: "sys-chat",
      name: "极简",
      kind: "system",
      recipe: "chat",
      is_default: false,
      main: { origin: "platform", provider_id: null, model: "glm-5.2" },
      enabled_mcp_server_ids: [],
    },
  ],
  default_assembly_id: "sys-standard",
};

beforeEach(() => {
  vi.mocked(useNarrowLayout).mockReturnValue(false);
  vi.mocked(useLlmModelProfiles).mockReturnValue({
    data: profiles,
  } as unknown as ReturnType<typeof useLlmModelProfiles>);
  vi.mocked(resolveDefaultPermissionAxes).mockResolvedValue({
    boundary: "computer",
  });
  vi.mocked(rememberBoundarySelection).mockClear();
  vi.mocked(rememberAssemblySelection).mockClear();
  useComposerProfileDraftStore.getState().setAssemblyId(null);
  useUIStore.setState({
    theme: "light",
    developerMode: false,
    fontSize: "md",
    zoom: 1,
    sendOnEnter: true,
    osNotifications: true,
    interjectEnabled: true,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function renderSettings(): Promise<void> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <GeneralSettings />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "通用" });
}

function openTab(name: string): void {
  fireEvent.click(screen.getByRole("tab", { name }));
}

describe("GeneralSettings · 胶囊切换", () => {
  it("defaults to 通用设置 and switches between the four tabs", async () => {
    await renderSettings();
    expect(
      screen
        .getByRole("tab", { name: "通用设置" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("tab", { name: "外观" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "发送" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "字号" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^浅色/ })).toBeNull();

    openTab("外观");
    expect(screen.getByRole("button", { name: /^浅色/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "放大界面" })).toBeTruthy();

    openTab("发送");
    expect(screen.getByRole("tab", { name: "Enter 发送" })).toBeTruthy();

    openTab("字号");
    expect(screen.getByRole("tab", { name: "默认" })).toBeTruthy();
  });
});

describe("GeneralSettings · 模式", () => {
  it("shows the active mode and applies both boundary and capability", async () => {
    await renderSettings();
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "标准" }).getAttribute("aria-selected"),
      ).toBe("true");
    });
    fireEvent.click(screen.getByRole("tab", { name: "极简" }));
    await waitFor(() => {
      expect(rememberBoundarySelection).toHaveBeenCalledWith("read");
      expect(rememberAssemblySelection).toHaveBeenCalledWith("sys-chat");
    });
    expect(useComposerProfileDraftStore.getState().assemblyId).toBe("sys-chat");
  });
});

describe("GeneralSettings · 新会话默认权限", () => {
  it("marks the current boundary and remembers the picked one", async () => {
    await renderSettings();
    await waitFor(() => {
      expect(
        screen
          .getByRole("tab", { name: "这台电脑" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    fireEvent.click(screen.getByRole("tab", { name: "只看" }));
    expect(rememberBoundarySelection).toHaveBeenCalledWith("read");
  });
});

describe("GeneralSettings · 插话", () => {
  it("starts on and writes the switch", async () => {
    await renderSettings();
    const toggle = screen.getByRole("switch", { name: "插话" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(useUIStore.getState().interjectEnabled).toBe(false);
  });
});

describe("GeneralSettings · 主题", () => {
  it("marks the active theme and switches on click", async () => {
    await renderSettings();
    openTab("外观");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("通用");
    expect(screen.queryByRole("heading", { name: "进阶" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "允许本机执行" })).toBeNull();

    const light = screen.getByRole("button", { name: /^浅色/ });
    const dark = screen.getByRole("button", { name: /^深色/ });
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(dark.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(dark);
    expect(useUIStore.getState().theme).toBe("dark");
  });

  it("tells the 跟随系统 row what it currently resolves to", async () => {
    await renderSettings();
    openTab("外观");
    const system = screen.getByRole("button", { name: /^跟随系统/ });
    expect(system.textContent).toContain("当前解析为");
  });
});

describe("GeneralSettings · 字号", () => {
  it("marks 默认 and writes the store on click", async () => {
    await renderSettings();
    openTab("字号");
    const large = screen.getByRole("tab", { name: "大" });
    expect(
      screen.getByRole("tab", { name: "默认" }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(large);
    expect(useUIStore.getState().fontSize).toBe("lg");
  });
});

describe("GeneralSettings · 界面缩放", () => {
  it("steps up and resets from the percent control", async () => {
    await renderSettings();
    openTab("外观");
    fireEvent.click(screen.getByRole("button", { name: "放大界面" }));
    expect(useUIStore.getState().zoom).toBe(1.1);
    expect(
      screen.getByRole("button", { name: "恢复默认缩放" }).textContent,
    ).toBe("110%");
    fireEvent.click(screen.getByRole("button", { name: "恢复默认缩放" }));
    expect(useUIStore.getState().zoom).toBe(1);
  });
});

describe("GeneralSettings · 发送", () => {
  it("marks Enter 发送 and writes the store on click", async () => {
    await renderSettings();
    openTab("发送");
    expect(
      screen
        .getByRole("tab", { name: "Enter 发送" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Enter 换行" }));
    expect(useUIStore.getState().sendOnEnter).toBe(false);
  });
});

describe("GeneralSettings · 系统通知", () => {
  it("starts on and writes the switch", async () => {
    await renderSettings();
    const toggle = screen.getByRole("switch", { name: "系统通知" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(useUIStore.getState().osNotifications).toBe(false);
  });
});

describe("GeneralSettings · 窄屏", () => {
  it("keeps 通用设置 / 发送 / 字号, hides 外观, theme / zoom / OS notify / developer mode", async () => {
    vi.mocked(useNarrowLayout).mockReturnValue(true);
    await renderSettings();
    expect(screen.getByRole("tab", { name: "通用设置" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "发送" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "字号" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "外观" })).toBeNull();
    expect(screen.getByRole("switch", { name: "插话" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "联网搜索" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^浅色/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "放大界面" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "系统通知" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "开发者模式" })).toBeNull();
  });
});

describe("GeneralSettings · 开发者模式", () => {
  it("starts off and writes the switch", async () => {
    await renderSettings();
    const toggle = screen.getByRole("switch", { name: "开发者模式" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(useUIStore.getState().developerMode).toBe(true);
  });
});
