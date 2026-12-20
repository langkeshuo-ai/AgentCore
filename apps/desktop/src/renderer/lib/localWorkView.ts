/**
 * 工作层（事项 / 助手 / 任务）的展示辅助纯函数。
 */
import type {
  LocalWorkArchiveReason,
  LocalWorkAssistant,
  LocalWorkItemStatus,
  LocalWorkItemView,
  LocalWorkTaskStatus,
} from "@shared/local-work-contract";

export const LOCAL_WORK_ITEM_STATUS_LABELS: Record<
  LocalWorkItemStatus,
  string
> = {
  open: "待评估",
  in_progress: "进行中",
  archived: "已归档",
};

export const LOCAL_WORK_ARCHIVE_REASON_LABELS: Record<
  LocalWorkArchiveReason,
  string
> = {
  done: "已完成",
  dup: "重复",
  declined: "不做",
  answered: "已答复",
  returned: "退回",
  invalid: "无效",
  skip: "不处理",
};

export const LOCAL_WORK_TASK_STATUS_LABELS: Record<
  LocalWorkTaskStatus,
  string
> = {
  queued: "排队中",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  stopped: "已停止",
};

export const LOCAL_WORK_ITEM_VIEWS = [
  { id: "all", label: "全部" },
  { id: "open", label: "待评估" },
  { id: "in_progress", label: "进行中" },
  { id: "mine", label: "我负责的" },
  { id: "archived", label: "已归档" },
] as const;

export type LocalWorkItemViewKey = (typeof LOCAL_WORK_ITEM_VIEWS)[number]["id"];

export function filterItemsByView(
  items: readonly LocalWorkItemView[],
  view: LocalWorkItemViewKey,
): LocalWorkItemView[] {
  switch (view) {
    case "all":
      return items.filter(() => true);
    case "open":
      return items.filter((entry) => entry.item.status === "open");
    case "in_progress":
      return items.filter((entry) => entry.item.status === "in_progress");
    case "mine":
      return items.filter(
        (entry) =>
          entry.item.status !== "archived" && entry.item.owner === "我",
      );
    case "archived":
      return items.filter((entry) => entry.item.status === "archived");
  }
}

export function groupItemsByStatus(
  items: readonly LocalWorkItemView[],
): Record<LocalWorkItemStatus, LocalWorkItemView[]> {
  return {
    open: items.filter((entry) => entry.item.status === "open"),
    in_progress: items.filter((entry) => entry.item.status === "in_progress"),
    archived: items.filter((entry) => entry.item.status === "archived"),
  };
}

export function progressSummary(progress: {
  totalTasks: number;
  activeTasks: number;
  completedTasks: number;
  failedTasks: number;
  stoppedTasks: number;
  percent: number;
}): string {
  if (progress.totalTasks === 0) return "暂无任务";
  const parts = [
    `任务 ${progress.completedTasks}/${progress.totalTasks} 完成`,
    `${progress.percent}%`,
  ];
  if (progress.activeTasks > 0) parts.push(`进行中 ${progress.activeTasks}`);
  if (progress.failedTasks > 0) parts.push(`失败 ${progress.failedTasks}`);
  if (progress.stoppedTasks > 0) parts.push(`停止 ${progress.stoppedTasks}`);
  return parts.join(" · ");
}

export function assistantName(
  assistants: readonly LocalWorkAssistant[],
  id: string,
): string {
  const found = assistants.find((entry) => entry.id === id);
  return found ? `${found.name}（${found.id}）` : id;
}

export function formatWorkTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function dispatchScopeSummary(
  assistants: readonly LocalWorkAssistant[],
  assistant: LocalWorkAssistant,
): string {
  if (assistant.dispatchTo.length === 0) return "不可派发给其他助手";
  return `可派发：${assistant.dispatchTo
    .map((id) => assistantName(assistants, id))
    .join("、")}`;
}
