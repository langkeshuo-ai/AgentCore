// @vitest-environment jsdom
import { __resetCapabilitiesCacheForTests } from "@/components/tools/useCapabilities";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const editing = vi.hoisted(() => ({
  profile: {
    id: "asm-1",
    kind: "user",
    omitted_factory_skills: [] as string[],
  } as {
    id: string;
    kind: string;
    omitted_factory_skills?: string[];
  } | null,
  conversationId: null as string | null,
  pending: false,
}));

vi.mock("@/pages/toolbox/useEditingAssembly", () => ({
  useEditingAssembly: () => editing,
}));

vi.mock("@/services/capabilities", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/capabilities")>();
  return {
    ...actual,
    getCapabilities: vi.fn(async () => ({
      guidelines: {
        shared_base: "",
        worker_leaf: "",
        worker_captain: "",
        ceo_addon: "",
        ceo: "",
      },
      skills: [
        {
          name: "thin_skill",
          summary: "薄技能",
          body: "body",
          group: "编排",
          blurb: "写一条按需薄技能",
        },
      ],
      tools: [],
    })),
  };
});

vi.mock("@/services/llmModelProfiles", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/llmModelProfiles")>();
  return {
    ...actual,
    updateLlmModelProfile: vi.fn(async (id: string, input: unknown) => ({
      ...editing.profile,
      id,
      ...(input as object),
    })),
    rememberAssemblySelection: vi.fn(async () => ({})),
  };
});

import { updateLlmModelProfile } from "@/services/llmModelProfiles";
import { SkillConfigSection } from "../SkillConfigSection";

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SkillConfigSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  __resetCapabilitiesCacheForTests();
  editing.profile = {
    id: "asm-1",
    kind: "user",
    omitted_factory_skills: [],
  };
  editing.conversationId = null;
  vi.mocked(updateLlmModelProfile).mockClear();
});

afterEach(() => {
  cleanup();
});

describe("SkillConfigSection", () => {
  it("lists official skills and saves the toggle to the assembly", async () => {
    renderSection();
    expect(screen.getByRole("heading", { name: "内置技能" })).toBeTruthy();
    const toggle = await screen.findByRole("switch", { name: "薄技能" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(updateLlmModelProfile).toHaveBeenCalledWith("asm-1", {
        omitted_factory_skills: ["thin_skill"],
      });
    });
  });

  it("disables switches on an official recipe", async () => {
    editing.profile = {
      id: "sys",
      kind: "system",
      omitted_factory_skills: [],
    };
    renderSection();
    const toggle = await screen.findByRole("switch", { name: "薄技能" });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not link out to the dormant market or the account prompt library", async () => {
    renderSection();
    await screen.findByRole("switch", { name: "薄技能" });
    expect(screen.queryByRole("link", { name: "管理我的技能" })).toBeNull();
    expect(screen.queryByRole("link", { name: "市场" })).toBeNull();
  });
});
