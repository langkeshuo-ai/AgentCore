import { LOCAL_TRADITIONAL_LABEL } from "@/lib/conversationWorkspaceMode";
import type { WorkspaceBinding } from "@/services/workspaceBinding";
import { isBoundRootMissing } from "@/services/workspaceBinding";
import type { FsRoot } from "@shared/ipc-contract";

/**
 * Effective workspace location for UI chips / mode bars.
 *
 * Turn routing uses `local_root_id` **or** `local_container_root_id` (sidecar /
 * cloud-turn binding). Project conversations inherit the folder bind
 * (`scope=folder`); bare chats use conversation bind or default container.
 */
export interface EffectiveWorkspace {
  /** True when turns route to a local root (bound folder or default container). */
  isLocal: boolean;
  /** Root id used for display / missing-root checks (bound root preferred). */
  rootId: string | null;
  /** Human folder name when resolvable from the desktop root list. */
  rootName: string | null;
  /** Explicit bind whose rootId is not in this device's authorization table. */
  rootMissing: boolean;
  /** Authorized root whose absPath is no longer a directory on this machine. */
  rootStale: boolean;
  /** True when locality comes from default container, not an explicit bind. */
  viaContainer: boolean;
  /** Project name when the conversation inherits a folder workspace. */
  folderName: string | null;
  /** Binding lives on the project (vs bare conversation scratch). */
  viaFolder: boolean;
}

function rootStaleOnDisk(
  rootId: string | null,
  roots: readonly FsRoot[],
): boolean {
  if (!rootId) return false;
  return Boolean(roots.find((r) => r.id === rootId)?.missing);
}

export function resolveEffectiveWorkspace(opts: {
  binding: WorkspaceBinding | null;
  localContainerRootId: string | null | undefined;
  roots: readonly FsRoot[];
  folderName?: string | null;
}): EffectiveWorkspace {
  const { binding, localContainerRootId, roots, folderName = null } = opts;
  const viaFolder = binding?.scope === "folder";
  const boundRootId =
    binding?.mode === "local" && binding.rootId ? binding.rootId : null;

  if (boundRootId) {
    const rootName = roots.find((r) => r.id === boundRootId)?.name ?? null;
    return {
      isLocal: true,
      rootId: boundRootId,
      rootName,
      rootMissing: isBoundRootMissing(binding, roots),
      rootStale: rootStaleOnDisk(boundRootId, roots),
      viaContainer: binding?.source === "container",
      folderName: viaFolder ? folderName : null,
      viaFolder,
    };
  }

  if (localContainerRootId) {
    const rootName =
      roots.find((r) => r.id === localContainerRootId)?.name ?? null;
    return {
      isLocal: true,
      rootId: localContainerRootId,
      rootName,
      rootMissing: !roots.some((r) => r.id === localContainerRootId),
      rootStale: rootStaleOnDisk(localContainerRootId, roots),
      viaContainer: true,
      folderName: null,
      viaFolder: false,
    };
  }

  return {
    isLocal: false,
    rootId: null,
    rootName: null,
    rootMissing: false,
    rootStale: false,
    viaContainer: false,
    folderName: viaFolder ? folderName : null,
    viaFolder,
  };
}

/** Chip warning + 重新选择文件夹：授权表没有，或盘上路径已失效。 */
export function localRootNeedsRelocate(ws: EffectiveWorkspace): boolean {
  return ws.isLocal && (ws.rootMissing || ws.rootStale);
}

/**
 * Chip / mode-bar label（可见短标；有归属的会话只留文件夹名，通道靠图标 + title）:
 * - folder（local / cloud）: 「文件夹名」
 * - bare local: 「本地对话」
 * - bare cloud: 「云端对话」
 */
export function formatWorkspaceChipLabel(
  ws: EffectiveWorkspace,
  localDeployment = false,
): string {
  if (ws.viaFolder && ws.folderName) return ws.folderName;
  if (ws.isLocal) return "本地对话";
  return localDeployment ? "应用工作区" : "云端对话";
}

/**
 * Bound workspace chip `title` / `aria-label`：可见文案无通道后缀时，在此说清工作区绑定
 * （文件夹绑定，≠ 执行路径）。执行路径不在大众 Composer 产品面展示。
 */
export function formatWorkspaceChipTitle(
  ws: EffectiveWorkspace,
  localDeployment = false,
): string {
  if (localRootNeedsRelocate(ws)) {
    return "文件夹找不到。请重新选择它所在的位置。";
  }
  if (!ws.isLocal && localDeployment) {
    return ws.viaFolder
      ? "应用管理的工作文件夹"
      : "应用工作区（未选择工作文件夹）";
  }
  if (ws.viaFolder) {
    return ws.isLocal
      ? `${LOCAL_TRADITIONAL_LABEL}（本机文件夹权威，≠离线）`
      : "云端对话";
  }
  return ws.isLocal
    ? "本地对话（文件落本机默认目录，未归入文件夹）"
    : "云端对话";
}
