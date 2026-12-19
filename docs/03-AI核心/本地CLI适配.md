---
status: reference
code: apps/desktop/src/main/cli-adapters/, apps/desktop/src/main/cli-sessions/, apps/desktop/src/renderer/pages/local-cli/
related:
  - docs/03-AI核心/运行时总览.md
  - docs/03-AI核心/SSE事件与录制回放.md
---

# 本地 CLI 适配

主循环归属为「说、看、收」。从命令行或桌面端发起一轮，观察事件，停止或用原生会话 ID 继续。桌面端入口为 `#/local-cli`（侧栏「本地 CLI」/ 命令面板），仅在 Electron 桌面暴露，直接驱动本机 Claude Code / Codex。

## 在仓库根目录复现

需要 Git、Node 22.17+、pnpm、桌面依赖和可从 PATH 找到的两个 CLI。Windows 下支持 PATH 上的原生 exe 和本次验证的 npm 全局安装布局。验证脚本会在系统临时目录留下一个独立的 `cli-smoke-*` 目录，包含测试 Git 目录和隔离的 CLI 会话。

```sh
claude --version
codex --version
pnpm -C apps/desktop exec tsx scripts/verify-cli-adapters.ts
pnpm -C apps/desktop exec vitest run src/main/__tests__/cliAdapters.test.ts
pnpm -C apps/desktop typecheck
pnpm conformance
```

2026-12-18 在 Windows 实测 Claude Code 2.1.352 和 codex-cli 0.178.0。两个 CLI 都由适配器启动。默认测试用 127.0.0.1 上的 SSE 服务提供固定格式回复，CLI 自己维护历史。第一轮输入随机口令，第二轮收到 session 后中断，第三轮只问口令。服务只从第三轮请求的对话中提取口令，缺失就返回 `NO_HISTORY`。以下为一次运行的摘要，退出码 0。提示词经 stdin 传入，UUID 每次不同。

```text
claude -p --verbose --output-format stream-json --include-partial-messages
  session → content_delta → usage → done   claude OK
claude -p --verbose --output-format stream-json --include-partial-messages --resume 2bf1a7a2-8b6c-4ef8-a67c-48206c20874b
  session → stopped
  同一命令再次运行 → session → content_delta → usage → done   claude history matched
codex exec --json --sandbox read-only -
  session → content_delta → usage → done   codex OK
codex exec --json --sandbox read-only resume 01a289de-7679-7bf3-9b3b-bcd2a7e36c23 -
  session → stopped
  同一命令再次运行 → session → content_delta → usage → done   codex history matched
```

真实模型验证于 2026-12-19 获授权执行。以下命令使用本机 CLI 的原生配置，可能向模型服务发送内容并计费。仅在获准后执行。`--live` 分别跑首轮和续聊，跳过中断轮；`--model=<id>` 可显式覆盖原生配置中的默认模型。自行提问时 `local-agent.ts` 使用调用进程的当前工作区和原生工具权限，标准输出是逐行 JSON。续聊请在同一工作区使用同一 CLI，并把首帧返回的 UUID 作为第二个参数。

```sh
pnpm -C apps/desktop exec tsx scripts/verify-cli-adapters.ts --live --model=691/deepseek/deepseek-v4.1-flash-1214-free
printf '只回复 OK' | apps/desktop/node_modules/.bin/tsx apps/desktop/scripts/local-agent.ts claude --model=691/deepseek/deepseek-v4.1-flash-1214-free
printf '只回复 OK' | apps/desktop/node_modules/.bin/tsx apps/desktop/scripts/local-agent.ts codex --model=691/deepseek/deepseek-v4.1-flash-1214-free
```

### 真实模型实测结论

本机两个 CLI 的原生配置都指向 `127.0.0.1:3425` 的本机网关，但默认模型均失败：

- Claude Code 默认 `9/glm-5.3-flash` 已不在网关模型列表中，返回 `result.is_error`（`unrecognized_model`）。
- Codex 默认 `33/gpt-6.3-astra` 返回 HTTP 401（无效令牌，`turn.failed`）。

显式传 `--model 691/deepseek/deepseek-v4.1-flash-1214-free` / `-m 691/deepseek/deepseek-v4.1-flash-1214-free` 后，两家 CLI 都用真实模型跑通首轮与续聊。摘要（退出码 0）：

```text
live claude ... --model 691/deepseek/deepseek-v4.1-flash-1214-free
  session → content_delta → usage → done   claude OK 32641ms adc08292-ca1d-4356-913a-49d97bfbd293
live claude ... --model 691/deepseek/deepseek-v4.1-flash-1214-free --resume adc08292-...
  session → content_delta → content_delta → usage → done   claude history matched 74490ms
live codex exec --json --sandbox read-only -m 691/deepseek/deepseek-v4.1-flash-1214-free -
  session → content_delta → usage → done   codex OK 14573ms 01a28a73-c5b7-7b63-b410-4b7b93f4d5fe
live codex exec --json --sandbox read-only resume -m 691/deepseek/deepseek-v4.1-flash-1214-free 01a28a73-... -
  session → content_delta → usage → done   codex history matched 34762ms
```

## 能力矩阵

表中支持指本次单轮接口可用。首轮、停止与恢复用真实 CLI 加回环服务验证，首轮与续聊另经真实模型验证。其余能力按当前接口和 `claude --help`、`codex exec --help`、`codex exec resume --help`、`codex exec fork --help` 核对，未对未开放能力做端到端试验。

| 能力 | Claude Code | Codex | 使用边界或替代方法 |
|---|---|---|---|
| 流式输出 | 支持，文本增量 | 支持，按完成的消息交付正文 | Codex 的事件流不保证逐 token 输出 |
| 停止 | 支持 | 支持 | `AbortSignal` 结束进程树。保留已落盘历史，不承诺恢复半条消息或撤销文件修改 |
| resume | 支持，`--resume UUID` | 支持，`exec … resume UUID -` | 拒绝 `--last`、非 UUID 和返回 ID 不一致的会话；续聊可同时传 `model` 保持一致 |
| steer | 未开放 | 未开放 | 排到下一轮，或停止后明确续聊 |
| interact | 未开放 | 未开放 | 当前输入只写一次。需要审批时回原生客户端处理，不自动放行 |
| fork | 未开放，CLI 有 `--fork-session` | 未开放，CLI 有 `exec fork` | 尚未验证指定回复处分叉。可在原生 CLI 操作，或开新会话并附摘要 |
| rewind | 未开放 | 未开放 | 在末尾重新提问，代码恢复另行处理 |
| importHistory | 未开放 | 未开放 | 可按已知 ID 续聊，未实现历史扫描、导入或复制 |
| contextBreakdown | 未开放 | 未开放 | 仅显示原生 usage 的输入和输出计数，不推算组成 |

## 宿主边界与接入方案

- `apps/server/agentcore/runtime/runs/wave.py` 的 WaveScheduler 负责 DAG，`runs/session.py` 的 RunSession 是 worker 现场。CLI 自己有工具循环和原生历史。将其留在桌面主进程，避免服务端替本机启动程序。工作台按工作区、CLI、原生 UUID 绑定本地会话，由宿主串行消费同一会话的轮次（见下节「会话内核与桌面接入」）。
- `cli-adapters/protocol.ts` 声明 `CliAdapter`、能力位、每轮独立解码器。`index.ts` 的 `runCli(agent, {cwd, prompt, sessionId?, model?, signal?})` 返回 `AsyncGenerator<CliEvent>`。`model` 可选，显式映射为 Claude `--model`、Codex `-m`；不接受空白或控制字符。`command` 和 `env` 只供可信宿主覆写，不能直接来自渲染进程。主机负责选定受信工作区、授权、超时和终止。默认按白名单传环境变量，不自动换账号或改走平台。缺少原生程序时检查 PATH。配置依赖额外环境变量时由可信宿主明确提供。
- 正文和工具帧复用 `packages/contract-types` 的 payload 形状。桌面主进程把这些帧映射至已有事件形状，补齐会话、轮次、序号和时间，先追加落 JSONL，再经 `LocalCliEventSink` 广播到所有窗口。连接断开只移除订阅，不能直接关闭拥有进程的迭代器。未改公共 SSE 协议、服务端路由或云端聊天 UI。
- `runtime/interaction.py` 的 InteractionRequest 表示需要回答的挂起请求。工具帧仅用于观察，不重新执行 CLI 工具，不把普通文本当作审批。本轮保留工具名称和调用 ID，省略原始参数、结果、stderr 和推理内容。原生 CLI 的 hook 和权限仍由用户配置决定。`interact` 尚未开放：能力报告与桌面页面明确提示去原生客户端处理审批，工作台不会自动放行工具调用。

## 单轮事件契约

| type | 字段与消费方式 |
|---|---|
| `session` | `sessionId` 为原生 UUID，下一轮明确传回 |
| `content_delta` | 追加 `delta`。Claude 已发增量时忽略重复的完整正文和 result 副本 |
| `tool_use_start` / `tool_use_end` | `tool_call_id`、`tool_name`，开始带空 `arguments`，结束带空 `result` 和 `status`。当前识别 Claude tool_use/tool_result 和 Codex command_execution/mcp_tool_call |
| `usage` | 可选 `input_tokens`、`output_tokens`，由 CLI 上报 |
| `done` | 收到会话 ID、原生成功帧且进程退出码为 0 |
| `stopped` | 用户中断或调用方超时。CLI 入口退出码 130 |
| `error` | `code` 为 spawn、protocol、turn、exit 或 incomplete。检查程序路径、协议版本、原生账号状态或退出码。不要自动重发可能执行过工具的请求 |

## 会话内核与桌面接入（2026-12-19）

### 边界与文件

- 共享契约：`apps/desktop/src/shared/local-cli-contract.ts`（IPC 通道、会话元数据、事件记录、能力报告与 `interact` 降级文案）。
- 主进程内核：`apps/desktop/src/main/cli-sessions/store.ts`（普通文件持久化）与 `manager.ts`（会话列表/新建/详情/发送/停止、每会话串行队列、事件映射与分发）。
- 主进程 IPC：`apps/desktop/src/main/local-cli-service.ts` 注册 6 个 `localCli:*` 通道并把事件广播到所有窗口；工作区在主进程再次校验，必须是已授权本地根目录及其子目录，且不能是磁盘根或用户主目录。
- preload 暴露 `window.localCliApi`；渲染层 `lib/localCliView.ts` 折叠事件，`pages/local-cli/LocalCliPage.tsx` 提供 `#/local-cli` 桌面页面（会话列表、新建、流式显示、工具行、停止、续聊、`interact` 提示）。
- 入口仅在桌面端出现（侧栏「本地 CLI」与命令面板），浏览器 / 手机端无本机 CLI 进程。

### 存储与事件映射

每个 profile 的本地会话保存在 `<userData>/cli-sessions/`：

- `index.json`：`{ version: 1, sessions: LocalCliSessionMeta[] }`，原子写（tmp + rename）。`nativeSessionId` 为首轮 CLI 报告的原生 UUID；标题取首轮提示词归一化后的前 48 字。
- `events/<sessionId>.jsonl`：每行一条事件记录，即 SSE 形状 `{ type, payload }` 外加 `{ seq, session_id, turn_id, timestamp }`。`seq` 在会话内从 1 连续递增；读取时容忍末尾不完整行，中间损坏抛错；session id 按 UUID 校验，防路径穿越。

映射规则：

| CLI 事件 | 落盘记录 / 处理 |
|---|---|
| `session` | 首轮写回 `session.nativeSessionId`，不单独落事件；后续轮次传回 `--resume UUID` / `exec resume UUID` |
| `content_delta` / `tool_use_start` / `tool_use_end` | 映射为同名事件，payload 复用 `@agentcore/contract-types` |
| `usage` | 累积进本轮 `message_end.payload.usage`，缺失的 `reasoning_tokens` / cache 字段补 0 |
| `done` / `stopped` | `message_end`：`finish_reason` 为 `end_turn` / `cancelled`，`outcome` 为 `ok` / `partial`，终态 `completed` / `stopped` |
| `error` | 先落一条中文 `error` 记录（`code` 保留 spawn/protocol/turn/exit/incomplete），再落 `message_end`：`finish_reason: "error"`、`outcome: "error"`，终态 `failed` |

每轮开始时落 `message_start`（带用户提示 `content` 与 `user_message_id`）。`send` 立即返回 `turnId`，同一会话的轮次由 Promise 链在宿主串行消费；`stop` 中止当前轮次的 `AbortController`；迭代器异常不吞，转为 `error` + `message_end` 后收尾。事件先写 JSONL 再经 `LocalCliEventSink` 广播，因此刷新或关闭窗口后可凭 JSONL 回看，且不会误杀主进程持有的轮次。

### 降级与边界

- `interact` 仍未开放：`capabilities()` 返回 `agents.{claude,codex}.interact=false` 与 `interaction.fallback` 文案，桌面页面显示该提示（`data-testid="local-cli-interact-fallback"`）；需要审批时去原生客户端，工作台不自动放行。
- `steer`、`fork`、`rewind`、`importHistory`、`contextBreakdown` 仍按能力矩阵的替代做法处理，本阶段未实现。
- 输入约束：提示词非空且不超过 32,000 字符；`model` 仅允许 1–200 个可打印 ASCII 非空白字符。

### 验证

最小可运行脚本（默认回环模型服务，不调用真实模型；`--live` 会向模型发送内容并可能计费，仅在获准后执行）：

```sh
pnpm -C apps/desktop exec tsx scripts/verify-cli-sessions.ts
pnpm -C apps/desktop exec tsx scripts/verify-cli-sessions.ts --live --model=691/deepseek/deepseek-v4.1-flash-1214-free
```

2026-12-19 回环实测（退出码 0）：Claude Code 与 Codex 各完成新建、首轮、续聊两轮，事件数 6、`seq` 连续，JSONL 与 `detail` 返回一致，`resumed: true`。

桌面端真实 UI 实测脚本（Playwright 启动 `out/main/index.js`，一次性 profile；外部网络被拦截后经预置 `local-store` 缓存进入离线壳；真实 CLI 调用模型）：

```sh
pnpm -C apps/desktop build
node apps/desktop/scripts/verify-local-cli-desktop.mjs --agent=both --stop \
  --model=691/deepseek/deepseek-v4.1-flash-1214-free
```

若当前 shell 导出了 `ELECTRON_RUN_AS_NODE=1`（某些宿主的工具环境会这样），需先在子 shell 里 `unset ELECTRON_RUN_AS_NODE` 再运行；脚本自身也会从 Electron 启动环境中移除该变量。2026-12-19 实测输出（退出码 0）：

```text
STEP desktop shell ready {"localCli":true,"fs":true,"hash":"#/local-cli"}
STEP create claude session
STEP claude first live turn
STEP claude first turn -> 已完成 (本地 CLI 会话已连通。)
STEP claude second live turn (resume)
STEP claude second turn -> 已完成 (本地 CLI 会话已连通。)
PASS claude desktop session 8b220c1a-e2fc-425d-a3e8-76279ef4bea7 native=38d1cb69-6c10-4397-8340-76ae412d7037 records=8
STEP create codex session
STEP codex first live turn
STEP codex first turn -> 已完成 (本地 CLI 会话已连通。)
STEP codex second live turn (resume)
STEP codex second turn -> 已完成 (本地 CLI 会话已连通。)
PASS codex desktop session 3e6eb54e-6adf-4a3b-bf6b-ca79bb615a5c native=01a28c59-7345-7940-8fce-e7c582dded5b records=6
STEP stop check (claude)
STEP stop check status -> 已停止
PASS stop desktop session 29e8549e-eb33-475c-bb57-245bb2e23ade
LOCAL_CLI_DESKTOP_PASS sessions=2 stop=true
EVIDENCE C:\Users\C\AppData\Local\Temp\agentcore-local-cli-desktop-evidence-final\result.json
```

同次运行 `result.json`：`passed: true`、`page_errors: []`；两个会话各自的 JSONL `seq` 连续（8 条 / 6 条），`message_start` 与 `message_end` 各 2 条且均为 `end_turn`；截图保存为证据目录下的 `desktop-claude.png` / `desktop-codex.png`。

相关单测与门禁：

```sh
pnpm -C apps/desktop exec vitest run \
  src/main/__tests__/cliSessions.test.ts \
  src/main/__tests__/localCliService.test.ts \
  src/renderer/lib/__tests__/localCliView.test.ts \
  src/renderer/pages/local-cli/__tests__/LocalCliPage.test.tsx
pnpm -C apps/desktop typecheck
pnpm -C apps/desktop lint
pnpm conformance
```

无新增依赖。复用仓库 `proc-tree.ts`、Node 子进程及 readline、tsx 和 Vitest。本机 npm 包 `@anthropic-ai/claude-code` 和 `@openai/codex` 的说明指向 [Claude Code](https://github.com/anthropics/claude-code) 和 [Codex](https://github.com/openai/codex)。
