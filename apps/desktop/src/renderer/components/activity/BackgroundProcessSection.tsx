import { Button, SectionLabel } from "@/components/ui";
import { formatProcessDuration } from "@/lib/processOutput";
import { useBackgroundProcessStore } from "@/stores/backgroundProcesses";
import { useSidePanelStore } from "@/stores/sidePanel";
import { useEffect, useState } from "react";
import { type BarSegment, StackedBar } from "./activityVisuals";

function processStatus(p: {
  status: "running" | "exited";
  exit_code?: number | null;
}): { label: string; color: string; failed: boolean } {
  if (p.status === "running") {
    return { label: "运行中", color: "bg-primary", failed: false };
  }
  if (p.exit_code == null) {
    return {
      label: "已退出 · 无退出码",
      color: "bg-muted-foreground",
      failed: false,
    };
  }
  if (p.exit_code !== 0) {
    return {
      label: `失败 · exit ${p.exit_code}`,
      color: "bg-destructive",
      failed: true,
    };
  }
  return { label: "已退出", color: "bg-success", failed: false };
}

export function BackgroundProcessSection({
  conversationId,
}: {
  conversationId: string | null;
}) {
  const processes = useBackgroundProcessStore((s) =>
    s.processesFor(conversationId),
  );
  const ensureSubscribed = useBackgroundProcessStore((s) => s.ensureSubscribed);
  const hydrateConversation = useBackgroundProcessStore(
    (s) => s.hydrateConversation,
  );
  const selectProcess = useBackgroundProcessStore((s) => s.selectProcess);
  const stopProcess = useBackgroundProcessStore((s) => s.stopProcess);
  const openTerminalTab = useSidePanelStore((s) => s.openTerminalTab);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    ensureSubscribed();
    if (conversationId) void hydrateConversation(conversationId);
  }, [conversationId, ensureSubscribed, hydrateConversation]);

  if (!conversationId || processes.length === 0) return null;

  const running = processes.filter((p) => p.status === "running").length;
  const failed = processes.filter(
    (p) => p.status === "exited" && p.exit_code != null && p.exit_code !== 0,
  ).length;
  const unknown = processes.filter(
    (p) => p.status === "exited" && p.exit_code == null,
  ).length;
  const exited = processes.filter(
    (p) => p.status === "exited" && p.exit_code === 0,
  ).length;
  const segments: BarSegment[] = [
    {
      label: "运行中",
      value: running,
      color: "bg-primary",
      display: String(running),
    },
    {
      label: "已退出",
      value: exited,
      color: "bg-success",
      display: String(exited),
    },
    {
      label: "失败",
      value: failed,
      color: "bg-destructive",
      display: String(failed),
    },
    {
      label: "无退出码",
      value: unknown,
      color: "bg-muted-foreground",
      display: String(unknown),
    },
  ].filter((segment) => segment.value > 0);
  const ariaLabel = `后台进程：${segments
    .map((segment) => `${segment.label} ${segment.value}`)
    .join("，")}；共 ${processes.length} 项`;

  return (
    <section className="space-y-2" aria-label="后台进程">
      <SectionLabel>后台进程</SectionLabel>
      <StackedBar
        segments={segments}
        total={processes.length}
        ariaLabel={ariaLabel}
      />
      <ul className="space-y-1">
        {processes.map((p) => {
          const status = processStatus(p);
          const label = p.name?.trim() || p.command;
          const expanded = expandedId === p.process_id;
          const duration =
            p.status === "running" ? formatProcessDuration(p.started_at) : null;
          const tail = p.output.trim().split("\n").slice(-8).join("\n");
          return (
            <li
              key={p.process_id}
              className="rounded-md border border-border bg-muted/20"
            >
              <div className="flex items-center gap-2 p-1.5">
                <span
                  aria-hidden
                  className={`size-2 shrink-0 rounded-full ${status.color}`}
                />
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  aria-expanded={expanded}
                  onClick={() => {
                    const next = expanded ? null : p.process_id;
                    setExpandedId(next);
                    if (next) {
                      // selectProcess 已触发 loadOutput，勿重复 read。
                      selectProcess(p.process_id);
                    }
                  }}
                >
                  <span
                    className="block truncate text-xs font-medium"
                    title={p.command}
                  >
                    {label}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {status.label}
                    {duration ? ` · ${duration}` : ""}
                  </span>
                </button>
                {p.status === "running" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void stopProcess(p.process_id)}
                    className="h-6 shrink-0 px-1.5 text-xs text-muted-foreground hover:text-destructive"
                    aria-label="停止进程"
                  >
                    停止
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    selectProcess(p.process_id);
                    openTerminalTab({ activate: true, reveal: true });
                  }}
                  className="h-6 shrink-0 px-1.5 text-xs text-muted-foreground"
                  aria-label="在终端中查看"
                >
                  终端
                </Button>
              </div>
              {expanded ? (
                <pre className="max-h-40 overflow-auto border-t border-border bg-muted/30 p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">
                  {tail || "暂无输出"}
                </pre>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
