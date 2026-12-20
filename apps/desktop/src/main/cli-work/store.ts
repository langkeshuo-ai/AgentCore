/**
 * 本地 CLI 工作层普通文件存储（`<cli-sessions>/work.json`）。
 *
 * 同一文件保存事项、助手角色与派活任务；所有修改经串行锁在草稿副本上完成后再
 * 临时文件 + rename 原子落盘，失败不污染内存状态。id 校验防止非法编号进入数据。
 */
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  LocalWorkAssistant,
  LocalWorkItem,
  LocalWorkTask,
} from "@shared/local-work-contract";

const WORK_VERSION = 1 as const;

export interface LocalWorkState {
  version: typeof WORK_VERSION;
  nextItemNumber: number;
  items: LocalWorkItem[];
  assistants: LocalWorkAssistant[];
  tasks: LocalWorkTask[];
}

const itemIdPattern = /^T-\d+$/;
const assistantIdPattern = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const taskIdPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function isSafeWorkItemId(id: unknown): id is string {
  return typeof id === "string" && itemIdPattern.test(id);
}

export function isSafeAssistantId(id: unknown): id is string {
  return typeof id === "string" && assistantIdPattern.test(id);
}

export function isSafeTaskId(id: unknown): id is string {
  return typeof id === "string" && taskIdPattern.test(id);
}

function emptyState(): LocalWorkState {
  return {
    version: WORK_VERSION,
    nextItemNumber: 1,
    items: [],
    assistants: [],
    tasks: [],
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isValidState(value: unknown): value is LocalWorkState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  if (raw.version !== WORK_VERSION) return false;
  if (
    typeof raw.nextItemNumber !== "number" ||
    !Number.isInteger(raw.nextItemNumber) ||
    raw.nextItemNumber < 1
  ) {
    return false;
  }
  if (
    !Array.isArray(raw.items) ||
    !Array.isArray(raw.assistants) ||
    !Array.isArray(raw.tasks)
  ) {
    return false;
  }
  return true;
}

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

export class LocalWorkStore {
  private state: LocalWorkState | null = null;
  private lock: Promise<unknown> = Promise.resolve();

  constructor(private readonly storePath: string) {}

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private async loadLocked(): Promise<LocalWorkState> {
    if (this.state) return this.state;
    try {
      const raw = await readFile(this.storePath, "utf-8");
      const parsed: unknown = JSON.parse(raw);
      if (!isValidState(parsed)) {
        throw new Error("Unsupported local work store");
      }
      this.state = {
        version: WORK_VERSION,
        nextItemNumber: parsed.nextItemNumber,
        items: parsed.items.map((item) => ({ ...item })),
        assistants: parsed.assistants.map((assistant) => ({
          ...assistant,
          dispatchTo: [...assistant.dispatchTo],
        })),
        tasks: parsed.tasks.map((task) => ({ ...task })),
      };
      return this.state;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.state = emptyState();
        return this.state;
      }
      throw err;
    }
  }

  private async mutate<T>(
    fn: (draft: LocalWorkState) => T | Promise<T>,
  ): Promise<T> {
    return this.withLock(async () => {
      const current = await this.loadLocked();
      const draft = clone(current);
      const result = await fn(draft);
      await mkdir(dirname(this.storePath), { recursive: true });
      await writeFileAtomic(this.storePath, JSON.stringify(draft, null, 2));
      this.state = draft;
      return result;
    });
  }

  async read<T>(fn: (state: LocalWorkState) => T): Promise<T> {
    return this.withLock(async () => {
      const state = await this.loadLocked();
      return fn(state);
    });
  }

  mutateState<T>(fn: (draft: LocalWorkState) => T | Promise<T>): Promise<T> {
    return this.mutate(fn);
  }
}
