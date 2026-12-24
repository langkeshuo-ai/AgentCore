// @vitest-environment jsdom
/**
 * Tests for 设置·通用 — 标题内胶囊分类、紧凑选项卡、默认权限/能力、引导发送、通知、开发者模式。
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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
import { notifyError } from "@/lib/toast";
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
  window.__NATIVE__ = undefined;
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
    sidebarFloatEnabled: true,
    promptEnhanceEnabled: true,
    promptEnhanceRules: "",
    promptEnhanceReferenceContext: false,
    messageStreamOptimization: true,
  });
});

afterEach(() => {
  cleanup();
  window.__NATIVE__ = undefined;
  vi.mocked(useNarrowLayout).mockReturnValue(false);
  vi.clearAllMocks();
});

async function renderSettings() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <GeneralSettings />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "通用" });
  return { ...view, client };
}

function openTab(name: string): void {
  fireEvent.click(screen.getByRole("tab", { name }));
}

function choiceTab(picker: string, name: string): HTMLElement {
  return within(screen.getByRole("tablist", { name: picker })).getByRole(
    "tab",
    { name },
  );
}

describe("GeneralSettings · 胶囊切换", () => {
  it("defaults to 通用 and switches between the four tabs", async () => {
    await renderSettings();
    expect(
      screen.getByRole("tab", { name: "通用" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("tab", { name: "外观" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "发送" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "增强" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "字号" })).toBeNull();
    const categories = screen.getByRole("tablist", { name: "设置分类" });
    expect(categories.closest("header")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "浅色" })).toBeNull();

    openTab("外观");
    expect(choiceTab("主题", "浅色")).toBeTruthy();
    expect(choiceTab("字号", "默认")).toBeTruthy();
    expect(screen.getByRole("button", { name: "放大界面" })).toBeTruthy();

    openTab("发送");
    expect(screen.getByRole("tab", { name: "Enter 发送" })).toBeTruthy();

    openTab("增强");
    expect(screen.getByLabelText("提示词增强通用规则")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "消息流优化" })).toBeTruthy();
  });
});

describe("GeneralSettings · 增强设置", () => {
  it("persists prompt enhancement rules and stream optimization switches", async () => {
    await renderSettings();
    openTab("增强");

    fireEvent.change(screen.getByLabelText("提示词增强通用规则"), {
      target: { value: "始终用中文" },
    });
    expect(useUIStore.getState().promptEnhanceRules).toBe("始终用中文");

    fireEvent.click(screen.getByRole("switch", { name: "启用提示词增强" }));
    expect(useUIStore.getState().promptEnhanceEnabled).toBe(false);

    fireEvent.click(screen.getByRole("switch", { name: "参考之前的对话" }));
    expect(useUIStore.getState().promptEnhanceReferenceContext).toBe(true);

    fireEvent.click(screen.getByRole("switch", { name: "消息流优化" }));
    expect(useUIStore.getState().messageStreamOptimization).toBe(false);
  });
});

describe("GeneralSettings · 新会话默认能力", () => {
  it("does not render a duplicate mode preset that overwrites both defaults", async () => {
    await renderSettings();
    expect(screen.queryByRole("tablist", { name: "模式" })).toBeNull();
    expect(
      screen.getByRole("tablist", { name: "新会话默认权限" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("tablist", { name: "新会话默认能力" }),
    ).toBeTruthy();
  });

  it("sits opposite its label and changes only the default capability", async () => {
    await renderSettings();
    expect(
      choiceTab("新会话默认能力", "标准").getAttribute("aria-selected"),
    ).toBe("true");
    const label = screen.getByText("能力", { selector: "span" });
    expect(
      label
        .closest("[data-setting-choice]")
        ?.contains(screen.getByRole("tablist", { name: "新会话默认能力" })),
    ).toBe(true);
    fireEvent.click(choiceTab("新会话默认能力", "极简"));
    await waitFor(() => {
      expect(rememberAssemblySelection).toHaveBeenCalledWith("sys-chat");
    });
    expect(rememberBoundarySelection).not.toHaveBeenCalled();
    expect(useComposerProfileDraftStore.getState().assemblyId).toBe("sys-chat");
  });

  it("shows the real default profile even when it is not an official recipe", async () => {
    vi.mocked(useLlmModelProfiles).mockReturnValue({
      data: {
        ...profiles,
        data: [
          ...profiles.data,
          {
            ...profiles.data[0],
            id: "user-mix",
            name: "我的组合",
            kind: "user",
            recipe: null,
            is_default: false,
          },
        ],
        default_assembly_id: "user-mix",
      },
    } as unknown as ReturnType<typeof useLlmModelProfiles>);
    await renderSettings();
    expect(
      choiceTab("新会话默认能力", "我的组合").getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(choiceTab("新会话默认能力", "标准"));
    await waitFor(() => {
      expect(rememberAssemblySelection).toHaveBeenCalledWith("sys-standard");
    });
  });

  it("only offers capabilities that actually exist", async () => {
    vi.mocked(useLlmModelProfiles).mockReturnValue({
      data: { ...profiles, data: profiles.data.slice(0, 2) },
    } as unknown as ReturnType<typeof useLlmModelProfiles>);
    await renderSettings();
    const picker = screen.getByRole("tablist", { name: "新会话默认能力" });
    expect(within(picker).getAllByRole("tab")).toHaveLength(2);
    expect(within(picker).queryByRole("tab", { name: "极简" })).toBeNull();
    expect(rememberAssemblySelection).not.toHaveBeenCalled();
    expect(rememberBoundarySelection).not.toHaveBeenCalled();
    expect(
      choiceTab("新会话默认能力", "标准").getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("keeps the active capability when its write fails", async () => {
    vi.mocked(rememberAssemblySelection).mockRejectedValueOnce(
      new Error("network down"),
    );
    await renderSettings();
    fireEvent.click(choiceTab("新会话默认能力", "完整"));
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        expect.any(Error),
        "切换能力失败",
      );
    });
    expect(rememberBoundarySelection).not.toHaveBeenCalled();
    expect(useComposerProfileDraftStore.getState().assemblyId).toBeNull();
    expect(
      choiceTab("新会话默认能力", "标准").getAttribute("aria-selected"),
    ).toBe("true");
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

describe("GeneralSettings · 引导发送", () => {
  it("uses the capsule switch in the send tab and writes the store", async () => {
    await renderSettings();
    openTab("发送");
    expect(
      screen
        .getByRole("tab", { name: "引导发送" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "排队发送" }));
    expect(useUIStore.getState().interjectEnabled).toBe(false);
  });
});

describe("GeneralSettings · 侧栏浮窗", () => {
  it("allows floating by default and persists turning it off", async () => {
    await renderSettings();
    const toggle = screen.getByRole("switch", { name: "侧栏标签弹为浮窗" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(useUIStore.getState().sidebarFloatEnabled).toBe(false);
  });
});

describe("GeneralSettings · 主题", () => {
  it("uses compact capsules everywhere and icon-only theme tabs with names", async () => {
    await renderSettings();
    for (const name of ["设置分类", "新会话默认权限", "新会话默认能力"]) {
      const list = screen.getByRole("tablist", { name });
      expect(list.className).toContain("rounded-full");
      expect(list.className).toContain("p-0.5");
      for (const tab of within(list).getAllByRole("tab")) {
        expect(tab.className).toContain("h-7");
      }
    }
    openTab("外观");
    for (const name of ["设置分类", "主题", "字号"]) {
      expect(screen.getByRole("tablist", { name }).className).toContain(
        "rounded-full",
      );
    }
    const themeTabs = within(
      screen.getByRole("tablist", { name: "主题" }),
    ).getAllByRole("tab");
    expect(themeTabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "跟随系统",
      "浅色",
      "深色",
    ]);
    for (const tab of themeTabs) {
      expect(tab.textContent).toBe("");
      expect(tab.querySelector("svg")).toBeTruthy();
      expect(tab.className).toContain("w-7");
    }
    openTab("发送");
    expect(
      screen.getByRole("tablist", { name: "发送方式" }).className,
    ).toContain("rounded-full");
  });

  it("marks the active theme and switches on click", async () => {
    await renderSettings();
    openTab("外观");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("通用");
    expect(screen.queryByRole("heading", { name: "进阶" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "允许本机执行" })).toBeNull();

    const light = choiceTab("主题", "浅色");
    const dark = choiceTab("主题", "深色");
    expect(light.getAttribute("aria-selected")).toBe("true");
    expect(dark.getAttribute("aria-selected")).toBe("false");

    fireEvent.click(dark);
    expect(useUIStore.getState().theme).toBe("dark");
  });

  it("tells the 跟随系统 row what it currently resolves to", async () => {
    useUIStore.setState({ theme: "system" });
    await renderSettings();
    openTab("外观");
    expect(choiceTab("主题", "跟随系统").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText(/跟随系统 · 当前为/)).toBeTruthy();
  });
});

describe("GeneralSettings · 字号", () => {
  it("lives inside 外观 with 默认 selected and writes the store on click", async () => {
    await renderSettings();
    openTab("外观");
    const large = choiceTab("字号", "大");
    expect(choiceTab("字号", "默认").getAttribute("aria-selected")).toBe(
      "true",
    );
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
  it("keeps 通用 / 外观 / 发送 and font size, but locks theme / zoom and hides OS notify / developer mode", async () => {
    useUIStore.setState({ theme: "dark", zoom: 1.1 });
    vi.mocked(useNarrowLayout).mockReturnValue(true);
    await renderSettings();
    expect(screen.getByRole("tab", { name: "通用" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "发送" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "外观" })).toBeTruthy();
    openTab("发送");
    expect(screen.getByRole("tablist", { name: "引导发送" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "联网搜索" })).toBeNull();
    openTab("外观");
    const notice = screen.getByRole("note");
    expect(notice.textContent).toContain("固定使用浅色界面与 100% 缩放");
    expect(notice.textContent).toContain("字号仍可调整");
    expect(notice.textContent).toContain(
      "已保存的主题与缩放会在宽屏桌面端恢复",
    );
    expect(screen.queryByRole("tablist", { name: "主题" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "浅色" })).toBeNull();
    for (const name of ["缩小界面", "放大界面", "恢复默认缩放"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByText("110%")).toBeNull();
    expect(useUIStore.getState()).toMatchObject({ theme: "dark", zoom: 1.1 });
    fireEvent.click(choiceTab("字号", "大"));
    expect(useUIStore.getState().fontSize).toBe("lg");
    expect(useUIStore.getState()).toMatchObject({ theme: "dark", zoom: 1.1 });
    expect(screen.queryByRole("switch", { name: "系统通知" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "开发者模式" })).toBeNull();
  });

  it("locks theme and zoom in native runtime even when the viewport is wide", async () => {
    window.__NATIVE__ = true;
    useUIStore.setState({ theme: "dark", zoom: 1.1 });
    await renderSettings();
    openTab("外观");
    expect(screen.getByRole("note").textContent).toContain(
      "窄屏或移动端固定使用浅色界面与 100% 缩放",
    );
    expect(screen.queryByRole("tablist", { name: "主题" })).toBeNull();
    for (const name of ["缩小界面", "放大界面", "恢复默认缩放"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByText("110%")).toBeNull();
    expect(useUIStore.getState()).toMatchObject({ theme: "dark", zoom: 1.1 });
    fireEvent.click(choiceTab("字号", "大"));
    expect(useUIStore.getState()).toMatchObject({
      theme: "dark",
      zoom: 1.1,
      fontSize: "lg",
    });
  });

  it("restores the saved theme and zoom controls when a narrow window becomes wide", async () => {
    useUIStore.setState({ theme: "dark", zoom: 1.1 });
    vi.mocked(useNarrowLayout).mockReturnValue(true);
    const { rerender, client } = await renderSettings();
    openTab("外观");
    expect(screen.getByRole("note")).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "主题" })).toBeNull();
    expect(screen.queryByRole("button", { name: "恢复默认缩放" })).toBeNull();
    fireEvent.click(choiceTab("字号", "大"));
    expect(useUIStore.getState()).toMatchObject({
      theme: "dark",
      zoom: 1.1,
      fontSize: "lg",
    });

    vi.mocked(useNarrowLayout).mockReturnValue(false);
    rerender(
      <QueryClientProvider client={client}>
        <GeneralSettings />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("note")).toBeNull();
    expect(choiceTab("主题", "深色").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(
      screen.getByRole("button", { name: "恢复默认缩放" }).textContent,
    ).toBe("110%");
    expect(screen.getByRole("button", { name: "缩小界面" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "放大界面" })).toBeTruthy();
    expect(useUIStore.getState().fontSize).toBe("lg");

    fireEvent.click(choiceTab("主题", "浅色"));
    expect(useUIStore.getState().theme).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: "恢复默认缩放" }));
    expect(useUIStore.getState()).toMatchObject({
      theme: "light",
      zoom: 1,
      fontSize: "lg",
    });
    expect(
      screen.getByRole("button", { name: "恢复默认缩放" }).textContent,
    ).toBe("100%");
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
