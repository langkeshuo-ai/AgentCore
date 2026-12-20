// @vitest-environment jsdom
/**
 * 私有本地设置导航：账户(GitHub/用量)、模型(模型/服务商)、偏好(通用/快捷键/关于)。
 */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MorePage } from "../MorePage";

function renderNav() {
  return render(
    <MemoryRouter initialEntries={["/more/general"]}>
      <MorePage />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MorePage 导航分组", () => {
  it("hides upstream commercial and ineffective entries in local builds", () => {
    vi.stubGlobal("__LOCAL_RUNTIME__", true);
    renderNav();
    expect(screen.queryByRole("link", { name: "订阅" })).toBeNull();
    expect(screen.queryByRole("link", { name: "消息隐私" })).toBeNull();
    expect(screen.queryByRole("link", { name: "联网搜索" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Git 凭据" })).toBeNull();
    expect(screen.getByRole("link", { name: "GitHub" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "服务商" })).toBeTruthy();
  });
  it("groups wide settings under three headings and leaves 能力 to the toolbox", () => {
    const { container } = renderNav();
    const groups = Array.from(container.querySelectorAll("nav h2")).map(
      (h) => h.textContent,
    );
    expect(groups).toEqual(["账户", "模型", "偏好"]);
    expect(container.querySelectorAll("nav a")).toHaveLength(7);
    expect(screen.queryByRole("link", { name: "能力" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "模型" }).getAttribute("href"),
    ).toBe("/more/models");
    expect(
      screen.getByRole("link", { name: "服务商" }).getAttribute("href"),
    ).toBe("/more/providers");
    expect(screen.queryByRole("link", { name: "联网搜索" })).toBeNull();
  });

  it("groups GitHub/用量, 模型/服务商, and 通用/快捷键/关于 compactly", () => {
    const { container } = renderNav();
    const counts = Array.from(
      container.querySelectorAll("nav > div > div"),
    ).map((group) => group.querySelectorAll("a").length);
    expect(counts).toEqual([2, 2, 3]);
  });

  it("points valid private surfaces at their existing routes", () => {
    renderNav();
    expect(
      screen.getByRole("link", { name: "GitHub" }).getAttribute("href"),
    ).toBe("/more/account");
    expect(
      screen.getByRole("link", { name: "用量" }).getAttribute("href"),
    ).toBe("/more/usage");
    expect(
      screen.getByRole("link", { name: "通用" }).getAttribute("href"),
    ).toBe("/more/general");
    expect(
      screen.getByRole("link", { name: "快捷键" }).getAttribute("href"),
    ).toBe("/more/shortcuts");
    expect(
      screen.getByRole("link", { name: "关于" }).getAttribute("href"),
    ).toBe("/more/about");
    expect(screen.queryByRole("link", { name: "赞助" })).toBeNull();
    expect(screen.queryByRole("link", { name: "外观" })).toBeNull();
    expect(screen.queryByRole("link", { name: "反馈" })).toBeNull();
  });
});
