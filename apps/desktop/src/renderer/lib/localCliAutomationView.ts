import type {
  LocalCliSchedule,
  LocalCliScheduleRunStatus,
  LocalCliTaskStatus,
} from "@shared/local-cli-automation-contract";

export type BadgeTone = "muted" | "primary" | "success" | "destructive";

export function automationErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "本地 CLI 自动化操作失败";
}

export function scheduleRunStatusLabel(
  status: LocalCliScheduleRunStatus,
): string {
  switch (status) {
    case "running":
      return "运行中";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "stopped":
      return "已停止";
  }
}

export function scheduleRunStatusTone(
  status: LocalCliScheduleRunStatus,
): BadgeTone {
  switch (status) {
    case "running":
      return "primary";
    case "completed":
      return "success";
    case "failed":
      return "destructive";
    case "stopped":
      return "muted";
  }
}

export function taskStatusLabel(status: LocalCliTaskStatus): string {
  switch (status) {
    case "queued":
      return "排队中";
    case "running":
      return "进行中";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "stopped":
      return "已停止";
  }
}

export function taskStatusTone(status: LocalCliTaskStatus): BadgeTone {
  switch (status) {
    case "queued":
      return "muted";
    case "running":
      return "primary";
    case "completed":
      return "success";
    case "failed":
      return "destructive";
    case "stopped":
      return "muted";
  }
}

export function scheduleStateLabel(schedule: LocalCliSchedule): string {
  if (schedule.archived) return "已归档";
  if (schedule.enabled) return "已启用";
  return "已停用";
}

export function formatTimestamp(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(
    date.getSeconds(),
  )}`;
}

export function formatDuration(ms?: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} 分 ${seconds} 秒`;
}
