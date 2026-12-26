import type { RunNode } from "@/stores/execution";
import type { UsageBreakdown } from "@/types/events";
import type { ActivityTurn } from "./activityProjection";

export interface StatusSegment {
  label: string;
  count: number;
  color: string;
}

export interface BarSegment {
  label: string;
  value: number;
  color: string;
  display?: string;
}

export function StackedBar({
  segments,
  total,
  ariaLabel,
  showLegend = true,
}: {
  segments: readonly BarSegment[];
  total: number;
  ariaLabel: string;
  showLegend?: boolean;
}) {
  const visible = segments.filter((segment) => segment.value > 0);
  if (total <= 0 || visible.length === 0) return null;
  return (
    <div className="space-y-1">
      <div
        role="img"
        aria-label={ariaLabel}
        className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        {visible.map((segment) => (
          <span
            key={segment.label}
            className={segment.color}
            style={{ width: `${(segment.value / total) * 100}%` }}
          />
        ))}
      </div>
      {showLegend ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {visible.map((segment) => (
            <li key={segment.label} className="inline-flex items-center gap-1">
              <span
                aria-hidden
                className={`size-2 rounded-full ${segment.color}`}
              />
              <span>
                {segment.label} {segment.display ?? segment.value}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const RUN_STATUS_META: readonly {
  status: RunNode["status"];
  label: string;
  color: string;
}[] = [
  { status: "completed", label: "已完成", color: "bg-success" },
  { status: "running", label: "执行中", color: "bg-primary" },
  { status: "failed", label: "失败", color: "bg-destructive" },
  { status: "pending", label: "等待", color: "bg-muted-foreground" },
  { status: "cancelled", label: "已取消", color: "bg-muted-foreground/60" },
  { status: "skipped", label: "已跳过", color: "bg-muted-foreground/35" },
];

/** Count only projected Runs; never synthesize a Run for a single-agent turn. */
export function runStatusSegments(runs: readonly RunNode[]): StatusSegment[] {
  return RUN_STATUS_META.map(({ status, label, color }) => ({
    label,
    color,
    count: runs.filter((run) => run.status === status).length,
  })).filter((segment) => segment.count > 0);
}

export function StatusDistribution({
  segments,
  total,
  labelPrefix = "Run 状态分布",
}: {
  segments: readonly StatusSegment[];
  total: number;
  labelPrefix?: string;
}) {
  const visible = segments.filter((item) => item.count > 0);
  if (total <= 0 || visible.length === 0) return null;
  const ariaLabel = `${labelPrefix}：${visible
    .map((item) => `${item.label} ${item.count}`)
    .join("，")}；共 ${total} 项`;
  return (
    <div className="mt-2" aria-label={labelPrefix}>
      <StackedBar
        segments={visible.map((item) => ({
          label: item.label,
          value: item.count,
          color: item.color,
        }))}
        total={total}
        ariaLabel={ariaLabel}
      />
    </div>
  );
}

export function turnOutcomeText(turn: ActivityTurn): string {
  const outcome: string | null =
    turn.message.outcome ?? turn.message.status ?? null;
  switch (outcome) {
    case "ok":
    case "complete":
      return "完成";
    case "partial":
      return "部分完成";
    case "paused":
      return "已暂停";
    case "error":
    case "failed":
      return "失败";
    case "running":
      return "进行中";
    case "incomplete":
      return "未完成";
    default:
      return "未回传";
  }
}

export function turnUsage(turn: ActivityTurn): UsageBreakdown | null {
  return turn.message.usage ?? turn.message.accruedUsage ?? null;
}

/** Cache ratio is only defined when the receipt's cache split sums to input. */
export function usageCacheRatio(usage: UsageBreakdown | null): number | null {
  if (!usage || usage.input <= 0) return null;
  if (usage.cache_hit + usage.cache_miss !== usage.input) return null;
  return usage.cache_hit / usage.input;
}

export function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-l-2 border-primary/50 pl-2">
      <p className="text-muted-foreground">{label}</p>
      <p className="font-medium tabular-nums">{value}</p>
    </div>
  );
}
