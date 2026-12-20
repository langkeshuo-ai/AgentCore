/**
 * 本地 CLI 会话的普通文件存储：
 *   <root>/index.json           会话索引（LocalCliSessionMeta[]）
 *   <root>/events/<id>.jsonl    每会话一条追加事件流（LocalCliEventRecord）
 *
 * 写入串行化并经临时文件 + rename 原子落盘；id 只接受 UUID，拒绝路径穿越。
 */
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type {
  LocalCliEventRecord,
  LocalCliSessionMeta,
} from "@shared/local-cli-contract";

const INDEX_VERSION = 1 as const;

interface IndexFile {
  version: typeof INDEX_VERSION;
  sessions: LocalCliSessionMeta[];
}

const sessionIdPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** 本地会话 id 必须是安全单段（UUID）：防止逃出 events 目录。 */
export function isSafeCliSessionId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id !== "." &&
    id !== ".." &&
    !id.includes("/") &&
    !id.includes("\\") &&
    !id.includes("\0") &&
    sessionIdPattern.test(id)
  );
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

function copyMeta(meta: LocalCliSessionMeta): LocalCliSessionMeta {
  return { ...meta };
}

export class LocalCliSessionStore {
  private index: LocalCliSessionMeta[] | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private eventsDirReady = false;

  constructor(private readonly rootDir: string) {}

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private indexPath(): string {
    return join(this.rootDir, "index.json");
  }

  private eventsDir(): string {
    return join(this.rootDir, "events");
  }

  private eventPath(id: string): string {
    if (!isSafeCliSessionId(id)) {
      throw new Error("Invalid local CLI session id");
    }
    return join(this.eventsDir(), `${id}.jsonl`);
  }

  private async loadIndexLocked(): Promise<LocalCliSessionMeta[]> {
    if (this.index) return this.index;
    try {
      const raw = await readFile(this.indexPath(), "utf-8");
      const parsed = JSON.parse(raw) as Partial<IndexFile>;
      if (
        parsed?.version !== INDEX_VERSION ||
        !Array.isArray(parsed.sessions)
      ) {
        throw new Error("Unsupported local CLI session index");
      }
      this.index = parsed.sessions.map(copyMeta);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.index = [];
      } else {
        throw err;
      }
    }
    return this.index;
  }

  private async saveIndexLocked(
    sessions: LocalCliSessionMeta[],
  ): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const payload: IndexFile = {
      version: INDEX_VERSION,
      sessions,
    };
    await writeFileAtomic(this.indexPath(), JSON.stringify(payload, null, 2));
    this.index = sessions.map(copyMeta);
  }

  async listSessions(): Promise<LocalCliSessionMeta[]> {
    return this.withLock(async () => {
      const sessions = await this.loadIndexLocked();
      return sessions.map(copyMeta);
    });
  }

  async getSession(id: string): Promise<LocalCliSessionMeta | null> {
    if (!isSafeCliSessionId(id)) return null;
    return this.withLock(async () => {
      const sessions = await this.loadIndexLocked();
      const found = sessions.find((s) => s.id === id);
      return found ? copyMeta(found) : null;
    });
  }

  async createSession(meta: LocalCliSessionMeta): Promise<LocalCliSessionMeta> {
    if (!isSafeCliSessionId(meta.id)) {
      throw new Error("Invalid local CLI session id");
    }
    return this.withLock(async () => {
      const sessions = await this.loadIndexLocked();
      if (sessions.some((s) => s.id === meta.id)) {
        throw new Error("Local CLI session already exists");
      }
      const next = [copyMeta(meta), ...sessions];
      await this.saveIndexLocked(next);
      return copyMeta(meta);
    });
  }

  async updateSession(
    id: string,
    patch: Partial<Omit<LocalCliSessionMeta, "id" | "createdAt">>,
  ): Promise<LocalCliSessionMeta> {
    if (!isSafeCliSessionId(id)) {
      throw new Error("Invalid local CLI session id");
    }
    return this.withLock(async () => {
      const sessions = await this.loadIndexLocked();
      const index = sessions.findIndex((s) => s.id === id);
      if (index < 0) throw new Error("Local CLI session not found");
      const updated: LocalCliSessionMeta = {
        ...sessions[index],
        ...patch,
        id: sessions[index].id,
        createdAt: sessions[index].createdAt,
      };
      const next = sessions.slice();
      next[index] = updated;
      await this.saveIndexLocked(next);
      return copyMeta(updated);
    });
  }

  async appendEvent(record: LocalCliEventRecord): Promise<void> {
    const path = this.eventPath(record.session_id);
    await this.withLock(async () => {
      if (!this.eventsDirReady) {
        await mkdir(this.eventsDir(), { recursive: true });
        this.eventsDirReady = true;
      }
      await appendFile(path, `${JSON.stringify(record)}\n`, "utf-8");
    });
  }

  /** 整体替换某会话的事件日志（对话回退截断、分叉重置序号时使用）。 */
  async replaceEvents(
    id: string,
    records: readonly LocalCliEventRecord[],
  ): Promise<void> {
    const path = this.eventPath(id);
    for (const record of records) {
      if (record.session_id !== id || !isSafeCliSessionId(record.session_id)) {
        throw new Error("Invalid local CLI event record");
      }
    }
    await this.withLock(async () => {
      if (!this.eventsDirReady) {
        await mkdir(this.eventsDir(), { recursive: true });
        this.eventsDirReady = true;
      }
      const data = records
        .map((record) => `${JSON.stringify(record)}\n`)
        .join("");
      await writeFileAtomic(path, data);
    });
  }

  /** 删除会话元数据与事件日志。 */
  async deleteSession(id: string): Promise<boolean> {
    if (!isSafeCliSessionId(id)) {
      throw new Error("Invalid local CLI session id");
    }
    const path = this.eventPath(id);
    return this.withLock(async () => {
      const sessions = await this.loadIndexLocked();
      const next = sessions.filter((s) => s.id !== id);
      if (next.length === sessions.length) return false;
      await this.saveIndexLocked(next);
      try {
        await unlink(path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      return true;
    });
  }

  async readEvents(id: string): Promise<LocalCliEventRecord[]> {
    const path = this.eventPath(id);
    let raw: string;
    try {
      raw = await readFile(path, "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const records: LocalCliEventRecord[] = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.trim()) continue;
      let parsed: LocalCliEventRecord;
      try {
        parsed = JSON.parse(line) as LocalCliEventRecord;
      } catch {
        // 末尾半行来自进程中断；忽略不完整尾行，中间损坏仍报错。
        if (
          i === lines.length - 1 ||
          !lines.slice(i + 1).some((l) => l.trim())
        ) {
          break;
        }
        throw new Error("Invalid local CLI event log");
      }
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.seq !== "number" ||
        typeof parsed.type !== "string" ||
        parsed.session_id !== id
      ) {
        throw new Error("Invalid local CLI event log");
      }
      records.push(parsed);
    }
    return records;
  }
}
