---
status: reference
code: apps/desktop/src/main/cli-adapters/
related:
  - docs/03-AI核心/运行时总览.md
  - docs/03-AI核心/SSE事件与录制回放.md
---

# 本地 CLI 适配

主循环归属为「说、看、收」。本阶段从命令行发起一轮，观察事件，停止或用原生会话 ID 继续。桌面聊天页尚未接入此入口。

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

- `apps/server/agentcore/runtime/runs/wave.py` 的 WaveScheduler 负责 DAG，`runs/session.py` 的 RunSession 是 worker 现场。CLI 自己有工具循环和原生历史。将其留在桌面主进程，避免服务端替本机启动程序。工作台将来按工作区、CLI、原生 UUID 绑定本地会话，由宿主串行消费同一会话的轮次。
- `cli-adapters/protocol.ts` 声明 `CliAdapter`、能力位、每轮独立解码器。`index.ts` 的 `runCli(agent, {cwd, prompt, sessionId?, model?, signal?})` 返回 `AsyncGenerator<CliEvent>`。`model` 可选，显式映射为 Claude `--model`、Codex `-m`；不接受空白或控制字符。`command` 和 `env` 只供可信宿主覆写，不能直接来自渲染进程。主机负责选定受信工作区、授权、超时和终止。默认按白名单传环境变量，不自动换账号或改走平台。缺少原生程序时检查 PATH。配置依赖额外环境变量时由可信宿主明确提供。
- 现有 `runtime/events/sink.py` 负责 Journal 和 SSE。正文和工具帧复用 `packages/contract-types` 的 payload 形状。后续接入时由宿主把这些帧映射至已有事件，补齐会话、轮次和序号，统一由 `EventSink` 分发。连接断开只移除订阅，不能直接关闭拥有进程的迭代器。当前未改公共 SSE 协议、服务端路由或聊天 UI。
- `runtime/interaction.py` 的 InteractionRequest 表示需要回答的挂起请求。工具帧仅用于观察，不重新执行 CLI 工具，不把普通文本当作审批。本轮保留工具名称和调用 ID，省略原始参数、结果、stderr 和推理内容。原生 CLI 的 hook 和权限仍由用户配置决定。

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

无新增依赖。复用仓库 `proc-tree.ts`、Node 子进程及 readline、tsx 和 Vitest。本机 npm 包 `@anthropic-ai/claude-code` 和 `@openai/codex` 的说明指向 [Claude Code](https://github.com/anthropics/claude-code) 和 [Codex](https://github.com/openai/codex)。
