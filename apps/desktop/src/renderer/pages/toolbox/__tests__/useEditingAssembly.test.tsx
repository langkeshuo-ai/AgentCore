import { useComposerProfileDraftStore } from "@/lib/composerModelProfile";
import { queryClient } from "@/lib/queryClient";
import { notifyError } from "@/lib/toast";
import { useEditingAssembly } from "@/pages/toolbox/useEditingAssembly";
// @vitest-environment jsdom
import { api } from "@/services/api";
import {
  getLastUsedAssemblyId,
  setLastUsedAssemblyId,
} from "@/services/models";
import { useConversationStore } from "@/stores/conversation";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  api: { get: vi.fn(), put: vi.fn() },
}));
vi.mock("@/services/offlineCache", () => ({ cacheShellMeta: vi.fn() }));
vi.mock("@/lib/toast", () => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
}));

const profiles = ["A", "B"].map((id) => ({
  id,
  name: id,
  kind: "user",
  is_default: id === "B",
  main: null,
  worker: null,
  enabled_mcp_server_ids: [],
}));

function Probe() {
  const editing = useEditingAssembly();
  return (
    <>
      <output aria-label="editing identity">
        {editing.loading ? "loading" : (editing.profile?.id ?? "unbound")}
      </output>
      <output aria-label="editing conversation">
        {editing.conversation?.id ?? "none"}
      </output>
      <button type="button" onClick={() => void editing.select("B")}>
        Select B
      </button>
    </>
  );
}

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  setLastUsedAssemblyId("A");
  useComposerProfileDraftStore.getState().setAssemblyId("A");
  vi.mocked(notifyError).mockClear();
  useConversationStore.setState({ currentConversationId: null });
  vi.mocked(api.get).mockReset();
  vi.mocked(api.put).mockReset();
  vi.mocked(api.get).mockImplementation(async (url) => {
    if (url === "/v1/users/me/assemblies")
      return { data: profiles, default_assembly_id: "B" };
    if (url === "/v1/conversations/grouped")
      return { folders: [], ungrouped: [] };
    throw new Error(`Unexpected GET ${url}`);
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("toolbox editing identity", () => {
  it("does not remember a selection when the default write fails", async () => {
    vi.mocked(api.put).mockRejectedValueOnce(new Error("default denied"));
    render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );
    await screen.findByText("B");
    fireEvent.click(screen.getByRole("button", { name: "Select B" }));
    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    expect(useComposerProfileDraftStore.getState().assemblyId).toBe("A");
    expect(getLastUsedAssemblyId()).toBe("A");
  });
  it.each([
    { assemblyId: null, expected: "unbound" },
    { assemblyId: "deleted", expected: "unbound" },
    { assemblyId: "A", expected: "A" },
  ])(
    "uses the pinned record without guessing for pin $assemblyId",
    async ({ assemblyId, expected }) => {
      useConversationStore.setState({ currentConversationId: "c1" });
      vi.mocked(api.get).mockImplementation(async (url) => {
        if (url === "/v1/users/me/assemblies")
          return { data: profiles, default_assembly_id: "B" };
        if (url === "/v1/conversations/grouped")
          return {
            folders: [],
            ungrouped: [
              { id: "c1", title: "Synthetic", assembly_id: assemblyId },
            ],
          };
        throw new Error(`Unexpected GET ${url}`);
      });
      render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      );
      await waitFor(() => {
        expect(
          screen.getByRole("status", { name: "editing conversation" })
            .textContent,
        ).toBe("c1");
        expect(
          screen.getByRole("status", { name: "editing identity" }).textContent,
        ).toBe(expected);
      });
    },
  );
  it("shows the account default, not a different local last-used assembly", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "editing identity" }).textContent,
      ).toBe("B"),
    );
  });
});
