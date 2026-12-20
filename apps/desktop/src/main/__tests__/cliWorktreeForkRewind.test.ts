import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliEvent, CliTurn } from "../cli-adapters";
import { CliSessionManager, type RunTurn } from "../cli-sessions/manager";
import { permissiveMagpie } from "./magpieTestKit";

const nativeA = "33333333-3333-4333-8333-333333333333";
const nativeB = "44444444-4444-4444-8444-444444444444";

function must<T>(value: T | undefined | null, what = "value"): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${what} to be defined`);
  }
  return value;
}

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function initRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  git(["init", "--quiet"], dir);
  git(["config", "user.name", "Test"], dir);
  git(["config", "user.email", "test@local"], dir);
  await writeFile(join(dir, "README.md"), "hello\n");
  git(["add", "-A"], dir);
  git(["commit", "-qm", "init"], dir);
}

describe("本地 CLI worktree / fork / rerun / rewind", () => {
  let rootDir: string;
  let workspace: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "agentcore-cli-wt-"));
    workspace = join(rootDir, "repo");
    await initRepo(workspace);
  });

  afterEach(async () => {
    await rm(rootDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  function makeManager(
    run: RunTurn,
    overrides: Partial<ConstructorParameters<typeof CliSessionManager>[0]> = {},
  ) {
    return new CliSessionManager({
      magpie: permissiveMagpie(),
      rootDir: join(rootDir, "cli-sessions"),
      worktreeRootDir: join(rootDir, "worktrees"),
      run,
      ...overrides,
    });
  }

  function basicRun(calls: CliTurn[] = []): RunTurn {
    return (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield {
          type: "session",
          sessionId: nativeA,
        };
        yield { type: "content_delta", delta: `回复:${turn.prompt}` };
        yield { type: "done" };
      })();
  }

  it("创建会话级 worktree、绑定工作目录，一个仓库可对应多个 worktree", async () => {
    const manager = makeManager(basicRun());
    const first = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
      worktree: { enabled: true },
    });
    const second = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
      worktree: { enabled: true, branch: "feature/two" },
    });
    const wt1 = must(first.session.worktree, "worktree 1");
    const wt2 = must(second.session.worktree, "worktree 2");
    expect(wt1.branch).toMatch(/^local-cli\//);
    expect(wt2.branch).toBe("feature/two");
    expect(first.session.cwd).toBe(wt1.path);
    expect(second.session.cwd).toBe(wt2.path);
    expect(wt1.path).not.toBe(wt2.path);
    expect(wt1.baseCwd).toBe(workspace);
    expect(wt1.createdAt).toBeTruthy();
    // 两个检出目录都真实存在且来自同一仓库，独立分支。
    expect(await readFile(join(wt1.path, "README.md"), "utf-8")).toContain(
      "hello",
    );
    const list = git(["worktree", "list", "--porcelain"], workspace);
    expect(list).toContain("feature/two");
    expect(list).toContain(wt1.branch);
    const branches = git(["branch", "--list"], workspace);
    expect(branches).toContain(wt2.branch);

    // 列表/详情可查看 worktree、分支与路径。
    const listed = await manager.list();
    const row = listed.find((item) => item.session.id === first.session.id);
    expect(row?.session.worktree).toEqual(wt1);
  }, 30000);

  it("非 git 工作区与非法 worktree 参数给出清晰拒绝", async () => {
    const manager = makeManager(basicRun());
    const plain = join(rootDir, "plain");
    await mkdir(plain, { recursive: true });
    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: plain,
        worktree: { enabled: true },
      }),
    ).rejects.toThrow(/不是 Git 仓库/);

    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        worktree: { enabled: true, branch: "bad..branch" },
      }),
    ).rejects.toThrow(/分支名不合法/);
    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        worktree: { enabled: true, path: "relative/path" },
      }),
    ).rejects.toThrow(/绝对路径/);
    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        worktree: { enabled: true, path: parse(workspace).root },
      }),
    ).rejects.toThrow(/磁盘根目录/);
    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        worktree: { enabled: true, path: homedir() },
      }),
    ).rejects.toThrow(/用户主目录/);
    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        worktree: { enabled: true, path: join(rootDir, "worktrees") },
      }),
    ).resolves.toBeDefined();
    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        worktree: { enabled: true, path: join(rootDir, "worktrees") },
      }),
    ).rejects.toThrow(/目录已存在/);
    // 分支已存在拒绝。
    const existing = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
      worktree: { enabled: true, branch: "dup-branch" },
    });
    expect(existing.session.worktree?.branch).toBe("dup-branch");
    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        worktree: { enabled: true, branch: "dup-branch" },
      }),
    ).rejects.toThrow(/分支已存在/);

    await expect(
      manager.create({
        agent: "claude",
        model: "test/model",
        cwd: workspace,
        // @ts-expect-error 非法入参
        worktree: { enabled: "yes" },
      }),
    ).rejects.toThrow(/Invalid worktree/);
  }, 30000);

  it("删除 worktree：有未提交改动或运行中拒绝；无改动可删除并回退 cwd", async () => {
    let release: (() => void) | null = null;
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        yield { type: "session", sessionId: nativeA };
        if (turn.prompt === "slow") {
          await new Promise<void>((resolve) => {
            release = resolve;
            turn.signal?.addEventListener("abort", () => resolve(), {
              once: true,
            });
          });
        }
        yield { type: "done" };
      })();
    const manager = makeManager(run);
    const created = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
      worktree: { enabled: true },
    });
    const id = created.session.id;
    const wt = must(created.session.worktree);
    await writeFile(join(wt.path, "dirty.txt"), "user change\n");
    await expect(manager.deleteWorktree(id)).rejects.toThrow(/未提交改动/);
    await expect(
      manager.deleteSession(id, { deleteWorktree: true }),
    ).rejects.toThrow(/未提交改动/);
    // 失败后会话与 worktree 都保留。
    expect((await manager.detail(id)).session.worktree?.path).toBe(wt.path);

    // 运行中拒绝删除。
    await rm(join(wt.path, "dirty.txt"));
    await manager.send(id, "slow");
    for (let i = 0; i < 200 && !release; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(release).not.toBeNull();
    // 运行中拒绝删除 worktree / 删除会话。
    await expect(manager.deleteWorktree(id)).rejects.toThrow(/会话正在运行/);
    await expect(
      manager.deleteSession(id, { deleteWorktree: true }),
    ).rejects.toThrow(/会话正在运行/);
    expect(manager.stop(id)).toBe(true);
    await manager.idle(id);
    expect(manager.stop(id)).toBe(false);

    const removed = await manager.deleteWorktree(id);
    expect(removed.removedPath).toBe(wt.path);
    expect(removed.branch).toBe(wt.branch);
    expect(removed.cwd).toBe(workspace);
    const detail = await manager.detail(id);
    expect(detail.session.worktree).toBeUndefined();
    expect(detail.session.cwd).toBe(workspace);
    expect(git(["worktree", "list"], workspace)).not.toContain(wt.branch);

    // 删除会话时不再有 worktree；普通会话删除。
    const deleted = await manager.deleteSession(id);
    expect(deleted.worktreeRemoved).toBe(false);
    await expect(manager.detail(id)).rejects.toThrow(/not found/);
    await expect(manager.deleteSession("not-a-uuid")).rejects.toThrow(
      /Invalid sessionId/,
    );
    if (release) (release as () => void)();
  }, 30000);

  it("删除会话可选择同时删除 worktree", async () => {
    const manager = makeManager(basicRun());
    const created = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
      worktree: { enabled: true },
    });
    const wt = must(created.session.worktree);
    const result = await manager.deleteSession(created.session.id, {
      deleteWorktree: true,
    });
    expect(result.worktreeRemoved).toBe(true);
    expect(result.worktreePath).toBe(wt.path);
    expect(git(["worktree", "list"], workspace)).not.toContain(wt.branch);
    await expect(manager.detail(created.session.id)).rejects.toThrow(
      /not found/,
    );
  }, 30000);

  it("fork 任意回复：继承历史、原会话不受影响、新会话可独立续聊（重建降级）", async () => {
    const calls: CliTurn[] = [];
    let nextNative = nativeA;
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield { type: "session", sessionId: nextNative };
        yield { type: "content_delta", delta: `答复:${turn.prompt}` };
        yield { type: "done" };
      })();
    const manager = makeManager(run);
    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "m-1",
      effort: "high",
    });
    const id = created.session.id;
    await manager.send(id, "第一问");
    await manager.idle(id);
    await manager.send(id, "第二问");
    await manager.idle(id);
    const original = await manager.detail(id);
    const [turn1, turn2] = original.events
      .filter((event) => event.type === "message_start")
      .map((event) => event.turn_id);
    expect(turn2).toBeDefined();

    const fork = await manager.forkSession(id, turn1);
    expect(fork.mode).toBe("reconstructed");
    expect(fork.note).toContain("降级");
    const newId = fork.session.session.id;
    expect(newId).not.toBe(id);
    expect(fork.session.session).toMatchObject({
      parentSessionId: id,
      forkedFromTurnId: turn1,
      forkMode: "reconstructed",
      model: "m-1",
      effort: "high",
      turnCount: 1,
      lastStatus: "completed",
    });
    const inherited = await manager.detail(newId);
    expect(inherited.events.every((event) => event.session_id === newId)).toBe(
      true,
    );
    expect(inherited.events.map((event) => event.seq)).toEqual(
      inherited.events.map((_, index) => index + 1),
    );
    expect(
      inherited.events.filter((event) => event.type === "message_start"),
    ).toHaveLength(1);
    // 原会话不变。
    expect((await manager.detail(id)).events).toEqual(original.events);

    // fork 出的新会话独立续聊，使用新的原生会话 ID 并注入历史上下文。
    nextNative = nativeB;
    await manager.send(newId, "分叉后的新问题");
    await manager.idle(newId);
    const forkCall = must(calls.at(-1));
    expect(forkCall.sessionId).toBeUndefined();
    expect(forkCall.prompt).toContain("第一问");
    expect(forkCall.prompt).toContain("答复:第一问");
    expect(forkCall.prompt).toContain("分叉后的新问题");
    expect(forkCall.model).toBe("m-1");
    expect(forkCall.effort).toBe("high");
    const after = await manager.detail(newId);
    expect(after.session.nativeSessionId).toBe(nativeB);
    expect(after.session.rebuildContext).toBe(false);
    expect(after.session.turnCount).toBe(2);
    expect((await manager.detail(id)).session.nativeSessionId).toBe(nativeA);
  }, 30000);

  it("最后一轮 fork 走 CLI 原生 fork 标记，首轮发送传来新会话 ID", async () => {
    const calls: CliTurn[] = [];
    let nextNative = nativeA;
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        const sessionId = turn.forkSession ? nativeB : nextNative;
        yield { type: "session", sessionId };
        yield { type: "content_delta", delta: "ok" };
        yield { type: "done" };
      })();
    const manager = makeManager(run);
    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const id = created.session.id;
    await manager.send(id, "只有一问");
    await manager.idle(id);
    const turn1 = must(
      (await manager.detail(id)).events.find(
        (event) => event.type === "message_start",
      ),
    ).turn_id;

    const fork = await manager.forkSession(id, turn1);
    expect(fork.mode).toBe("native");
    expect(fork.session.session.nativeForkFrom).toBe(nativeA);
    expect(fork.session.session.nativeSessionId).toBeUndefined();
    const newId = fork.session.session.id;

    await manager.send(newId, "接续");
    await manager.idle(newId);
    const forkCall = must(calls.at(-1));
    expect(forkCall).toMatchObject({
      sessionId: nativeA,
      forkSession: true,
      prompt: "接续",
    });
    const after = await manager.detail(newId);
    expect(after.session.nativeSessionId).toBe(nativeB);
    expect(after.session.nativeForkFrom).toBeUndefined();
    // 原会话仍绑定自己的原生会话。
    expect((await manager.detail(id)).session.nativeSessionId).toBe(nativeA);
    nextNative = nativeA;

    // 非法入参。
    await expect(
      manager.forkSession(id, "00000000-0000-4000-8000-000000000000"),
    ).rejects.toThrow(/未找到指定轮次/);
    await expect(manager.forkSession(id, "bad-turn")).rejects.toThrow(
      /Invalid turnId/,
    );
    await expect(manager.forkSession("bad", turn1)).rejects.toThrow(
      /Invalid sessionId/,
    );
  }, 30000);

  it("rerun 从指定轮次按原 agent / model / effort 重跑 prompt，原会话不变", async () => {
    const calls: CliTurn[] = [];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield { type: "session", sessionId: turn.sessionId ?? nativeA };
        yield { type: "content_delta", delta: `重跑:${turn.prompt}` };
        yield { type: "done" };
      })();
    const manager = makeManager(run);
    const created = await manager.create({
      agent: "codex",
      cwd: workspace,
      model: "m-2",
      effort: "medium",
    });
    const id = created.session.id;
    await manager.send(id, "第一问");
    await manager.idle(id);
    await manager.send(id, "第二问");
    await manager.idle(id);
    const originalEvents = (await manager.detail(id)).events;
    const turnIds = originalEvents
      .filter((event) => event.type === "message_start")
      .map((event) => event.turn_id);

    const rerun = await manager.rerunTurn(id, turnIds[1]);
    await manager.idle(rerun.session.session.id);
    expect(rerun.sourceTurnId).toBe(turnIds[1]);
    expect(rerun.session.session).toMatchObject({
      agent: "codex",
      model: "m-2",
      effort: "medium",
      parentSessionId: id,
      rerunOfTurnId: turnIds[1],
      forkMode: "reconstructed",
    });
    const newId = rerun.session.session.id;
    expect(newId).not.toBe(id);
    const newDetail = await manager.detail(newId);
    const starts = newDetail.events.filter(
      (event) => event.type === "message_start",
    );
    expect(starts.map((event) => event.payload.content)).toEqual([
      "第一问",
      "第二问",
    ]);
    const rerunCall = must(calls.at(-1));
    expect(rerunCall).toMatchObject({
      cwd: workspace,
      model: "m-2",
      effort: "medium",
    });
    expect(rerunCall.prompt).toContain("第一问");
    expect(rerunCall.prompt).toContain("第二问");
    // 原会话事件不变。
    expect((await manager.detail(id)).events).toEqual(originalEvents);

    await expect(manager.rerunTurn("bad", turnIds[0])).rejects.toThrow(
      /Invalid sessionId/,
    );
    await expect(manager.rerunTurn(id, "bad")).rejects.toThrow(
      /Invalid turnId/,
    );
  }, 30000);

  it("rewind 只恢复对话：截断原会话记录、解除原生绑定并重建上下文", async () => {
    const calls: CliTurn[] = [];
    const sequence = [nativeA, nativeA, nativeA, nativeB];
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        calls.push(turn);
        yield { type: "session", sessionId: sequence.shift() ?? nativeB };
        yield { type: "content_delta", delta: `答复:${turn.prompt}` };
        yield { type: "done" };
      })();
    const manager = makeManager(run);
    const created = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    const id = created.session.id;
    for (const prompt of ["一", "二", "三"]) {
      await manager.send(id, prompt);
      await manager.idle(id);
    }
    const turnIds = (await manager.detail(id)).events
      .filter((event) => event.type === "message_start")
      .map((event) => event.turn_id);

    const rewound = await manager.rewindSession(id, turnIds[0], "conversation");
    expect(rewound.conversationRewound).toBe(true);
    expect(rewound.codeRewound).toBe(false);
    expect(rewound.removedTurns).toBe(2);
    expect(rewound.backupRef).toBeUndefined();
    const detail = await manager.detail(id);
    expect(detail.session.id).toBe(id);
    expect(detail.session.turnCount).toBe(1);
    expect(detail.session.nativeSessionId).toBeUndefined();
    expect(detail.session.rebuildContext).toBe(true);
    const starts = detail.events.filter(
      (event) => event.type === "message_start",
    );
    expect(starts.map((event) => event.payload.content)).toEqual(["一"]);
    expect(detail.events.map((event) => event.seq)).toEqual(
      detail.events.map((_, index) => index + 1),
    );

    // 下一轮以文本上下文重建并绑定新的原生会话。
    await manager.send(id, "新问题");
    await manager.idle(id);
    const call = must(calls.at(-1));
    expect(call.sessionId).toBeUndefined();
    expect(call.prompt).toContain("答复:一");
    expect(call.prompt).toContain("新问题");
    const after = await manager.detail(id);
    expect(after.session.nativeSessionId).toBe(nativeB);
    expect(after.session.rebuildContext).toBe(false);
    expect(after.events.map((event) => event.seq)).toEqual(
      after.events.map((_, index) => index + 1),
    );

    // 回退到已是末尾的回复不截断。
    const latest = after.events
      .filter((event) => event.type === "message_start")
      .map((event) => event.turn_id)[1];
    const noop = await manager.rewindSession(id, latest, "conversation");
    expect(noop.conversationRewound).toBe(false);
    expect(noop.removedTurns).toBe(0);
    expect((await manager.detail(id)).events).toEqual(after.events);
  }, 30000);

  it("rewind 代码：恢复受管 worktree 快照并备份当前未提交改动；不支持时安全拒绝", async () => {
    const run: RunTurn = (_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        yield { type: "session", sessionId: nativeA };
        const content = turn.prompt.includes("二")
          ? "version-2\n"
          : "version-1\n";
        await writeFile(join(turn.cwd, "code.txt"), content);
        yield { type: "content_delta", delta: "done" };
        yield { type: "done" };
      })();
    const manager = makeManager(run);
    const created = await manager.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
      worktree: { enabled: true },
    });
    const id = created.session.id;
    const wt = must(created.session.worktree);
    await manager.send(id, "第一轮");
    await manager.idle(id);
    await manager.send(id, "第二轮");
    await manager.idle(id);
    const detail = await manager.detail(id);
    const turnIds = detail.events
      .filter((event) => event.type === "message_start")
      .map((event) => event.turn_id);
    expect(detail.session.snapshots?.map((s) => s.turnId)).toEqual(turnIds);
    expect(
      (await readFile(join(wt.path, "code.txt"), "utf-8")).replace(
        /\r\n/g,
        "\n",
      ),
    ).toBe("version-2\n");
    // 用户未提交改动与未跟踪文件。
    await writeFile(join(wt.path, "code.txt"), "user-uncommitted\n");
    await writeFile(join(wt.path, "user-note.txt"), "keep me\n");

    const rewound = await manager.rewindSession(id, turnIds[0], "code");
    expect(rewound.codeRewound).toBe(true);
    expect(rewound.conversationRewound).toBe(false);
    expect(rewound.backupRef).toBeTruthy();
    // 对话记录未变。
    expect((await manager.detail(id)).events).toEqual(detail.events);
    // 代码恢复到第一轮快照；用户改动被备份到 ref。
    expect(
      (await readFile(join(wt.path, "code.txt"), "utf-8")).replace(
        /\r\n/g,
        "\n",
      ),
    ).toBe("version-1\n");
    await expect(
      readFile(join(wt.path, "user-note.txt"), "utf-8"),
    ).rejects.toThrow();
    const backupShow = git(
      ["show", `${rewound.backupRef}:user-note.txt`],
      workspace,
    );
    expect(backupShow).toBe("keep me");
    expect(git(["show", `${rewound.backupRef}:code.txt`], workspace)).toBe(
      "user-uncommitted",
    );

    // 两者：回退对话到第一轮并恢复代码。
    await writeFile(join(wt.path, "code.txt"), "version-3\n");
    await manager.send(id, "第三轮");
    await manager.idle(id);
    const third = (await manager.detail(id)).events
      .filter((event) => event.type === "message_start")
      .map((event) => event.turn_id)[2];
    expect(third).toBeDefined();
    const both = await manager.rewindSession(id, turnIds[0], "both");
    expect(both.conversationRewound).toBe(true);
    expect(both.codeRewound).toBe(true);
    expect(both.removedTurns).toBe(2);
    const afterBoth = await manager.detail(id);
    expect(afterBoth.session.turnCount).toBe(1);
    expect(afterBoth.session.snapshots?.map((s) => s.turnId)).toEqual([
      turnIds[0],
    ]);
    expect(
      (await readFile(join(wt.path, "code.txt"), "utf-8")).replace(
        /\r\n/g,
        "\n",
      ),
    ).toBe("version-1\n");

    // 安全拒绝：非 worktree 会话、缺失快照、非法 scope / turnId。
    const plain = await manager.create({
      agent: "claude",
      cwd: workspace,
      model: "test/model",
    });
    await manager.send(plain.session.id, "无 worktree");
    await manager.idle(plain.session.id);
    const plainTurn = must(
      (await manager.detail(plain.session.id)).events.find(
        (event) => event.type === "message_start",
      ),
    ).turn_id;
    await expect(
      manager.rewindSession(plain.session.id, plainTurn, "code"),
    ).rejects.toThrow(/没有受管 worktree/);
    await expect(
      manager.rewindSession(plain.session.id, plainTurn, "both"),
    ).rejects.toThrow(/没有受管 worktree/);
    // 对话回退在非 worktree 会话可用。
    await expect(
      manager.rewindSession(plain.session.id, plainTurn, "conversation"),
    ).resolves.toMatchObject({ conversationRewound: false });
    await expect(
      manager.rewindSession(id, turnIds[0], "invalid" as never),
    ).rejects.toThrow(/Invalid rewind scope/);
    await expect(
      manager.rewindSession(id, "bad-turn", "conversation"),
    ).rejects.toThrow(/Invalid turnId/);
    await expect(
      manager.rewindSession(id, "00000000-0000-4000-8000-000000000000", "code"),
    ).rejects.toThrow(/未找到指定轮次/);
    // 运行中拒绝回退。
    let release: (() => void) | null = null;
    const blocking = makeManager((_agent, turn) =>
      (async function* (): AsyncGenerator<CliEvent> {
        yield { type: "session", sessionId: nativeA };
        await new Promise<void>((resolve) => {
          release = resolve;
          turn.signal?.addEventListener("abort", () => resolve(), {
            once: true,
          });
        });
        yield { type: "done" };
      })(),
    );
    const running = await blocking.create({
      agent: "claude",
      model: "test/model",
      cwd: workspace,
      worktree: { enabled: true },
    });
    await blocking.send(running.session.id, "long");
    for (let i = 0; i < 200 && !release; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(release).not.toBeNull();
    await expect(
      blocking.rewindSession(running.session.id, turnIds[0], "conversation"),
    ).rejects.toThrow(/会话正在运行/);
    expect(blocking.stop(running.session.id)).toBe(true);
    await blocking.idle(running.session.id);
    if (release) (release as () => void)();
  }, 60000);

  it("能力报告标注 fork 原生支持与 rewind 语义", () => {
    const manager = makeManager(basicRun());
    const report = manager.capabilities();
    expect(report.forking).toMatchObject({
      supported: true,
      nativeByAgent: { claude: true, codex: true },
    });
    expect(report.forking.fallback).toContain("降级");
    expect(report.rewinding).toMatchObject({
      conversation: true,
      code: true,
    });
    expect(report.rewinding.note).toContain("worktree");
    expect(report.agents.claude.fork).toBe(true);
    expect(report.agents.claude.rewind).toBe(false);
  }, 30000);
});
