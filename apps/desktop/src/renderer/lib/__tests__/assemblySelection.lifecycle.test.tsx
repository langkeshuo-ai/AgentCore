// @vitest-environment jsdom
import { AssemblyPicker } from "@/components/chat/message-input/AssemblyPicker";
import { ComposerPlusMenu } from "@/components/chat/message-input/ComposerPlusMenu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getConversations } from "@/hooks/useConversations";
import { useComposerProfileDraftStore } from "@/lib/composerModelProfile";
import { queryClient } from "@/lib/queryClient";
import { conversationKeys, llmModelProfileKeys } from "@/lib/queryKeys";
import { useEditingAssembly } from "@/pages/toolbox/useEditingAssembly";
import {
  getLastUsedAssemblyId,
  setLastUsedAssemblyId,
} from "@/services/models";
import { type AuthUser, useAuthStore } from "@/stores/auth";
import { type Conversation, useConversationStore } from "@/stores/conversation";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/services/offlineCache", () => ({ cacheShellMeta: vi.fn() }));
const user = (id: string): AuthUser => ({
  id,
  username: id,
  displayName: id,
  email: null,
  emailVerifiedAt: null,
  role: "user",
  avatarUrl: null,
});
const profiles = ["A", "B"].map((id) => ({
  id,
  name: id,
  kind: "user",
  is_default: id === "A",
  main: null,
  worker: null,
  enabled_mcp_server_ids: [],
}));
const list = { data: profiles, default_assembly_id: "A" };
const conversation = (id: string, assemblyId = "A") =>
  ({ id, title: id, assemblyId }) as Conversation;
const requests: {
  method: string;
  path: string;
  account: string | undefined;
}[] = [];
let finish!: (response: Response) => void;
let delayed: Promise<Response>;
let delayPath: string;
let delayMethod: string;

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  vi.clearAllMocks();
  requests.length = 0;
  delayPath = "/v1/conversations/c1";
  delayMethod = "PATCH";
  delayed = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  useAuthStore.getState().setAuthenticated(user("account-A"));
  useConversationStore.setState({ currentConversationId: "c1" });
  useComposerProfileDraftStore.getState().setAssemblyId(null);
  setLastUsedAssemblyId("A");
  queryClient.setQueryData(llmModelProfileKeys.list, list);
  queryClient.setQueryData(conversationKeys.grouped, {
    folders: [],
    conversations: [conversation("c1"), conversation("c2")],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      const method = init?.method ?? "GET";
      requests.push({
        method,
        path,
        account: useAuthStore.getState().user?.id,
      });
      if (path === delayPath && method === delayMethod) return delayed;
      if (method === "GET" && path === "/v1/users/me/assemblies")
        return Response.json(list);
      if (method === "POST" && path === "/v1/users/me/assemblies")
        return Response.json({ ...profiles[1], id: "created" });
      if (method === "PATCH" && path.startsWith("/v1/conversations/"))
        return Response.json({
          id: path.split("/").at(-1),
          title: "Synthetic",
          assembly_id: "B",
        });
      if (method === "PUT") return Response.json(profiles[1]);
      throw new Error(`Unexpected HTTP ${method} ${path}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

async function settle(body: unknown, status = 200) {
  await act(async () => {
    finish(Response.json(body, { status }));
    await delayed;
  });
}
function transition(kind: string, unmount: () => void) {
  if (kind === "unmount") unmount();
  else if (kind === "conversation")
    useConversationStore.setState({ currentConversationId: "c2" });
  else {
    useAuthStore.getState().setAuthenticated(user("account-B"));
    if (kind === "A-B-A")
      useAuthStore.getState().setAuthenticated(user("account-A"));
  }
}

function Probe() {
  const editing = useEditingAssembly();
  return (
    <>
      <output aria-label="pending">{String(editing.pending)}</output>
      <button type="button" onClick={() => void editing.select("B")}>
        Select B
      </button>
      <button type="button" onClick={() => void editing.create()}>
        Create
      </button>
      <button type="button" onClick={() => void editing.rename("Renamed")}>
        Rename
      </button>
    </>
  );
}
function mount(surface: "picker" | "toolbox" | "menu") {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TooltipProvider>
          {surface === "toolbox" ? (
            <Probe />
          ) : surface === "menu" ? (
            <ComposerPlusMenu>
              <AssemblyPicker />
            </ComposerPlusMenu>
          ) : (
            <AssemblyPicker />
          )}
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function select(surface: "picker" | "toolbox") {
  if (surface === "picker") {
    fireEvent.click(screen.getByRole("button", { name: "能力：A" }));
    fireEvent.click(screen.getByRole("button", { name: "B" }));
  } else fireEvent.click(screen.getByRole("button", { name: "Select B" }));
}

it.each(["picker", "toolbox"] as const)(
  "%s stops selection after account changes during PATCH",
  async (surface) => {
    mount(surface);
    select(surface);
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(1),
    );
    act(() => {
      useAuthStore.getState().setAuthenticated(user("account-B"));
    });
    await act(async () => {
      finish(Response.json({ id: "c1", title: "c1", assembly_id: "B" }));
      await delayed;
    });
    expect(requests.filter((r) => r.method === "PUT")).toEqual([]);
    expect(getConversations().find((c) => c.id === "c1")?.assemblyId).toBe("A");
    expect(getLastUsedAssemblyId()).toBe("A");
    expect(toast.error).not.toHaveBeenCalled();
  },
);

it.each([
  ["picker", "conversation"],
  ["toolbox", "conversation"],
  ["picker", "unmount"],
  ["toolbox", "unmount"],
] as const)(
  "%s stops selection after %s changes during PATCH",
  async (surface, transition) => {
    const view = mount(surface);
    select(surface);
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(1),
    );
    if (transition === "unmount") view.unmount();
    else
      act(() => {
        useConversationStore.setState({ currentConversationId: "c2" });
      });
    await act(async () => {
      finish(Response.json({ id: "c1", title: "c1", assembly_id: "B" }));
      await delayed;
    });
    expect(requests.filter((r) => r.method === "PUT")).toEqual([]);
    expect(getLastUsedAssemblyId()).toBe("A");
    expect(getConversations().find((c) => c.id === "c2")?.assemblyId).toBe("A");
    expect(toast.error).not.toHaveBeenCalled();
  },
);

it.each(["account", "A-B-A", "conversation", "unmount"])(
  "create suppresses continuation after %s during POST",
  async (kind) => {
    delayPath = "/v1/users/me/assemblies";
    delayMethod = "POST";
    const view = mount("toolbox");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "POST")).toHaveLength(1),
    );
    act(() => transition(kind, view.unmount));
    act(() => {
      useComposerProfileDraftStore.getState().setAssemblyId("new-draft");
      setLastUsedAssemblyId("new-choice");
    });
    await settle({ ...profiles[1], id: "created" });
    expect(requests.filter((r) => r.method !== "GET")).toEqual([
      { method: "POST", path: "/v1/users/me/assemblies", account: "account-A" },
    ]);
    expect(useComposerProfileDraftStore.getState().assemblyId).toBe(
      "new-draft",
    );
    expect(getLastUsedAssemblyId()).toBe("new-choice");
    expect(toast.error).not.toHaveBeenCalled();
  },
);

it.each(
  ["account", "A-B-A", "conversation", "unmount"].flatMap((kind) =>
    [200, 400].map((status) => ({ kind, status })),
  ),
)(
  "rename suppresses late $status notification after $kind",
  async ({ kind, status }) => {
    delayPath = "/v1/users/me/assemblies/A";
    const view = mount("toolbox");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(requests.some((r) => r.path === delayPath)).toBe(true),
    );
    act(() => transition(kind, view.unmount));
    const count = requests.length;
    await settle(
      status === 200 ? profiles[0] : { error: { message: "rename denied" } },
      status,
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(requests).toHaveLength(count);
  },
);

it.each(
  (["picker", "toolbox"] as const).flatMap((surface) =>
    ["account", "A-B-A", "conversation", "unmount"].flatMap((kind) =>
      [200, 400].map((status) => ({ surface, kind, status })),
    ),
  ),
)(
  "$surface ignores late default $status after $kind",
  async ({ surface, kind, status }) => {
    useConversationStore.setState({ currentConversationId: null });
    delayPath = "/v1/users/me/assemblies/default";
    delayMethod = "PUT";
    const view = mount(surface);
    select(surface);
    await waitFor(() =>
      expect(requests.some((r) => r.method === "PUT")).toBe(true),
    );
    act(() => transition(kind, view.unmount));
    act(() => {
      useComposerProfileDraftStore.getState().setAssemblyId("new-draft");
      setLastUsedAssemblyId("new-choice");
    });
    const count = requests.length;
    await settle(
      status === 200 ? profiles[1] : { error: { message: "default denied" } },
      status,
    );
    expect(useComposerProfileDraftStore.getState().assemblyId).toBe(
      "new-draft",
    );
    expect(getLastUsedAssemblyId()).toBe("new-choice");
    expect(toast.error).not.toHaveBeenCalled();
    expect(requests).toHaveLength(count);
  },
);

it("create reports a saved record if the later default PUT fails", async () => {
  useConversationStore.setState({ currentConversationId: null });
  delayPath = "/v1/users/me/assemblies/default";
  delayMethod = "PUT";
  const http = vi.mocked(fetch);
  const fallback = http.getMockImplementation();
  http.mockImplementation(async (input, init) => {
    if (init?.method === "POST")
      return Response.json({ ...profiles[1], id: "created" });
    return fallback?.(input, init) as Promise<Response>;
  });
  mount("toolbox");
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() =>
    expect(requests.some((r) => r.method === "PUT")).toBe(true),
  );
  await settle({ error: { message: "default denied" } }, 400);
  expect(useComposerProfileDraftStore.getState().assemblyId).toBe("created");
  expect(toast.warning).toHaveBeenCalledWith(
    "能力已新建；默认选择未同步，请重新打开工具箱",
    expect.anything(),
  );
  expect(toast.error).not.toHaveBeenCalled();
});

it.each(["picker", "toolbox"] as const)(
  "%s reports partial success when only the default PUT fails",
  async (surface) => {
    delayPath = "/v1/users/me/assemblies/default";
    delayMethod = "PUT";
    mount(surface);
    select(surface);
    await waitFor(() =>
      expect(requests.some((r) => r.method === "PUT")).toBe(true),
    );
    expect(getConversations().find((c) => c.id === "c1")?.assemblyId).toBe("B");
    await settle({ error: { message: "default denied" } }, 400);
    expect(getConversations().find((c) => c.id === "c1")?.assemblyId).toBe("B");
    expect(getLastUsedAssemblyId()).toBe("A");
    expect(toast.warning).toHaveBeenCalledWith(
      "这场已切换；账号默认未更新",
      expect.anything(),
    );
    expect(toast.error).not.toHaveBeenCalled();
  },
);

it.each(
  ["PATCH", "PUT"].flatMap((stage) =>
    ["account", "A-B-A", "conversation", "unmount"].map((kind) => ({
      stage,
      kind,
    })),
  ),
)(
  "create suppresses continuation after $kind during $stage",
  async ({ stage, kind }) => {
    delayMethod = stage;
    delayPath =
      stage === "PATCH"
        ? "/v1/conversations/c1"
        : "/v1/users/me/assemblies/default";
    const view = mount("toolbox");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(requests.some((r) => r.method === stage)).toBe(true),
    );
    act(() => transition(kind, view.unmount));
    act(() => {
      setLastUsedAssemblyId("new-choice");
      useComposerProfileDraftStore.getState().setAssemblyId("new-draft");
    });
    const count = requests.length;
    await settle(
      stage === "PATCH" ? { id: "c1", assembly_id: "created" } : profiles[1],
    );
    expect(requests).toHaveLength(count);
    expect(getLastUsedAssemblyId()).toBe("new-choice");
    expect(useComposerProfileDraftStore.getState().assemblyId).toBe(
      "new-draft",
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  },
);

it.each(["picker", "toolbox"] as const)(
  "%s ignores a late PATCH failure after unmount",
  async (surface) => {
    const view = mount(surface);
    select(surface);
    await waitFor(() =>
      expect(requests.some((r) => r.method === "PATCH")).toBe(true),
    );
    view.unmount();
    await settle({ error: { message: "pin denied" } }, 400);
    expect(toast.error).not.toHaveBeenCalled();
    expect(getLastUsedAssemblyId()).toBe("A");
  },
);

it.each(["picker", "toolbox"] as const)(
  "%s saves a current draft with real HTTP and cache",
  async (surface) => {
    useConversationStore.setState({ currentConversationId: null });
    delayPath = "/unused";
    mount(surface);
    select(surface);
    await waitFor(() =>
      expect(useComposerProfileDraftStore.getState().assemblyId).toBe("B"),
    );
    expect(getLastUsedAssemblyId()).toBe("B");
    expect(toast.error).not.toHaveBeenCalled();
  },
);

it("toolbox completes current creation and rename", async () => {
  delayPath = "/unused";
  mount("toolbox");
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(getLastUsedAssemblyId()).toBe("created"));
  expect(getConversations().find((c) => c.id === "c1")?.assemblyId).toBe("B");
  // Rename still targets this conversation's pinned B record.
  delayPath = "/v1/users/me/assemblies/B";
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  await waitFor(() =>
    expect(requests.some((r) => r.path === delayPath)).toBe(true),
  );
  await settle(profiles[1]);
  expect(toast.success).toHaveBeenCalledWith(
    "「Renamed」已改名",
    expect.anything(),
  );
  expect(toast.error).not.toHaveBeenCalled();
});

it("More menu can close after its pending selection expires", async () => {
  mount("menu");
  fireEvent.click(screen.getByRole("button", { name: "更多" }));
  fireEvent.click(screen.getByRole("button", { name: "能力：A" }));
  fireEvent.click(screen.getByRole("button", { name: "B" }));
  await waitFor(() =>
    expect(requests.some((r) => r.method === "PATCH")).toBe(true),
  );
  act(() => useAuthStore.getState().setAuthenticated(user("account-B")));
  fireEvent.click(screen.getByRole("button", { name: "更多" }));
  expect(
    screen.getByRole("button", { name: "更多" }).getAttribute("aria-expanded"),
  ).toBe("false");
  await settle({ id: "c1", assembly_id: "B" });
  expect(requests.some((r) => r.method === "PUT")).toBe(false);
});

it("More menu completes a current selection without cancelling itself", async () => {
  mount("menu");
  fireEvent.click(screen.getByRole("button", { name: "更多" }));
  fireEvent.click(screen.getByRole("button", { name: "能力：A" }));
  fireEvent.click(screen.getByRole("button", { name: "B" }));
  await waitFor(() =>
    expect(requests.some((r) => r.method === "PATCH")).toBe(true),
  );
  await settle({ id: "c1", title: "c1", assembly_id: "B" });
  expect(getConversations().find((c) => c.id === "c1")?.assemblyId).toBe("B");
  expect(getLastUsedAssemblyId()).toBe("B");
  expect(requests.some((r) => r.method === "PUT")).toBe(true);
  expect(toast.error).not.toHaveBeenCalled();
});
