import { BrandMarkIcon } from "@/components/brand/BrandMark";
import { WindowControls } from "@/components/layout/WindowControls";
import { IconButton } from "@/components/ui";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { isMac, macTitleBarInsetClass } from "@/lib/platform";
import { clientReleaseChannel } from "@/lib/releaseChannel";
import { chord } from "@/lib/shortcuts";
import { SIDEBAR_COLLAPSED_WIDTH, useSidebarStore } from "@/stores/sidebar";
import { useUIStore } from "@/stores/ui";
import {
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  PanelLeftClose,
  Search,
} from "lucide-react";
import type { ReactNode } from "react";
import { useHistoryNavigation } from "./useHistoryNavigation";

// Shared frameless-window title-bar shell: fixed height, bottom border, sidebar
// surface, full-width drag region (macOS adds a left inset for the traffic lights).
const shellClass = `flex h-10 shrink-0 items-center border-b border-sidebar-border bg-sidebar [-webkit-app-region:drag] ${isMac ? macTitleBarInsetClass : ""}`;

export function TitleBar({ tabBar }: { tabBar?: ReactNode }) {
  const collapsed = useSidebarStore((s) => s.collapsed);
  const width = useSidebarStore((s) => s.width);
  const resizing = useSidebarStore((s) => s.resizing);
  const toggleCollapsed = useSidebarStore((s) => s.toggleCollapsed);
  const openSearch = useUIStore((s) => s.openSearch);
  const { canGoBack, canGoForward, goBack, goForward } = useHistoryNavigation();
  const isBeta = clientReleaseChannel() === "beta";

  const searchButton = (
    <SimpleTooltip label={`搜索或运行命令 (${chord("k")})`}>
      <IconButton
        tone="sidebar"
        aria-label="搜索或运行命令"
        onClick={() => openSearch()}
      >
        <Search size={16} />
      </IconButton>
    </SimpleTooltip>
  );
  const toggleButton = (
    <SimpleTooltip label={collapsed ? "展开侧栏" : "折叠侧栏"}>
      <IconButton
        tone="sidebar"
        aria-label={collapsed ? "展开侧栏" : "折叠侧栏"}
        onClick={toggleCollapsed}
        className="[-webkit-app-region:no-drag]"
      >
        {collapsed ? <PanelLeft size={16} /> : <PanelLeftClose size={16} />}
      </IconButton>
    </SimpleTooltip>
  );
  const backButton = (
    <SimpleTooltip label="后退">
      <IconButton
        tone="sidebar"
        aria-label="后退"
        disabled={!canGoBack}
        onClick={goBack}
      >
        <ChevronLeft size={16} />
      </IconButton>
    </SimpleTooltip>
  );
  const forwardButton = (
    <SimpleTooltip label="前进">
      <IconButton
        tone="sidebar"
        aria-label="前进"
        disabled={!canGoForward}
        onClick={goForward}
      >
        <ChevronRight size={16} />
      </IconButton>
    </SimpleTooltip>
  );

  return (
    <header className={shellClass}>
      {/* Left: brand + toolbar — width syncs with sidebar */}
      <div
        className={`flex shrink-0 items-center gap-2 px-3 ${collapsed ? "justify-center" : ""} ${resizing ? "" : "transition-[width] duration-200"}`}
        style={{ width: collapsed ? SIDEBAR_COLLAPSED_WIDTH : width }}
      >
        {!collapsed && (
          <>
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sidebar-foreground [-webkit-app-region:no-drag]">
              <BrandMarkIcon size={16} title="AgentCore" />
              {isBeta && (
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                  测试
                </span>
              )}
            </span>
            <div className="flex items-center gap-0.5 [-webkit-app-region:no-drag]">
              {searchButton}
              {toggleButton}
              {backButton}
              {forwardButton}
            </div>
          </>
        )}
        {collapsed && toggleButton}
      </div>

      {/* Collapsed rail: keep search and history reachable */}
      {collapsed && (
        <div className="flex items-center gap-0.5 px-2 [-webkit-app-region:no-drag]">
          {searchButton}
          {backButton}
          {forwardButton}
        </div>
      )}

      {tabBar}

      {/* Drag spacer */}
      <div className="flex-1" />

      {/* Window controls (Win/Linux; macOS uses traffic lights) */}
      <div className="flex items-center [-webkit-app-region:no-drag]">
        <WindowControls />
      </div>
    </header>
  );
}

/**
 * Window chrome for the pre-auth screens (登录 / 加载中 / 后端不可用), which render
 * outside AppShell and would otherwise have no title bar at all. On a frameless window
 * that leaves no way to drag or close the window until login succeeds — so this keeps
 * the drag region + min/max/close (macOS uses the native traffic lights in the inset),
 * while dropping the sidebar toggle (search lives in the sidebar after auth).
 */
export function MinimalTitleBar() {
  return (
    <header className={shellClass}>
      <div className="flex-1" />
      <div className="flex items-center [-webkit-app-region:no-drag]">
        <WindowControls />
      </div>
    </header>
  );
}
