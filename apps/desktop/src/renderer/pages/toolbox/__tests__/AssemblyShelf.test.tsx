// @vitest-environment jsdom
/**
 * 装配页不放页内搜索。内置技能只在「交代」一处控制；本机只读技能默认折叠。
 */

import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const editing = vi.hoisted(() => ({
  profile: { id: "synthetic", kind: "user" } as {
    id: string;
    kind: string;
  } | null,
}));
vi.mock("@/pages/toolbox/useEditingAssembly", () => ({
  useEditingAssembly: () => ({
    profile: editing.profile,
    conversationId: null,
    conversation: undefined,
    pending: false,
  }),
}));

vi.mock("@/pages/toolbox/AssemblyOverview", () => ({
  AssemblyOverview: ({
    renderNames,
  }: {
    renderNames?: (names: ReactNode, actions?: ReactNode) => ReactNode;
  }) => {
    const names = <div data-testid="assembly-overview" />;
    const actions = <button type="button">新建一份</button>;
    return renderNames ? renderNames(names, actions) : names;
  },
}));

vi.mock("@/components/tools/EnvelopeSwitchList", () => ({
  EnvelopeSwitchList: () => <div data-testid="envelopes" />,
}));

vi.mock("@/pages/toolbox/mcp/McpPage", () => ({
  McpRoute: () => null,
}));

vi.mock("@/components/tools/ToolSwitchList", () => ({
  ToolSwitchList: ({ heading }: { heading?: string }) =>
    heading ? <h2>{heading}</h2> : null,
}));

vi.mock("@/pages/toolbox/GuidelinesPage", () => ({
  GuidelinesPage: () => <div data-testid="prompts-body" />,
}));

vi.mock("@/pages/toolbox/LocalSkillsSection", () => ({
  LocalSkillsSection: ({ defaultOpen }: { defaultOpen?: boolean }) => (
    <div data-testid="local-skills" data-open={String(defaultOpen)} />
  ),
}));

import { AssemblyShelfPage } from "@/pages/toolbox/AssemblyShelf";

afterEach(() => {
  cleanup();
  editing.profile = { id: "synthetic", kind: "user" };
});

describe("AssemblyShelf", () => {
  it("withholds editors until an editing assembly is resolved", () => {
    editing.profile = null;
    render(
      <MemoryRouter>
        <AssemblyShelfPage />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("heading", { name: "工具" })).toBeNull();
    expect(screen.queryByTestId("envelopes")).toBeNull();
    expect(screen.queryByTestId("skill-config")).toBeNull();
    expect(screen.queryByTestId("prompts-body")).toBeNull();
    expect(screen.getByText("请先选择能力方案，再编辑内容。")).toBeTruthy();
  });
  it("没有页内搜索，工具、信封和交代都在", () => {
    render(
      <MemoryRouter>
        <AssemblyShelfPage />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("textbox", { name: "搜提示词、工具" }),
    ).toBeNull();
    expect(screen.queryByRole("textbox", { name: "搜提示词" })).toBeNull();
    expect(screen.getByRole("heading", { name: "工具" })).toBeTruthy();
    expect(screen.getByTestId("envelopes")).toBeTruthy();
    expect(screen.queryByTestId("skill-config")).toBeNull();
    expect(screen.getByTestId("local-skills")).toBeTruthy();
    expect(screen.getByTestId("local-skills").getAttribute("data-open")).toBe(
      "false",
    );
    expect(screen.getByTestId("prompts-body")).toBeTruthy();
    const create = screen.getByRole("button", { name: "新建一份" });
    expect(screen.queryByRole("link", { name: "市场" })).toBeNull();
    expect(
      create.compareDocumentPosition(screen.getByTestId("local-skills")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
