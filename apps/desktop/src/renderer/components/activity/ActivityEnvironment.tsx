import { useConversationWorkspace } from "@/hooks/useWorkspaces";
import { useChatPaneId } from "@/lib/chatPane";
import type { FsRoot } from "@shared/ipc-contract";
import { useEffect, useState } from "react";

export function ActivityEnvironment() {
  const conversationId = useChatPaneId();
  const workspace = useConversationWorkspace(conversationId);
  const [roots, setRoots] = useState<FsRoot[] | null>(null);

  useEffect(() => {
    let current = true;
    setRoots(null);
    if (
      workspace?.location !== "local" ||
      !workspace.rootId ||
      !window.fsApi?.listRoots
    ) {
      setRoots([]);
      return () => {
        current = false;
      };
    }
    void window.fsApi
      .listRoots()
      .then((value) => {
        if (current) setRoots(value);
      })
      .catch(() => {
        if (current) setRoots([]);
      });
    return () => {
      current = false;
    };
  }, [workspace?.location, workspace?.rootId]);

  const root = workspace?.rootId
    ? roots?.find((item) => item.id === workspace.rootId)
    : null;
  const path =
    workspace?.location === "local"
      ? root?.missing
        ? "绑定目录不可用"
        : root?.absPath
          ? [root.absPath.replace(/[\\/]+$/, ""), workspace.subpath]
              .filter(Boolean)
              .join("/")
          : roots === null
            ? "正在读取绑定路径"
            : "绑定路径未授权或不可用"
      : workspace
        ? workspace.subpath || "项目根目录（绑定）"
        : conversationId
          ? "工作区信息未回传"
          : "未绑定会话";
  const location =
    workspace?.location === "local"
      ? "本机工作区"
      : workspace
        ? "应用管理工作区"
        : "工作区状态未知";

  return (
    <header
      className="shrink-0 border-b border-border bg-card px-3 py-2"
      data-testid="activity-environment"
    >
      <p className="truncate text-xs font-semibold">
        {workspace?.name ?? "当前环境"}
      </p>
      <p className="truncate text-xs text-muted-foreground" title={path}>
        {location} · {path}
      </p>
    </header>
  );
}
