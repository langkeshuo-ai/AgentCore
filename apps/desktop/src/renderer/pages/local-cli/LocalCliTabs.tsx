import { cn } from "@/lib/utils";
import { ListTodo, Users } from "lucide-react";
import { Link, useLocation } from "react-router-dom";

type LocalCliTab = "sessions" | "items" | "assistants";

const TABS: Array<{
  id: LocalCliTab;
  label: string;
  to: string;
  icon: React.ReactNode;
}> = [
  {
    id: "sessions",
    label: "会话",
    to: "/local-cli",
    icon: null,
  },
  {
    id: "items",
    label: "事项",
    to: "/local-cli/items",
    icon: <ListTodo size={14} />,
  },
  {
    id: "assistants",
    label: "助手",
    to: "/local-cli/assistants",
    icon: <Users size={14} />,
  },
];

/** 本地 CLI 三个入口（会话 / 事项 / 助手）的页签导航。 */
export function LocalCliTabs() {
  const { pathname } = useLocation();
  const active: LocalCliTab =
    pathname === "/local-cli/items"
      ? "items"
      : pathname === "/local-cli/assistants"
        ? "assistants"
        : "sessions";
  return (
    <nav
      aria-label="本地 CLI 导航"
      data-testid="local-cli-tabs"
      className="flex items-center gap-1 rounded-lg border border-border bg-card p-0.5"
    >
      {TABS.map((tab) => (
        <Link
          key={tab.id}
          to={tab.to}
          data-testid={`local-cli-tab-${tab.id}`}
          aria-current={active === tab.id ? "page" : undefined}
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors",
            active === tab.id
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          )}
        >
          {tab.icon}
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
