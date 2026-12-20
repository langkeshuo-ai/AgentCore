/**
 * 自动化与会话互联的普通文件存储：
 *   <root>/schedules.json  自动化定义与最近运行记录
 *   <root>/tasks.json      会话间派发任务记录
 *
 * 写入串行化，经临时文件 + rename 原子落盘；损坏文件直接抛错，不静默丢数据。
 */
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  LocalCliSchedule,
  LocalCliTask,
} from "@shared/local-cli-automation-contract";

const FILE_VERSION = 1 as const;

let tmpSeq = 0;
function tmpPathFor(target: string): string {
  tmpSeq += 1;
  return `${target}.${process.pid}-${tmpSeq}.tmp`;
}

async function writeFileAtomic(target: string, data: string): Promise<void> {
  const tmp = tmpPathFor(target);
  try {
    await writeFile(tmp, data, "utf-8");
    await rename(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class LocalCliAutomationStore {
  private lock: Promise<unknown> = Promise.resolve();

  constructor(private readonly rootDir: string) {}

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private async readList<T>(
    fileName: string,
    key: "schedules" | "tasks",
  ): Promise<T[]> {
    const target = join(this.rootDir, fileName);
    let raw: string;
    try {
      raw = await readFile(target, "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      schedules?: unknown;
      tasks?: unknown;
    };
    const list = parsed?.[key];
    if (parsed?.version !== FILE_VERSION || !Array.isArray(list)) {
      throw new Error(`Unsupported automation file: ${fileName}`);
    }
    return clone(list as T[]);
  }

  private async writeList(
    fileName: string,
    key: "schedules" | "tasks",
    list: readonly unknown[],
  ): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const payload: Record<string, unknown> = {
      version: FILE_VERSION,
      [key]: list,
    };
    await writeFileAtomic(
      join(this.rootDir, fileName),
      JSON.stringify(payload, null, 2),
    );
  }

  loadSchedules(): Promise<LocalCliSchedule[]> {
    return this.withLock(() =>
      this.readList<LocalCliSchedule>("schedules.json", "schedules"),
    );
  }

  saveSchedules(schedules: readonly LocalCliSchedule[]): Promise<void> {
    return this.withLock(() =>
      this.writeList("schedules.json", "schedules", schedules),
    );
  }

  loadTasks(): Promise<LocalCliTask[]> {
    return this.withLock(() =>
      this.readList<LocalCliTask>("tasks.json", "tasks"),
    );
  }

  saveTasks(tasks: readonly LocalCliTask[]): Promise<void> {
    return this.withLock(() => this.writeList("tasks.json", "tasks", tasks));
  }
}
