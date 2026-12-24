import { IconButton } from "@/components/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { githubAvatarSrc, useGitHubAccount } from "@/hooks/useGitHub";
import { useSidebarStore } from "@/stores/sidebar";
import {
  Files,
  FolderGit2,
  HardDrive,
  MoreVertical,
  Settings,
  Wrench,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

function FileMenu({ collapsed }: { collapsed: boolean }) {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          tone="sidebar"
          aria-label="文件"
          title="文件"
          className="text-sidebar-foreground/50 outline-none hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-accent"
        >
          <Files size={14} />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={collapsed ? "right" : "top"} align="end">
        <DropdownMenuLabel>文件</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => navigate("/files")}>
          <HardDrive size={14} />
          本机文件
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate("/repos")}>
          <FolderGit2 size={14} />
          仓库项目
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function UserMenu({ overlay = false }: { overlay?: boolean }) {
  const collapsed = useSidebarStore((s) => s.collapsed);
  const github = useGitHubAccount();
  const account = github.data?.ok ? github.data.data : null;
  const navigate = useNavigate();

  const displayName = account?.name ?? account?.login ?? "GitHub";
  const initials = displayName.charAt(0).toUpperCase();

  const goSettings = () => navigate("/more");

  const avatarUrl = githubAvatarSrc(account?.avatarUrl, github.dataUpdatedAt);
  const [avatarFailedSrc, setAvatarFailedSrc] = useState<string | null>(null);
  const showAvatarImage = avatarUrl !== null && avatarFailedSrc !== avatarUrl;
  const avatar = (
    <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-sm font-medium text-sidebar-accent-foreground">
      {showAvatarImage ? (
        <img
          src={avatarUrl}
          alt={displayName}
          className="size-8 rounded-full object-cover"
          onError={() => setAvatarFailedSrc(avatarUrl)}
        />
      ) : (
        initials
      )}
    </div>
  );
  const toolbox = overlay ? null : (
    <SimpleTooltip label="工具箱">
      <IconButton
        tone="sidebar"
        onClick={() => navigate("/toolbox")}
        aria-label="工具箱"
        title="工具箱"
        className="text-sidebar-foreground/50 outline-none hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-accent"
      >
        <Wrench size={14} />
      </IconButton>
    </SimpleTooltip>
  );

  return (
    <div className="border-t border-sidebar-border p-2">
      <div
        className={`flex items-center ${
          collapsed ? "flex-col justify-center gap-1" : "gap-1 px-1"
        }`}
      >
        {collapsed ? (
          <>
            <FileMenu collapsed />
            {toolbox}
            {/* 折叠态：头像打开同一菜单（设置 / 登出），不另造第三入口。
                不用 SimpleTooltip 包 Trigger——与 DropdownMenuTrigger 双 asChild 易撞 Slot。 */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="账户菜单"
                  title="账户"
                  className="rounded-full p-0 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-accent"
                >
                  {avatar}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="end">
                <DropdownMenuItem onSelect={goSettings}>
                  <Settings size={14} />
                  设置
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : (
          <>
            {avatar}
            <FileMenu collapsed={false} />
            <span className="min-w-0 flex-1 truncate px-1 text-sm text-sidebar-foreground">
              {displayName}
            </span>
            {toolbox}
            <SimpleTooltip label="设置">
              <IconButton
                tone="sidebar"
                onClick={goSettings}
                aria-label="设置"
                className="text-sidebar-foreground/50 outline-none hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-accent"
              >
                <MoreVertical size={14} />
              </IconButton>
            </SimpleTooltip>
          </>
        )}
      </div>
    </div>
  );
}
