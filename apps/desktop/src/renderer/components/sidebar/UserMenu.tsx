import { IconButton } from "@/components/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useGitHubAccount } from "@/hooks/useGitHub";
import { useSidebarStore } from "@/stores/sidebar";
import { MoreVertical, Settings } from "lucide-react";
import { useNavigate } from "react-router-dom";

export function UserMenu() {
  const collapsed = useSidebarStore((s) => s.collapsed);
  const github = useGitHubAccount();
  const account = github.data?.ok ? github.data.data : null;
  const navigate = useNavigate();

  const displayName = account?.name ?? account?.login ?? "GitHub";
  const initials = displayName.charAt(0).toUpperCase();

  const goSettings = () => navigate("/more");

  const avatarUrl = account?.avatarUrl;
  const avatar = (
    <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-sm font-medium text-sidebar-accent-foreground">
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt={displayName}
          className="size-8 rounded-full object-cover"
        />
      ) : (
        initials
      )}
    </div>
  );

  return (
    <div className="border-t border-sidebar-border p-2">
      <div
        className={`flex items-center ${collapsed ? "justify-center" : "gap-3 px-3"}`}
      >
        {collapsed ? (
          // 折叠态：头像打开同一菜单（设置 / 登出），不另造第三入口。
          // 不用 SimpleTooltip 包 Trigger——与 DropdownMenuTrigger 双 asChild 易撞 Slot。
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
        ) : (
          <>
            {avatar}
            <span className="flex-1 truncate text-sm text-sidebar-foreground">
              {displayName}
            </span>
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
