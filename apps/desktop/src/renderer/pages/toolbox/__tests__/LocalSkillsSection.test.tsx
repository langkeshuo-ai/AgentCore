// @vitest-environment jsdom
import type { LocalSkillsApi } from "@shared/local-skills-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSkillsSection } from "../LocalSkillsSection";

const api: LocalSkillsApi = { list: vi.fn() };
function renderSection({ defaultOpen = true }: { defaultOpen?: boolean } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <LocalSkillsSection defaultOpen={defaultOpen} />
    </QueryClientProvider>,
  );
}

describe("LocalSkillsSection", () => {
  beforeEach(() => {
    vi.mocked(api.list).mockReset();
    window.localSkillsApi = api;
  });
  afterEach(() => {
    cleanup();
    window.localSkillsApi = undefined;
  });

  it("shows local skill metadata and merged sources without any enable switch", async () => {
    vi.mocked(api.list).mockResolvedValue({
      ok: true,
      data: {
        scannedRoots: 3,
        skipped: 1,
        skills: [
          {
            id: "claude:demo",
            name: "demo",
            description: "Reads local folders",
            sources: ["claude", "agents"],
          },
        ],
      },
    });
    renderSection();
    expect(await screen.findByText("demo")).toBeTruthy();
    expect(screen.getByText("Reads local folders")).toBeTruthy();
    expect(screen.getByText("Claude · Agents")).toBeTruthy();
    expect(screen.getByText("只读 · 1 项")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("refreshes by reading the bridge again", async () => {
    vi.mocked(api.list).mockResolvedValue({
      ok: true,
      data: { scannedRoots: 0, skipped: 0, skills: [] },
    });
    renderSection();
    expect(
      await screen.findByText("本机技能目录里还没有 SKILL.md。"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "刷新本机技能" }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });

  it("states that browser environments cannot scan local skills", async () => {
    window.localSkillsApi = undefined;
    renderSection();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "仅桌面客户端支持读取本机技能。",
    );
  });

  it("shows twelve skills first and expands or collapses the rest", async () => {
    const many = Array.from({ length: 15 }, (_, index) => ({
      id: `codex:skill-${index + 1}`,
      name: `skill-${String(index + 1).padStart(2, "0")}`,
      description: "Local",
      sources: ["codex" as const],
    }));
    vi.mocked(api.list).mockResolvedValue({
      ok: true,
      data: { scannedRoots: 1, skipped: 0, skills: many },
    });
    renderSection();
    expect(await screen.findByText("skill-12")).toBeTruthy();
    expect(screen.queryByText("skill-13")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "显示全部 15 项" }));
    expect(screen.getByText("skill-15")).toBeTruthy();
    const collapseButtons = screen.getAllByRole("button", { name: "收起" });
    fireEvent.click(collapseButtons[collapseButtons.length - 1]);
    expect(screen.queryByText("skill-13")).toBeNull();
  });

  it("keeps the read-only list folded on the toolbox until explicitly expanded", async () => {
    vi.mocked(api.list).mockResolvedValue({
      ok: true,
      data: {
        scannedRoots: 3,
        skipped: 0,
        skills: [
          {
            id: "claude:demo",
            name: "demo",
            description: "Reads local folders",
            sources: ["claude"],
          },
        ],
      },
    });
    renderSection({ defaultOpen: false });
    expect(await screen.findByText(/只读 · 1 项 · 不随方案开关/)).toBeTruthy();
    expect(screen.queryByText("demo")).toBeNull();
    const toggle = screen.getByRole("button", { name: "展开" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByText("demo")).toBeTruthy();
    expect(screen.getByRole("button", { name: "收起" })).toBeTruthy();
  });
});
