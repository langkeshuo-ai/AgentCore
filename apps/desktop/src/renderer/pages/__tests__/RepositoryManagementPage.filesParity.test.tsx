// @vitest-environment jsdom
/**
 * [INPUT]: RepositoryManagementPage and synthetic GitHub metadata through its IPC bridge.
 * [OUTPUT]: Real local tree/list/text/Markdown baseline and failing repository entry parity contracts.
 * [POS]: Repository diagnostic; synthetic read-only FileSource, real presentation components, no external IO.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { FileTree } from "@/components/files/FileTree";
import { FilePreviewView } from "@/components/workspace/FilePreviewView";
import type { FileSource } from "@/lib/fileSource";
import { useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useUIStore } from "@/stores/ui";
import type {
  GitHubApi,
  GitHubRepository,
  GitHubRepositoryContent,
  GitHubRepositoryEntry,
  GitHubRepositoryRead,
  GitHubResult,
} from "@shared/github-contract";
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
import { RepositoryManagementPage } from "../RepositoryManagementPage";

// Isolate non-repository catalogs; the real workbench/tree/preview/Markdown stay mounted.
vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => [],
  getConversations: () => [],
}));
vi.mock("@/hooks/useFolders", () => ({
  useFolders: () => [],
  getFolders: () => [],
  useCreateFolder: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/components/folders/PendingFolderInvites", () => ({
  PendingFolderInvites: () => null,
}));

const repository: GitHubRepository = {
  nameWithOwner: "fixture-owner/fixture-project",
  description: "Synthetic repository; no network or filesystem access",
  private: false,
  fork: false,
  language: "TypeScript",
  pushedAt: null,
  url: "https://github.com/fixture-owner/fixture-project",
};

const api: GitHubApi = {
  readRepository: vi.fn(),
  listRepositoryCommits: vi.fn(),
  getAccount: vi.fn(),
  listRepositories: vi.fn(),
  startSignIn: vi.fn(),
  cancelSignIn: vi.fn(),
  signOut: vi.fn(),
  configureGit: vi.fn(),
};

const rootEntries: GitHubRepositoryEntry[] = [
  { path: "docs", name: "docs", isDir: true },
  { path: "notes.txt", name: "notes.txt", isDir: false },
];
const guide: GitHubRepositoryEntry = {
  path: "docs/guide.md",
  name: "guide.md",
  isDir: false,
};
const plainText = "Fixture plain text from source.read";
const markdownHeading = "Fixture Markdown heading";

function makeLocalSource(): FileSource {
  return {
    id: "local:repository-parity-fixture",
    label: "fixture-project",
    caps: { watch: false, transfer: false, edit: false, snapshots: false },
    listDir: vi.fn(async (dir: string) =>
      dir === "" ? rootEntries : dir === "docs" ? [guide] : [],
    ),
    read: vi.fn(async (path: string) => ({
      kind: "text" as const,
      text: path.endsWith(".md")
        ? `# ${markdownHeading}

**Fixture bold text**`
        : plainText,
      truncated: false,
    })),
    createFile: async () => {
      throw new Error("read-only fixture");
    },
    mkdir: async () => {
      throw new Error("read-only fixture");
    },
    move: async () => {
      throw new Error("read-only fixture");
    },
    delete: async () => {
      throw new Error("read-only fixture");
    },
  };
}

// Render the same real components used by the local workspace entry. Only the
// FileSource boundary is synthetic; neither file rows nor Markdown are mocked.
function LocalPresentation({ source }: { source: FileSource }) {
  const [selected, setSelected] = useState<{
    path: string;
    name: string;
  } | null>(null);
  return (
    <TooltipProvider>
      <FileTree
        source={source}
        chrome={false}
        onOpenFile={(path, name) => setSelected({ path, name })}
      />
      {selected && (
        <FilePreviewView
          source={source}
          path={selected.path}
          name={selected.name}
        />
      )}
    </TooltipProvider>
  );
}

async function activateRepository() {
  const name = await screen.findByText(repository.nameWithOwner);
  const action = name.closest("a, button, [role='button']");
  expect(action).not.toBeNull();
  action?.addEventListener("click", (event) => event.preventDefault(), {
    once: true,
  });
  fireEvent.click(name);
}

let client: QueryClient | undefined;
let previousStorage: [string, string][];
let previousApi: typeof window.githubApi;
let previousAutoRefresh: boolean;

function renderRepositories() {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <MemoryRouter initialEntries={["/repos"]}>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <RepositoryManagementPage />
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("repository files · same in-app entry as local files", () => {
  beforeEach(() => {
    vi.mocked(api.readRepository!).mockReset();
    vi.mocked(api.readRepository!).mockResolvedValue({
      ok: true,
      data: {
        ref: "a".repeat(40),
        content: { kind: "dir", entries: [], truncated: false },
      },
    });
    previousStorage = Object.entries(localStorage);
    localStorage.clear();
    previousApi = window.githubApi;
    previousAutoRefresh = useUIStore.getState().githubAutoRefresh;
    window.githubApi = api;
    useUIStore.setState({ githubAutoRefresh: false });
    vi.mocked(api.getAccount).mockResolvedValue({
      ok: true,
      data: {
        login: "fixture-owner",
        name: null,
        avatarUrl: null,
        url: "https://github.com/fixture-owner",
      },
    });
    vi.mocked(api.listRepositories).mockResolvedValue({
      ok: true,
      data: [repository],
    });
  });

  afterEach(() => {
    cleanup();
    client?.clear();
    localStorage.clear();
    for (const [key, value] of previousStorage)
      localStorage.setItem(key, value);
    window.githubApi = previousApi;
    useUIStore.setState({ githubAutoRefresh: previousAutoRefresh });
    vi.clearAllMocks();
  });

  it("does not make opening GitHub the sole repository-name action", async () => {
    renderRepositories();
    const name = await screen.findByText(repository.nameWithOwner);
    const activation = name.closest("a, button, [role='button']");

    // Test the rendered action, not implementation imports or class-name strings.
    expect(activation).not.toBeNull();
    expect(activation?.getAttribute("target")).not.toBe("_blank");
  });

  it("opens the existing file-browser filter and content pane from the repository name", async () => {
    renderRepositories();
    const name = await screen.findByText(repository.nameWithOwner);
    const activation = name.closest("a, button, [role='button']");
    expect(activation).not.toBeNull();

    // Suppress only native external navigation in jsdom. React's click handler
    // still runs, so an in-app state change remains observable without a browser.
    activation?.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
    fireEvent.click(name);

    // These are current FileWorkbench controls, not newly invented UI wording.
    expect(
      await screen.findByRole("textbox", {
        name: "按名称筛选文件夹或文件",
      }),
    ).toBeTruthy();
    expect(screen.getByText("选择一个文件")).toBeTruthy();
  });

  it("switches between repository files and push status", async () => {
    vi.mocked(api.readRepository!).mockResolvedValue({
      ok: true,
      data: {
        ref: "a".repeat(40),
        content: { kind: "dir", entries: rootEntries, truncated: false },
      },
    });
    vi.mocked(api.listRepositoryCommits!).mockResolvedValue({
      ok: true,
      data: [
        {
          sha: "b".repeat(40),
          message: "Fix repository view\nbody",
          authorName: "FixtureAuthor",
          authoredAt: "2026-12-20T10:00:00Z",
          url: "https://github.com/fixture-owner/fixture-project/commit/" + "b".repeat(40),
        },
      ],
    });
    renderRepositories();
    await activateRepository();
    expect(
      await screen.findByRole("tab", { name: "仓库项目文件", selected: true }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "推送情况" }));
    expect(
      await screen.findByRole("heading", { name: "推送情况" }),
    ).toBeTruthy();
    expect(await screen.findByText("Fix repository view")).toBeTruthy();
    expect(screen.getByText(/FixtureAuthor/)).toBeTruthy();
    expect(api.listRepositoryCommits).toHaveBeenCalledWith({
      repository: repository.nameWithOwner,
      limit: 10,
    });
    fireEvent.click(screen.getByRole("tab", { name: "仓库项目文件" }));
    expect(
      await screen.findByRole("textbox", { name: "按名称筛选文件夹或文件" }),
    ).toBeTruthy();
  });

  it("shows push read errors and retry recovers", async () => {
    vi.mocked(api.readRepository!).mockResolvedValue({
      ok: true,
      data: {
        ref: "a".repeat(40),
        content: { kind: "dir", entries: rootEntries, truncated: false },
      },
    });
    vi.mocked(api.listRepositoryCommits!)
      .mockResolvedValueOnce({
        ok: false,
        code: "TIMEOUT",
        message: "GitHub 响应超时，请重试。",
      })
      .mockResolvedValueOnce({
        ok: true,
        data: [
          {
            sha: "c".repeat(40),
            message: "Recovered commit",
            authorName: null,
            authoredAt: null,
            url: null,
          },
        ],
      });
    renderRepositories();
    await activateRepository();
    fireEvent.click(screen.getByRole("tab", { name: "推送情况" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "GitHub 响应超时，请重试。",
    );
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("Recovered commit")).toBeTruthy();
  });

  it("local baseline: root file list, directory expansion and text content use the existing components", async () => {
    const source = makeLocalSource();
    render(<LocalPresentation source={source} />);
    expect(await screen.findByText("docs")).toBeTruthy();
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    fireEvent.click(screen.getByText("docs"));
    expect(await screen.findByText("guide.md")).toBeTruthy();
    expect(source.listDir).toHaveBeenCalledWith("docs");
    fireEvent.click(screen.getByText("notes.txt"));
    expect(await screen.findByText(plainText)).toBeTruthy();
    expect(source.read).toHaveBeenCalledWith("notes.txt");
  });

  it("local baseline: selecting Markdown renders a semantic heading, not the source string", async () => {
    const source = makeLocalSource();
    render(<LocalPresentation source={source} />);
    fireEvent.click(await screen.findByText("docs"));
    fireEvent.click(await screen.findByText("guide.md"));
    expect(
      await screen.findByRole("heading", { level: 1, name: markdownHeading }),
    ).toBeTruthy();
    expect(screen.getByText("Fixture bold text").tagName).toBe("STRONG");
    expect(source.read).toHaveBeenCalledWith("docs/guide.md");
  });

  it("repository entry selects a directory, plain text and real Markdown with unsafe HTML inert", async () => {
    const contentByPath: Record<string, GitHubRepositoryContent> = {
      "": { kind: "dir", entries: rootEntries, truncated: false },
      docs: { kind: "dir", entries: [guide], truncated: false },
      "notes.txt": { kind: "text", text: plainText, truncated: false },
      "docs/guide.md": {
        kind: "text",
        text: `# ${markdownHeading}

**Fixture bold text**

<script>window.fixtureUnsafe=1</script>`,
        truncated: false,
      },
    };
    vi.mocked(api.readRepository!).mockImplementation(async ({ path }) => ({
      ok: true,
      data: { ref: "a".repeat(40), content: contentByPath[path] },
    }));
    renderRepositories();
    await activateRepository();
    fireEvent.click(await screen.findByText("docs"));
    await screen.findByText("guide.md");
    fireEvent.click(screen.getByText("notes.txt"));
    await screen.findByText(plainText);
    fireEvent.click(screen.getByText("guide.md"));
    expect(
      await screen.findByRole("heading", { level: 1, name: markdownHeading }),
    ).toBeTruthy();
    expect(screen.getByText("Fixture bold text").tagName).toBe("STRONG");
    expect(document.querySelector("script")).toBeNull();
    expect(api.readRepository).toHaveBeenCalledWith({
      repository: repository.nameWithOwner,
      path: "docs/guide.md",
      ref: "a".repeat(40),
    });
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(
      screen
        .getByRole("link", {
          name: `在 GitHub 打开 ${repository.nameWithOwner}`,
        })
        .getAttribute("target"),
    ).toBe("_blank");
  });

  it("repository entry shows empty contents without writable local-folder actions", async () => {
    renderRepositories();
    await activateRepository();
    expect(await screen.findByText("空文件夹")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新建文件夹" })).toBeNull();
  });

  it("repository root failure is visible and retry reads again", async () => {
    vi.mocked(api.readRepository!).mockResolvedValueOnce({
      ok: false,
      code: "TIMEOUT",
      message: "GitHub 响应超时，请重试。",
    });
    renderRepositories();
    await activateRepository();
    expect(await screen.findByText("加载失败")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("空文件夹")).toBeTruthy();
    expect(api.readRepository).toHaveBeenCalledTimes(2);
  });

  it("repository binary and large files retain the existing safe preview fallback", async () => {
    vi.mocked(api.readRepository!).mockImplementation(async ({ path }) => ({
      ok: true,
      data: {
        ref: "a".repeat(40),
        content:
          path === ""
            ? {
                kind: "dir",
                truncated: false,
                entries: [
                  { path: "asset.bin", name: "asset.bin", isDir: false },
                  { path: "large.txt", name: "large.txt", isDir: false },
                ],
              }
            : path === "asset.bin"
              ? { kind: "binary", size: 16 }
              : { kind: "too-large" },
      },
    }));
    renderRepositories();
    await activateRepository();
    fireEvent.click(await screen.findByText("asset.bin"));
    expect(await screen.findByText("无法预览此文件")).toBeTruthy();
    fireEvent.click(screen.getByText("large.txt"));
    expect(await screen.findByText("文件过大")).toBeTruthy();
    expect(document.querySelector("iframe, object, embed")).toBeNull();
  });

  it("a late read from the previous repository cannot populate the next repository", async () => {
    let resolveOld!: (value: GitHubResult<GitHubRepositoryRead>) => void;
    const oldRead = new Promise<GitHubResult<GitHubRepositoryRead>>(
      (resolve) => {
        resolveOld = resolve;
      },
    );
    const second = {
      ...repository,
      nameWithOwner: "fixture-owner/second",
      url: "https://github.com/fixture-owner/second",
    };
    vi.mocked(api.listRepositories).mockResolvedValue({
      ok: true,
      data: [repository, second],
    });
    vi.mocked(api.readRepository!).mockImplementation(
      async ({ repository: repo, path }) => {
        if (repo === repository.nameWithOwner && path === "notes.txt")
          return oldRead;
        return {
          ok: true,
          data: {
            ref: "a".repeat(40),
            content: {
              kind: "dir",
              truncated: false,
              entries: repo === second.nameWithOwner ? [] : [rootEntries[1]],
            },
          },
        };
      },
    );
    renderRepositories();
    await activateRepository();
    fireEvent.click(await screen.findByText("notes.txt"));
    await waitFor(() =>
      expect(api.readRepository).toHaveBeenCalledWith(
        expect.objectContaining({ path: "notes.txt" }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "仓库项目" }));
    fireEvent.click(await screen.findByText(second.nameWithOwner));
    await screen.findByText("空文件夹");
    resolveOld({
      ok: true,
      data: {
        ref: "a".repeat(40),
        content: {
          kind: "text",
          text: "STALE OLD REPOSITORY",
          truncated: false,
        },
      },
    });
    await oldRead;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("STALE OLD REPOSITORY")).toBeNull();
    expect(screen.getByText("选择一个文件")).toBeTruthy();
  });

  it("repository file read errors remain visible and the existing retry recovers", async () => {
    let failures = 2;
    vi.mocked(api.readRepository!).mockImplementation(async ({ path }) => {
      if (!path)
        return {
          ok: true,
          data: {
            ref: "a".repeat(40),
            content: {
              kind: "dir",
              entries: [rootEntries[1]],
              truncated: false,
            },
          },
        };
      if (failures-- > 0)
        return {
          ok: false,
          code: "TIMEOUT",
          message: "GitHub 响应超时，请重试。",
        };
      return {
        ok: true,
        data: {
          ref: "a".repeat(40),
          content: { kind: "text", text: plainText, truncated: false },
        },
      };
    });
    renderRepositories();
    await activateRepository();
    fireEvent.click(await screen.findByText("notes.txt"));
    await screen.findByText("加载失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText(plainText)).toBeTruthy();
  });
});
