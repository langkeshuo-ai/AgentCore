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

表中支持指本次单轮接口可用。首轮、停止与恢复用真实 CLI 加回环服务验证，首轮与续聊另经真实模型验证；fork 于 2026-12-20 用真实 CLI 加回环模型服务实测两家原生 fork（均返回新的独立会话 ID），rewind 由宿主层实现并如实标注原生不支持。其余能力按当前接口和 `claude --help`、`codex exec --help`、`codex exec resume --help`、`codex exec fork --help` 核对。

| 能力 | Claude Code | Codex | 使用边界或替代方法 |
|---|---|---|---|
| 流式输出 | 支持，文本增量 | 支持，按完成的消息交付正文 | Codex 的事件流不保证逐 token 输出 |
| 停止 | 支持 | 支持 | `AbortSignal` 结束进程树。保留已落盘历史，不承诺恢复半条消息或撤销文件修改 |
| resume | 支持，`--resume UUID` | 支持，`exec … resume UUID -` | 拒绝 `--last`、非 UUID 和返回 ID 不一致的会话；续聊可同时传 `model` 保持一致 |
| steer | 未开放（2026-12-20 实测见下） | 未开放（2026-12-20 实测见下） | 轮次运行中追加的消息进入该会话待发队列，上一轮结束后按顺序发出；界面显示 steer 降级提示 |
| interact | 未开放 | 未开放 | 当前输入只写一次。需要审批时回原生客户端处理，不自动放行 |
| fork | 原生 fork 支持（2026-12-20 实测：`--resume <id> --fork-session` 返回新会话 UUID）；任意历史轮次不支持 | 原生 fork 支持（2026-12-20 实测：`codex exec fork --json <id> -` 返回新 thread ID）；任意历史轮次不支持 | 最后一轮回复处分叉走原生 fork 并在下一轮生成独立原生会话；任意更早轮次由本地事件记录重建新会话并标注降级（下一轮把已有对话作为文本上下文注入） |
| rewind | 原生不支持 | 原生不支持 | 宿主替代：对话回退截断原会话本地记录并解除原生绑定（下一轮以文本上下文重建）；代码回退仅作用于受管 worktree 的轮次快照，恢复前把当前未提交改动与未跟踪文件备份到 git ref；无受管 worktree 时拒绝 |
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
- `steer` 实测未开放（见下节）：运行中发送的消息进入会话队列，不注入当前轮；`fork`、`rewind`、`importHistory`、`contextBreakdown` 仍按能力矩阵的替代做法处理，本阶段未实现。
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

## 队列与并行窗格（2026-12-20）

### 边界与文件

- 共享契约：`apps/desktop/src/shared/local-cli-contract.ts` 新增队列条目与状态（`queued` / `sending` / `completed` / `failed` / `cancelled`）、发送模式（`send` / `steer` / `jump`）、队列快照（含 `paused` / `pauseReason`）、`LocalCliSendTurnResult`、`steering` 能力报告与 `LOCAL_CLI_STEER_FALLBACK`；通道新增 `localCli:cancelQueued`、`localCli:pauseQueue`、`localCli:resumeQueue` 与队列广播 `localCli:queue`。
- 主进程内核：`apps/desktop/src/main/cli-sessions/manager.ts` 为每个会话维护独立待发队列与消费循环。不同会话各自启动 CLI 子进程、各自事件流互不阻塞；同一会话仍串行消费，运行中追加的消息保持 `queued`，上一轮**正常完成**后按入队顺序自动发出；上一轮失败或停止时若仍有排队消息，队列自动暂停并标记原因，直到用户恢复。`send` 立即返回 `{ turnId, queueId, queued }`，其中 `turnId` 在入队时预分配，便于界面与 JSONL 对应；条目在入队时锁定当时的 `model` / `effort`。
- 队列状态流转：入队 `queued` → 开始执行 `sending` → 轮次结束映射为 `completed` / `failed` / `cancelled`（用户停止当前轮次时该条目为 `cancelled`）。`cancelQueued(sessionId, queueId)` 只允许取消仍处于 `queued` 的条目并返回取消后的条目；已 `sending` 的条目返回 `null`，需用停止当前轮次。`pauseQueue(sessionId)` 在当前轮结束后停止继续发送（也可在等待时撤销）；`resumeQueue(sessionId)` 清除暂停并继续发送。`send(..., "jump")` 为插队：中止当前轮次后优先于已排队消息执行，这次中止不触发队列自动暂停。队列只在主进程内存中保存（每会话最多保留 50 条终态历史，重开应用清空），轮次事件与终态仍按原规则落 JSONL。参数校验沿用安全 UUID 约束，非法 `sessionId` / `queueId` / `mode` 直接拒绝。
- 运行上限：`CliSessionManagerOptions.maxRunning`（默认 4）限制所有会话同时运行的轮次数；达到上限时后续排队轮次等待空闲槽位，槽位释放后自动继续，不丢失也不并发超限。`send` 在受上限阻塞时返回 `queued: true`。
- 主进程 IPC：`local-cli-service.ts` 注册 `localCli:cancelQueued`、`localCli:pauseQueue`、`localCli:resumeQueue`，`sendTurn` 接受可选 `mode`（`send` / `steer` / `jump`），并通过 `localCli:queue` 向所有窗口广播队列快照（含暂停状态与原因）；原有事件 `localCli:event` 仍广播到所有窗口，工作区授权校验与路径安全约束不变。
- preload / 渲染层：`window.localCliApi` 新增 `cancelQueued`、`pauseQueue`、`resumeQueue`、`onQueue`，`sendTurn` 支持可选 `mode`。`lib/localCliPanes.ts` 管理窗格布局纯函数与持久化（统一走 `uiStorage`，键 `agentcore:local-cli:panes`），`pages/local-cli/LocalCliPane.tsx` 为独立窗格，`LocalCliPage.tsx` 负责侧栏、新建会话与窗格网格。
- 「召回」的最小定义：取消仍在排队的消息，并把其原文放回该窗格输入框；不撤销已开始发送或已完成的轮次。界面在同一队列行同时提供「召回」与「取消排队」（后者只取消不填充输入框）。

### 并行窗格 UI

- 最多 4 个窗格：1 个单列，2 个左右并排，3–4 个 2×2 网格。每个窗格独立加载会话详情、订阅事件与队列、显示流式正文、工具调用、状态、输入框、发送与停止按钮；运行中仍可发送，消息进入该会话队列。
- 支持「添加窗格」、窗格内「切换会话」下拉、侧栏点击会话放入当前聚焦窗格（若已在其他窗格则聚焦该窗格；同一会话不重复占两个窗格，切换时与原窗格交换会话）、窗格「聚焦」与「关闭窗格」（至少保留一个空窗格）。布局与聚焦窗格写入 `uiStorage`，重新打开页面（刷新）后恢复。
- 队列面板显示每条消息的状态标签（排队中 / 发送中 / 完成 / 失败 / 已取消）与发送模式角标（插队 / 引导）；排队中的条目可召回或取消排队；队列暂停时显示「已暂停」与原因并提供「恢复队列」，未暂停且存在排队条目时提供「暂停队列」；运行中可在输入框旁点击「插队」发送当前指令。侧栏列表实时显示会话运行态与排队数。
- `interact=false` 与 `steer=false` 均在窗格内显示提示（`data-testid="local-cli-interact-fallback"` / `local-cli-steer-fallback`），不把排队到下一轮伪称为运行中 steer。

### steer 实测（2026-12-20）

本机版本 Claude Code 2.1.353、codex-cli 0.178.0。使用回环模型服务记录服务端请求数与到达时序，不调用真实模型：

- Claude Code：以 `-p --verbose --input-format stream-json --output-format stream-json --include-partial-messages` 启动并保持 stdin 打开；第一轮 SSE 响应挂起时经 stdin 写入第二条用户消息。挂起期间服务端只收到 1 个请求；放开第一轮后服务端收到第 2 个请求，且 CLI 先输出第一轮 `result`，随后才以新的 `system/init` 与第二次请求处理第二条消息。结论：stream-json 输入只是把第二条消息排到本轮之后（同一进程内顺序执行），不会注入正在运行的轮次。当前适配器默认用文本 stdin 一次性传入提示并在启动后关闭 stdin，更没有运行中追加通道。
- Codex：`codex exec --json --sandbox read-only -` 从 stdin 读取到 EOF 才开始执行；探测中保持 stdin 打开并先后写入两条文本时服务端请求数为 0，关闭 stdin 后只发出 1 个请求，且请求内容包含两段文本合并后的单条提示。`codex queue --thread <id> --message <text>` 面向本地 daemon/TUI 会话队列，`codex app-server` 的 JSON Schema 中存在实验性 `turn/steer`，但当前 `codex exec` 适配层未接入、也未验证指定轮次 steer。
- 因此两家 `capabilities().agents.*.steer` 均为 `false`，`capabilities().steering` 返回 `{ supported: false, fallback: LOCAL_CLI_STEER_FALLBACK }`；运行中追加消息按会话队列排队到下一轮。

### 验证

单测与门禁（2026-12-20 实测，退出码 0）：

```sh
pnpm -C apps/desktop exec vitest run \
  src/main/__tests__/cliSessions.test.ts \
  src/main/__tests__/localCliService.test.ts \
  src/renderer/lib/__tests__/localCliView.test.ts \
  src/renderer/lib/__tests__/localCliPanes.test.ts \
  src/renderer/pages/local-cli/__tests__/LocalCliPage.test.tsx
pnpm -C apps/desktop typecheck
pnpm conformance
pnpm -C apps/desktop build
```

单测 `5 passed (5)`、`29 passed (29)`，覆盖两会话并发互不阻塞、同会话排队顺序与状态流转、取消排队与非法入参拒绝、窗格布局纯函数与页面持久化、多窗格独立流式/聚焦/关闭/切换、召回放回输入框。类型检查、conformance（36 vectors）与桌面构建均退出码 0。

真实 Electron 桌面实测（真实模型，Playwright 启动构建产物，一次性 profile 离线壳；若 shell 导出 `ELECTRON_RUN_AS_NODE=1` 需先在子 shell `unset`）：

```sh
pnpm -C apps/desktop build
node apps/desktop/scripts/verify-local-cli-panes-desktop.mjs \
  --model=691/deepseek/deepseek-v4.1-flash-1214-free
```

2026-12-20 实测输出（退出码 0）：

```text
STEP desktop shell ready
STEP create claude session in pane 1
STEP add second pane and create codex session
STEP concurrent turns in two panes
PASS concurrent overlap ms=94603
STEP queue while running and recall
PASS queue order prompts=3 statuses=completed,completed,completed,cancelled
STEP stop running turn in second pane
PASS stop status=已停止
STEP layout persistence across page reload
PASS layout persisted panes=2
LOCAL_CLI_PANES_DESKTOP_PASS
EVIDENCE C:\Users\C\AppData\Local\Temp\agentcore-local-cli-panes-OWvpDD\result.json
```

同次 `result.json`：`passed: true`、`page_errors: []`、`concurrent_observed: true`；两个会话首轮时间区间重叠 94603ms 且 `overlap: true`；Claude 会话 3 个 `message_start` 依次为并发首轮、排队第一问、排队第二问，后两轮均在前一轮 `message_end` 之后开始，队列状态为 `completed,completed,completed,cancelled`（第四条为召回条目）；Codex 会话停止状态为「已停止」；刷新后窗格数量、会话顺序与聚焦窗格一致。证据目录含 `desktop-concurrent.png`、`desktop-queue.png`、`desktop-panes.png` 与 `result.json`。


### 队列控制与运行上限（2026-12-20 续）

- 暂停 / 恢复：手动暂停只阻止后续自动发送，当前运行中的轮次正常收尾；停止或失败导致自动暂停时，`queuePauseReason` 会说明原因（`LOCAL_CLI_QUEUE_PAUSED_STOPPED` / `LOCAL_CLI_QUEUE_PAUSED_FAILED`），队列快照与 `detail` 同步暴露 `paused` / `queuePaused`。
- 插队：`send(sessionId, prompt, "jump")` 立即中止当前轮次并在下一轮优先执行插队条目；被中止轮次记为 `stopped` / `cancelled`，但不触发自动暂停。`steer` 仍按实测降级为排队，条目记录 `mode` 以便界面区分。
- 运行上限：默认 4，可通过 `CliSessionManagerOptions.maxRunning` 调整；用全局槽位计数与等待队列保证多会话并发不超过上限，槽位释放后自动继续。
- 验证（2026-12-20 续，exit 0）：

```sh
pnpm -C apps/desktop exec vitest run --no-file-parallelism \
  --testTimeout=60000 --hookTimeout=60000 \
  src/main/__tests__/cliSessions.test.ts \
  src/main/__tests__/localCliService.test.ts \
  src/renderer/pages/local-cli/__tests__/LocalCliPage.test.tsx
# 3 files / 28 tests passed（cliSessions 15、localCliService 4、LocalCliPage 9）
pnpm -C apps/desktop typecheck
```

新增用例覆盖：手动暂停/恢复与条目锁定 `model`/`effort`、停止/失败自动暂停及原因、插队打断当前轮并优先执行、全局运行上限 1 时跨会话排队与自动续跑、IPC 暂停/恢复/非法 mode 校验、界面暂停/恢复/插队按钮。

真实 Electron 桌面复跑（新构建，真实模型）：`LOCAL_CLI_PANES_DESKTOP_PASS`，exit 0，`EVIDENCE C:\Users\C\AppData\Local\Temp\agentcore-local-cli-panes-DXwmjk\result.json`（`passed: true`、`page_errors: []`、`concurrent_observed: true`、`overlap: true`，队列顺序 `completed,completed,completed,cancelled`，Codex 停止状态「已停止」，刷新后窗格布局保持）。

## worktree / fork / rerun / rewind（2026-12-20）

### 边界与文件

- 共享契约：`apps/desktop/src/shared/local-cli-contract.ts` 扩展会话元数据（`worktree`、`parentSessionId`、`forkedFromTurnId`、`rerunOfTurnId`、`forkMode`、`nativeForkFrom`、`rebuildContext`、`snapshots`、`effort`）、新建入参 `worktree` / `effort`、结果类型，以及通道 `localCli:forkSession`、`localCli:rerunTurn`、`localCli:rewindSession`、`localCli:deleteSession`、`localCli:deleteWorktree`；能力报告新增 `forking` / `rewinding` 说明。
- 主进程内核：新增 `apps/desktop/src/main/cli-sessions/worktree.ts`（git worktree 创建/列出/未提交改动检查/删除、轮次代码快照与安全恢复）；`manager.ts` 增加会话级 worktree 创建、fork、rerun、rewind、删除会话 / 删除 worktree，并在受管 worktree 会话每轮结束后记录代码快照；`store.ts` 增加事件整体替换与删除会话。
- 主进程 IPC：`local-cli-service.ts` 注册新通道并校验入参；worktree 默认根目录 `<userData>/worktrees`，自定义检出路径沿用工作区授权校验（只允许默认 worktree 根目录或已授权本地根目录内，拒绝相对路径、磁盘根与用户主目录）。
- CLI 适配层：`protocol.ts` 增加 `--effort` / Codex `-c model_reasoning_effort=<level>`；Claude 原生 fork 为 `--resume <id> --fork-session`，Codex 为 `exec fork --json [-m model] [effort] <id> -`；`runCli` 在 `forkSession: true` 时要求返回的新原生会话 ID 必须与源不同。`agents.*.fork` 置为 `true`（原生能力），`agents.*.rewind` 仍为 `false`（原生不支持）。
- preload / 渲染层：`window.localCliApi` 新增 `forkSession`、`rerunTurn`、`rewindSession`、`deleteSession`、`deleteWorktree`；新建会话表单提供「在独立 worktree 中运行」与可选分支；窗格头部显示当前 worktree 分支 / 路径并提供「删除 worktree」「删除会话」（可选同时删除 worktree）；每条轮次提供「分叉」「重跑」「回退」（回退展开「仅对话 / 仅代码 / 两者」），不可用项禁用并说明原因。

### 语义定义

- **worktree**：新建会话时勾选后，主进程用 `git worktree add -b <branch> <path> HEAD` 在默认目录或指定已授权路径创建独立检出与独立分支（默认 `local-cli/<会话 ID 前 8 位>`），会话 `cwd` 绑定为该 worktree 路径；一个仓库的多个会话可各自拥有不同 worktree。非 git 工作区创建时直接报错。删除 worktree 前用 `git status --porcelain` 检查未提交改动，有改动或会话运行中拒绝；删除后保留分支，会话 `cwd` 回退到仓库根目录。删除会话时由调用方决定是否同时删除 worktree（有改动或运行中同样拒绝）。
- **fork**：从指定已完成回复处分叉出新会话（新 UUID），新会话继承到该回复为止的本地事件（`session_id` 改写为新会话、`seq` 从 1 重新编号），原会话不受影响。若目标回复是会话最后一轮且原会话已绑定原生会话 ID，则标记为原生 fork：下一轮发送时由 CLI 复制原生历史并返回新的独立 `nativeSessionId`。更早轮次 CLI 无法截断原生历史，降级为由本地事件重建，`forkMode: "reconstructed"`，下一轮把此前对话作为文本上下文注入并在首次返回新原生 ID 后绑定。两种情况新会话都可独立续聊。
- **rerun**：从指定轮次重跑 —— 新建会话继承该轮**之前**的历史（`rerunOfTurnId` 记录来源轮次），沿用原会话的 agent / model / effort，把该轮原始 prompt 作为新会话首轮自动发送；原会话不受影响。历史非空时首轮以文本上下文注入（降级），空历史时等价于新会话首发。
- **rewind**：回退到指定已完成回复，三种范围：
  - `conversation`（只恢复对话）：**原会话就地截断** —— 删除该回复之后的本地事件记录，`turnCount` / `lastStatus` 与界面一致；解除 `nativeSessionId` 绑定并置 `rebuildContext`，下一轮把保留的对话作为文本上下文注入并绑定新的原生会话（CLI 原生历史无法截断，如实降级）。若目标已是末尾则不截断。
  - `code`（只恢复代码）：仅支持拥有受管 worktree 且该轮存在代码快照的会话；每轮结束后快照保存为 `refs/local-cli/snapshots/<sessionId>/<turnId>`。恢复前先把当前工作区（含未提交改动与未跟踪文件）备份到 `refs/local-cli/backups/<sessionId>/<stamp>`，再 `git clean -fd` + `git read-tree --reset -u <snapshot>` 恢复，不移动用户分支或 HEAD；无 worktree、无快照、运行中或 worktree 缺失时拒绝，非 worktree 会话不会触碰磁盘。
  - `both`：在同一事务顺序里先恢复代码（失败则不截断对话），再截断对话；快照列表同步裁剪到保留轮次。
  - 分叉 / 重跑 / 回退 / 删除均要求会话当前不运行；`turnId`、`scope`、`sessionId` 非法直接拒绝。

### 验证

单测（新增 `src/main/__tests__/cliWorktreeForkRewind.test.ts` 10 例，覆盖 worktree 创建/多 worktree/路径与分支校验/非 git 拒绝/删除保护、fork 继承与原生 fork、rerun、rewind 三种范围与安全拒绝、非法入参）。

真实 Electron 桌面实测脚本（真实模型，Playwright 启动构建产物，一次性 profile 离线壳；若 shell 导出 `ELECTRON_RUN_AS_NODE=1` 需先在子 shell `unset`）：

```sh
pnpm -C apps/desktop build
node apps/desktop/scripts/verify-local-cli-worktree-desktop.mjs \
  --model=691/deepseek/deepseek-v4.1-flash-1214-free
```

2026-12-20 实测输出（退出码 0，运行时间较长因本机模型网关与外部分负载慢，单轮约 1–2 分钟）：

```text
STEP desktop shell ready
STEP create claude session in managed worktree
PASS worktree branch=local-cli/3b43d60f
STEP first live turn in worktree
PASS first turn native=09ab9961-6864-4675-90c0-38e6a2690df8
STEP fork from last reply (native fork) and continue
PASS fork nativeSessionId=398cd7d6-c80b-4b74-b76c-b125fae1591b
STEP rerun first turn in new session
PASS rerun session=9f5a5942-9c26-467d-9b51-61ac486edc03
STEP second turn on original, then rewind code to first reply
PASS rewind code backup=refs/local-cli/backups/3b43d60f-7551-4674-bff2-2db4c1eb3d83/1797747381834-02b7f4cf
STEP rewind conversation to first reply
PASS rewind conversation turnCount=1
STEP delete managed worktree from pane
PASS worktree deleted
LOCAL_CLI_WORKTREE_DESKTOP_PASS
EVIDENCE C:\Users\C\AppData\Local\Temp\agentcore-local-cli-worktree-BvMUF0\result.json
```

同次 `result.json`：`passed: true`、`page_errors: []`；原会话 worktree 位于 `<userData>/worktrees/<sessionId>`，分支 `local-cli/3b43d60f`，`baseCwd` 指向仓库根；原生 fork 新会话得到独立 `nativeSessionId=398cd7d6-c80b-4b74-b76c-b125fae1591b`（`forkMode: "native"`）；rerun 新会话 `9f5a5942-...` 沿用原模型；代码回退恢复 `README.md` 为 `hello\n`，被移除的未跟踪 `user-note.txt` 内容 `keep me` 保存在 backup ref；对话回退后 `turnCount=1`、`nativeSessionId=null`、`rebuildContext=true`；删除 worktree 后目录移除、会话 `cwd` 回到仓库根、分支保留。证据目录含 `desktop-worktree.png`、`desktop-fork.png`、`desktop-rerun.png`、`desktop-rewind.png`、`desktop-worktree-deleted.png` 与 `result.json`。

同次验证命令与退出码：

```sh
pnpm -C apps/desktop exec vitest run --no-file-parallelism \
  --testTimeout=60000 --hookTimeout=60000 \
  src/main/__tests__/cliAdapters.test.ts \
  src/main/__tests__/cliSessions.test.ts \
  src/main/__tests__/localCliService.test.ts \
  src/main/__tests__/cliWorktreeForkRewind.test.ts \
  src/renderer/lib/__tests__/localCliView.test.ts \
  src/renderer/lib/__tests__/localCliPanes.test.ts \
  src/renderer/pages/local-cli/__tests__/LocalCliPage.test.tsx
# 7 files / 61 tests passed，exit 0（本机外部进程占满 CPU 时默认 5s/10s 超时会让子进程用例超时，故串行并放宽超时）
pnpm -C apps/desktop typecheck   # exit 0
pnpm conformance                 # desktop 36 vectors + admin 37 tests，exit 0
pnpm -C apps/desktop build       # out/main 生成，exit 0
python ~/.atomcode/hooks/dev_gate_selfcheck.py  # 末尾 DEV_GATE_SELFCHECK_PASS，exit 0
```

2026-12-20 复验（提交后修复 Biome 格式 / lint 与窗格提示 `role="status"` → `<output>` 后重跑）：

- 15 个相关文件 `biome check`：exit 0（`Checked 15 files ... No fixes applied`）；`check-ui-tokens` 与 `check-no-localstorage`：exit 0。
- 上述 7 个测试文件串行命令：7 files / 61 tests passed，exit 0；`typecheck`、`conformance`（desktop 36 vectors + admin 37 tests）、`build`、`dev_gate_selfcheck` 均 exit 0。
- 真实 Electron 实测脚本用修复后的构建重跑：`LOCAL_CLI_WORKTREE_DESKTOP_PASS`，exit 0，`EVIDENCE C:\Users\C\AppData\Local\Temp\agentcore-local-cli-worktree-eFh0Hj\result.json`；`passed: true`、`page_errors: []`；分支 `local-cli/4b8921ee`，原生 fork `nativeSessionId=11df063b-6e6a-4683-ab84-6d9f11c76912`，rerun 会话 `e9dc5405-7675-45f3-882b-5365487479c5`，代码回退备份 `refs/local-cli/backups/4b8921ee-0f1a-4000-b070-5c2c37993453/1797757485205-0102f5eb`，对话回退 `turnCount=1`。

## 自动化与会话互联（2026-12-20）

以本机 Mira 的 schedules（cron 定时、运行记录、结果回会话）与会话互联口径为蓝本，在桌面端本地 CLI 上落地定时自动化与跨会话任务派发。

### 边界与文件

- 共享契约：`apps/desktop/src/shared/local-cli-automation-contract.ts`（`LocalCliSchedule`、`LocalCliScheduleRun`、`LocalCliTask`、IPC 通道 `localCliAutomation:*`、`LocalCliAutomationApi`）。独立于 `local-cli-contract.ts`，避免与并行任务冲突。
- 纯函数 cron：`apps/desktop/src/main/cli-sessions/cron.ts` —— 自实现 5 段 cron（分 时 日 月 周），支持 `*`、列表、范围、步长、月/周英文缩写、`7→0`（周日），日/周同时受限时按 Vixie 语义取并集；`nextOccurrenceMs` 在 8 年内无触发时返回 `cron-never`。
- 持久化：`apps/desktop/src/main/cli-sessions/automation-store.ts` —— `<userData>/cli-sessions/automation/schedules.json` 与 `tasks.json`（`{version: 1, schedules|tasks}`），临时文件 + rename 原子写，串行锁；损坏文件直接抛错不静默吞掉。
- 调度与任务服务：`apps/desktop/src/main/cli-sessions/automation.ts` —— `LocalCliAutomationService`，持有 `CliSessionManager`，注入 `now` / `runCommand` / `commandTimeoutMs` / `tickIntervalMs` 便于确定性测试；默认 15s tick，命令超时 10 分钟；运行记录最多 30 条/自动化、任务最多 200 条。
- 主进程 IPC：`apps/desktop/src/main/local-cli-automation-service.ts` —— 在 `local-cli-service.ts` 注册 `CliSessionManager` 时一并注册 8 个 handler（list/create/update/delete/state/runNow schedules、dispatch/list tasks），入参逐字段严格校验（类型、布尔、fallback 字符串数组），变更通过 `scheduleChanged`（整表）与 `taskChanged`（单条）广播所有窗口；`shutdownLocalCliSessions` 先停调度器与运行中命令并退订。
- preload：`apps/desktop/src/preload/index.ts` 暴露 `window.localCliAutomationApi`（含 `onSchedule` / `onTask` 订阅）；渲染层声明在 `apps/desktop/src/renderer/local-cli-automation-env.d.ts`。
- 界面：`LocalCliPage.tsx` 增加三个页签（会话窗格 / 自动化 / 会话互联，`data-testid="local-cli-tab-*"`）；`LocalCliAutomationPanel.tsx`（自动化列表、新建/编辑表单、立即运行、启停、归档/取消归档、删除两段确认、运行记录展开）；`LocalCliInterconnectPanel.tsx`（派发表单、会话清单与引用复制、任务记录）；标签/格式化辅助在 `renderer/lib/localCliAutomationView.ts`。渲染层不写 localStorage（使用既有 `uiStorage` / 无存储），并通过 UI token 检查。

### 自动化语义

- **定义**：`name` 唯一（大小写不敏感）；`kind` 为 `prompt`（本地 CLI 会话）或 `command`（shell 命令，省略 `kind` 时按是否提供 `command` 推断）；5 段 `cron`；`title` 可选（默认同 `name`）；`once`（触发后停用并清空 `nextRunAt`）；`enabled` / `archived`。
- **提示词任务**：需要已授权 `cwd`、`prompt`（≤32000 字符）；`agent` 默认 `claude`，可选 `model` / `effort` / `fallback`（`agent[:model][@effort]`，主任务失败按序尝试并记录实际生效的 agent/model/effort）。会话策略：`fresh`（每次新建会话）、`shared`（首次创建后复用同一会话，记录 `sharedSessionId`）、`pinned`（固定发到 `sessionKey` 指定会话，校验存在且 CLI 类型一致）。新建会话标题由既有会话内核取首条 prompt 前缀。
- **命令任务**：需要 `command`（≤4000 字符），`cwd` 可选（有则校验已授权工作区）；通过 `spawn(command, { cwd, shell: true, windowsHide: true, stdio: ["ignore","pipe","pipe"], ...treeSpawnOptions() })` 执行，超时用 AbortController 终止并回收进程树；输出保留尾部 8000 字符；退出码 0 为 `completed`，非 0/超时/启动失败为 `failed` 并写明原因；`shutdown` 时运行中的命令记为 `stopped`。
- **触发与记录**：定时器仅触发 `enabled && !archived && nextRunAt <= now` 且未在运行的自动化（手动运行与定时运行不重入）；到期后先按 cron 计算下一次 `nextRunAt`（`once` 则停用），再执行；每次运行产生 `LocalCliScheduleRun`（`trigger: "schedule" | "manual"`、`note`、`status`、`startedAt/finishedAt/durationMs`、`sessionId/turnId` 或 `exitCode/output`、`result/error`），最多保留 30 条；结果通过运行记录 UI 可见，提示词任务可直接「打开会话」回到对应本地 CLI 会话；应用退出期间不补跑，重载时过期 `nextRunAt` 按当前时间重算。
- **状态**：归档 = `archived: true` 且 `enabled: false`、`nextRunAt: null`，归档项折叠在「已归档」区且禁止立即运行/启用；取消归档恢复为停用状态，需手动启用；运行中的自动化拒绝删除与立即运行；启停/编辑 cron 或 `enabled` 变化会重算 `nextRunAt`。

### 会话互联语义

- **派发**：`dispatchTask({ fromSessionId, toSessionId, prompt, deliverResult? })` —— 校验两个会话 ID 为安全 UUID、不能自派发、`prompt` 非空（≤32000）、两会话均存在；默认 `deliverResult: true`。通过既有 `manager.send` 在目标会话排队/执行并生成 `LocalCliTask`（`queued/running/completed/failed/stopped`），状态在目标轮次 `message_start` / `message_end` 时更新并落盘广播。
- **结果回传**：任务完成后拼接 `【会话任务结果回传】` 消息（任务 ID、来源会话、目标会话、状态、结果/错误）发回来源会话的新一轮；`completeTask` 等待回传轮 `message_end` 后才置 `delivered: true` 并写入 `deliveryTurnId`，发送或等待失败写入 `deliveryError`；`deliverResult: false` 时只记录任务结果不回传。`waitForTask` 在 `finishedAt` 且回传落定（或无需/失败）后返回。
- **会话清单与引用**：互联页列出本地 CLI 会话，引用格式 `local-cli://session/<id>`（`formatLocalCliSessionReference`），支持复制；任务记录可按会话过滤（`listTasks(sessionId?)`），提供打开来源/目标会话跳回会话窗格。
- **测试辅助**：`LocalCliAutomationService` 提供 `waitForTask` / `waitForScheduleRun` / `subscribeSchedules` / `subscribeTasks`，供单测、IPC 测试与真实桌面实测使用。

### 开源检索证据与选型

- npm registry 检索（cron 解析库）：`cron-parser@5.10.7`（github.com/harrisiirak/cron-parser，约 2.5k stars）、`croner@11.2.0`（github.com/Hexagon/croner，约 1.8k stars）、`node-cron@4.6.0`（github.com/node-cron/node-cron，约 3.4k stars）。
- 结论：本里程碑只需要「5 段 cron 解析 + 下次触发时间」纯函数，不引入新依赖以保持桌面端主进程零新增包并完全离线可测；按 Mira 本地 `server-main.cjs` 的 `parseCron` / `nextAtOf` 行为自实现等价语义（日/周并集、步长、区间、月/周名称、`7→0`），避免引入整库调度器的额外状态与格式兼容面。若后续需要 6 段（秒）或时区/DST 复杂表达式，再评估替换为 `cron-parser`。

### 验证

单测（新增 5 文件共 30 例）：

- `src/main/__tests__/cliCron.test.ts`（5）：基本解析、列表/区间/步长、月/周名称与 `7→0`、日周并集、非法与永不触发。
- `src/main/__tests__/cliSchedules.test.ts`（8）：校验与 CRUD、fresh 运行与运行记录、shared/pinned、定时与 once/停用、fallback 实际尝试、命令失败/超时、默认 shell 执行器真实执行、启停/归档/编辑/删除与持久化重载（过期不补跑）。
- `src/main/__tests__/cliInterconnect.test.ts`（5）：派发+默认回传、`deliverResult: false`、目标失败回传失败状态、非法入参拒绝、列表/过滤/持久化重载。
- `src/main/__tests__/localCliAutomationService.test.ts`（2）：8 通道注册与入参校验、创建/更新/运行/归档/列表/派发/广播、shutdown 后重注册。
- `src/renderer/pages/local-cli/__tests__/LocalCliAutomation.test.tsx`（5）：页签切换、命令自动化创建+立即运行+运行记录+归档、提示词自动化（工作区+fallback+pinned 会话引用）、会话互联派发/回传通知/打开来源会话、缺少 API 时的降级提示。

2026-12-20 验证命令与真实结果：

```sh
pnpm -C apps/desktop exec vitest run --no-file-parallelism \
  --testTimeout=60000 --hookTimeout=60000 \
  src/main/__tests__/cliAdapters.test.ts \
  src/main/__tests__/cliSessions.test.ts \
  src/main/__tests__/localCliService.test.ts \
  src/main/__tests__/cliWorktreeForkRewind.test.ts \
  src/main/__tests__/cliCron.test.ts \
  src/main/__tests__/cliSchedules.test.ts \
  src/main/__tests__/cliInterconnect.test.ts \
  src/main/__tests__/localCliAutomationService.test.ts \
  src/renderer/lib/__tests__/localCliPanes.test.ts \
  src/renderer/lib/__tests__/localCliView.test.ts \
  src/renderer/pages/local-cli/__tests__/LocalCliPage.test.tsx \
  src/renderer/pages/local-cli/__tests__/LocalCliAutomation.test.tsx
# 12 files / 91 tests passed，exit 0
pnpm -C apps/desktop typecheck   # exit 0
pnpm -C apps/desktop exec biome check <本次 15 个新增/修改文件>  # Checked 15 files，No fixes applied，exit 0
node scripts/check-ui-tokens.mjs --src apps/desktop/src/renderer  # OK，exit 0
node scripts/check-no-localstorage.mjs --src apps/desktop/src/renderer  # OK，exit 0
pnpm conformance                 # desktop 36 vectors + admin 37 tests，exit 0
pnpm -C apps/desktop build       # electron-vite build，exit 0
python ~/.atomcode/hooks/dev_gate_selfcheck.py  # 末尾 DEV_GATE_SELFCHECK_PASS，exit 0
```

真实 Electron 桌面实测（真实模型 `691/deepseek/deepseek-v4.1-flash-1214-free`，Playwright 启动构建产物，一次性 profile 离线壳；若 shell 导出 `ELECTRON_RUN_AS_NODE=1` 需先 `unset`）：

```sh
pnpm -C apps/desktop build
node apps/desktop/scripts/verify-local-cli-automation-desktop.mjs \
  --model=691/deepseek/deepseek-v4.1-flash-1214-free \
  --evidence=.../tmp/local-cli-automation-desktop-evidence-run6
```

实测输出（exit 0）：

```text
STEP desktop shell ready
STEP create two local CLI sessions
PASS sessions source=2ce604e5-ae28-45fa-b4c6-cad7a4bd89b2 target=4e55c156-b60a-4ba0-bab9-05151b982a78
STEP create command automation (cron every minute)
PASS command schedule id=f6fd2689-590f-41e6-89e7-044edddaedd7 next=2026-12-20T11:16:00.000Z
STEP create prompt automation and run now with live model
PASS prompt schedule run id=a637750b-6654-406a-a1ae-130542a21d62 session=5f085b2d-8dae-4c64-97b0-7063c2513141
STEP open prompt run session from run record
PASS opened prompt run session
STEP archive and unarchive prompt schedule
PASS archive/unarchive
STEP interconnect: dispatch task A -> B and wait delivery back to A
PASS interconnect task=fbbcbefc-c868-4b3f-863b-b1183d256102 deliveryTurn=3ce8d58e-cab8-44fc-a5a9-d943cef4eba6
STEP wait scheduled command run at next minute
PASS scheduled command run id=5b7663f4-91d9-493a-bb99-70400c731eb1
STEP manual run command automation again
PASS manual command run id=aa14922a-616f-4dae-b975-fb32786e275e
STEP verify persisted automation files
PASS persisted files
LOCAL_CLI_AUTOMATION_DESKTOP_PASS
EVIDENCE .../tmp/local-cli-automation-desktop-evidence-run6/result.json
```

同次 `result.json`：`passed: true`、`page_errors: []`。提示词自动化立即运行耗时 91446 ms，结果 `AUTO_PROMPT_OK`，新会话 `5f085b2d-8dae-4c64-97b0-7063c2513141`（模型为指定实测模型）；命令自动化定时触发（`trigger: "schedule"`, `exitCode: 0`, `output: "AUTO_E2E_OK\r\n"`, `durationMs: 159`）与手动运行各至少一次；会话互联任务 `fbbcbefc-...` 目标会话返回 `INTERCONNECT_OK`，来源会话收到回传轮 `3ce8d58e-...`，其 `message_start` 内容含 `【会话任务结果回传】`、来源/目标会话 ID、`状态：已完成` 与结果；`<userData>/cli-sessions/automation/schedules.json` 落盘 2 个自动化、`tasks.json` 落盘 1 条已回传任务。证据目录含 `desktop-automation-prompt-run.png`、`desktop-interconnect.png`、`desktop-automation-scheduled.png` 与 `result.json`。

## 全局并发上限设置（2026-12-21）

- 本地 CLI 页面新增「设置」页签（`LocalCliSettingsPanel.tsx`），暴露全局并发上限（`maxRunning`，默认 4，不小于 1 的整数）；主进程 `CliSessionManager.setMaxRunning` 即时生效，调大后立即唤醒等待空闲槽位的排队轮次，调小不打断正在运行的轮次。
- 设置经 `localCli:getSettings` / `localCli:updateSettings` IPC 读写，持久化到 `<userData>/local-cli-settings.json`；启动时读取，文件缺失或损坏回落到默认 4。
- 验证（exit 0）：`pnpm -C apps/desktop lint`（biome 2036 文件通过 + UI token / no-localstorage 检查）、`pnpm -C apps/desktop typecheck`、`pnpm -C apps/desktop exec vitest run --no-file-parallelism --testTimeout=60000 --hookTimeout=60000 src/main/__tests__/cliSessions.test.ts src/main/__tests__/localCliService.test.ts src/renderer/pages/local-cli/__tests__/LocalCliPage.test.tsx`（新增运行时调整上限唤醒、IPC 读写与持久化、设置页保存/非法值提示用例）。
