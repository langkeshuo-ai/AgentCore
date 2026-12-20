/**
 * [INPUT]: Existing GitHub IPC read bridge and selected repository identity.
 * [OUTPUT]: Read-only FileSource for the existing FileWorkbench.
 * [POS]: Repository-only commit-pinned adapter; no local workspace writes.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { FileSource } from "@/lib/fileSource";
import type { GitHubRepositoryRead } from "@shared/github-contract";
export function createGitHubRepositorySource(repository: string): FileSource {
  let snapshot: Promise<GitHubRepositoryRead> | undefined;
  async function invoke(path: string, ref?: string) {
    const read = window.githubApi?.readRepository;
    if (!read)
      throw new Error("当前版本不支持仓库文件浏览，请更新桌面客户端。");
    const result = await read({ repository, path, ref });
    if (!result.ok) throw new Error(result.message);
    if (ref && result.data.ref !== ref)
      throw new Error("仓库提交不一致，请重新打开仓库。");
    return result.data;
  }
  function root() {
    if (!snapshot)
      snapshot = invoke("").catch((error) => {
        snapshot = undefined;
        throw error;
      });
    return snapshot;
  }
  async function content(path: string) {
    const first = await root();
    if (!path) return first.content;
    if (!first.ref) throw new Error("仓库没有提交。");
    return (await invoke(path, first.ref)).content;
  }
  const readonly = async (): Promise<never> => {
    throw new Error("仓库文件仅供浏览。");
  };
  return {
    id: `github:${repository}`,
    label: repository,
    caps: { watch: false, transfer: false, edit: false, snapshots: false },
    async listDir(path) {
      const result = await content(path);
      if (result.kind !== "dir") throw new Error("此路径不是文件夹。");
      return result.entries;
    },
    async listDirBounded(path) {
      const result = await content(path);
      if (result.kind !== "dir") throw new Error("此路径不是文件夹。");
      return { entries: result.entries, truncated: result.truncated };
    },
    read: content,
    createFile: readonly,
    mkdir: readonly,
    move: readonly,
    delete: readonly,
  };
}
