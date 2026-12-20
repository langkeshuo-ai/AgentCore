---
status: landed
code: apps/desktop/src/main/magpie-discovery.ts, apps/desktop/src/main/cli-adapters/, apps/desktop/src/main/cli-sessions/, apps/desktop/src/main/cli-work/, apps/desktop/src/renderer/pages/local-cli/MagpieModelPicker.tsx, apps/server/tests/fixtures/magpie_contract.json
related:
  - docs/03-AI核心/本地CLI适配.md
  - docs/03-AI核心/事项助手与调度.md
  - docs/02-架构/本地开发.md
---

# 本地 CLI × Magpie 模型链路

> **定位**：本地 CLI（Claude Code / Codex）的模型入口统一走本机 Magpie 只读目录：新建会话、助手、自动化（提示词）都必须从 Magpie 当前目录选择聊天模型；不再用原生默认模型或自由文本模型名。
>
> **范围**：只改本地 CLI 链路的模型入口（`apps/desktop/src/main/magpie-discovery.ts`、`cli-adapters`、`cli-sessions`、`cli-work`、`local-cli-service`、`local-work-service`、`preload`、本地 CLI 三处 renderer 界面）。桌面「模型与额度」相关设置页（`pages/more/*`）未改。
>
> **非目标**：不做多账号 / 额度页 / BYOK / Ollama；不写 Magpie 配置、不拉起 Magpie、不扫描端口、不发推理请求；不生成 Codex 模型 catalog。

---

## 一、拍板约束（实现即按此落地）

1. **空模型 / 老会话**：必须从 Magpie 当前目录选择模型，未选提示「请从 Magpie 当前目录选择聊天模型。」；已保存模型不在当前目录时明确报错「请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。」，不自动替换、不回落原生默认模型。
2. **Codex 模型元数据**：接受 `Defaulting to fallback metadata` 警告，不生成 `model_catalog_json`。
3. **CLI 用户配置继承**：继承用户 `CLAUDE_CONFIG_DIR` / `CODEX_HOME`（保留 MCP、技能、hooks），在 Magpie 模式下覆盖凭据与小模型 env。
4. **范围**：只动本地 CLI 模型入口，桌面 `pages/more/*` 设置页不动。

## 二、数据流与模块

```text
renderer 三处界面（LocalCliPage / LocalCliAssistantsPage / LocalCliAutomationPanel）
  └─ useMagpieCatalog → window.localCliApi.{magpieStatus,listModels,refreshMagpie}
       └─ local-cli-service.ts（MagpieDiscovery 单例，注入 CliSessionManager / 工作层 / 自动化）
            └─ magpie-discovery.ts：只读 GET /api/hello + /v1/models → 状态 + 模型投影
会话 / 助手 / 自动化 提交
  └─ validateSelection / requireModel（目录校验、档位生成、错误文案）
       └─ cli-adapters：Claude 内联 --settings；Codex -c model_provider=magpie；env 白名单
```

| 模块 | 职责 |
|---|---|
| `apps/desktop/src/main/magpie-discovery.ts` | 只读发现：`XDG_CONFIG_HOME` 或 `~/.config/magpie/settings.json` 的端口 → 默认 `3425`；只连 loopback；`/api/hello` 校验 `name=="magpie"`；`/v1/models` 校验（`isChatModel`、id 规则、去重）；单请求 2s、总预算 10s、成功缓存 60s / 失败 3s；拒绝重定向；401/403 `auth_required` 不换端口；>=500 `unavailable`；其他 `incompatible`；body 上限 2MB、目录行上限 10000。状态：`ready/unavailable/incompatible/auth_required/empty_catalog`。投影 `LocalCliMagpieModel`（完整不透明 `id`、`displayName`、`vendor`、`contextLength`、`maxOutputTokens`、`capabilities`、`reasoningLevels`（含 `ultra`/`persistent`）、`nativeEndpoints`、`pricing`（`null`=免费））。 |
| `apps/desktop/src/shared/local-cli-contract.ts` | 共享类型、通道与纯函数：`MAGPIE_MESSAGES`、`MAGPIE_MODEL_MESSAGES`、`CLAUDE_EFFORT_LEVELS`、`effortOptionsFor`；`LocalCliApi.magpieStatus/listModels/refreshMagpie`。 |
| `apps/server/tests/fixtures/magpie_contract.json` | 防漂移共享 fixture（文案、端口发现、聊天过滤、id 校验、loopback、29 例连接状态、模型投影）。Python `tests/test_magpie_shared_contract.py` 与桌面 `magpieDiscovery.test.ts` 同时读取；不做代码生成。 |
| `apps/desktop/src/main/cli-adapters/protocol.ts` | Claude：内联 `--settings` JSON 的 `env`（`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_API_KEY:""` 与模型/小模型 env）。Codex：普通/resume/`exec fork` 都带 `-c model_provider="magpie"` 与 `model_providers.magpie.{name,base_url,wire_api="responses",experimental_bearer_token}`；`-c model_reasoning_effort=<effort>`。`[1m]` 装饰仅按上下文 ≥1M 在 Claude 传参/展示时加，数据库存原始完整 ID。 |
| `apps/desktop/src/main/cli-adapters/index.ts` | provider 模式 env 白名单：仅基础键 + `CLAUDE_CONFIG_DIR`/`CLAUDE_CODE_GIT_BASH_PATH`（Claude）或 `CODEX_HOME`（Codex），丢弃继承的 `ANTHROPIC_*`/`OPENAI_*`/`CODEX_API_KEY` 并注入 Magpie 端点与公开归属标识 `magpie-agentcore`。非 Magpie 模式保持原透传。 |
| `apps/desktop/src/main/cli-sessions/manager.ts` | `validateSelection(agent, model, effort)`：空/`model_required`、非法语法或不在目录 `model_missing`、目录状态错误原样抛、档位不在 `effortOptionsFor` 则 `effort_invalid`。`create` 与 `executeTurn` 前校验；失败在 spawn 前产出 `error` 事件（`code=magpie_*`）、轮次 `failed`、队列沿用既有失败暂停规则；恢复目录后重试成功。 |
| `apps/desktop/src/main/cli-work/manager.ts` | 助手保存与派活前经 `sessions.validateSelection` 校验模型与档位；不接受空模型。 |
| `apps/desktop/src/main/cli-sessions/automation.ts` | 调度主模型与 fallback（`agent[:model][@effort]` 的模型部分必须存在且在目录）在创建/更新时校验；触发时模型失效记 `lastError` → 尝试 fallback → 全失败 run failed，不 spawn。 |
| `apps/desktop/src/main/local-cli-service.ts` / `local-work-service.ts` / `preload/index.ts` | IPC：`localCli:magpieStatus`、`localCli:listModels`、`localCli:magpieRefresh`；单例 `MagpieDiscovery` 注入会话管理器，工作层 `validateSelection` 接到会话管理器。 |
| `apps/desktop/src/renderer/pages/local-cli/MagpieModelPicker.tsx` | 三处界面共用：`useMagpieCatalog`、`MagpieStatusCard`（`data-testid="magpie-status-card"`，状态徽标 / 版本 / 模型数 / origin / 中文文案 / 刷新按钮）、`MagpieModelSelect`（显示名 · vendor · 上下文 · 免费/付费；旧选择保留并标「不在当前目录」）、`magpieSelectionError`（提交前统一校验）。 |

### 错误码与文案

| 错误码（`ErrorPayload.code`） | 文案 |
|---|---|
| `magpie_unavailable` | 暂时无法连接本机 Magpie，请确认 Magpie 已运行后重试。 |
| `magpie_incompatible` | 本机服务不是兼容的 Magpie，或模型目录格式无效。 |
| `magpie_auth_required` | Magpie 拒绝了连接，请在 Magpie 中检查访问权限。 |
| `magpie_empty_catalog` | Magpie 中没有可用的聊天模型，请在 Magpie 中启用模型。 |
| `magpie_model_required` | 请从 Magpie 当前目录选择聊天模型。 |
| `magpie_model_missing` | 请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。 |
| `magpie_effort_invalid` | 所选模型不支持该推理强度（说明模型显示名与可选档位）。 |

## 三、P0 实测事实（真实桌面环境，2026-12-21）

证据目录：`../local-cli-magpie-evidence-20261221/`（与 `source` 同级；`spike-*` 文件）。

- **Claude Code 2.1.353**
  - `~/.claude/settings.json` 的 `env` **覆盖**进程 env（进程里设死端口仍按 settings 走），因此必须用 `--settings <内联 JSON>` 显式覆盖。
  - 内联 `--settings` 的 `env` 实测生效，并保留用户 hooks；`ANTHROPIC_API_KEY=""` 时只发 `Authorization: Bearer <key>`，不发 `x-api-key`。
  - `--effort` 只接受 `low/medium/high/xhigh/max`；含斜杠完整模型 ID 可直传；`--model "<id>[1m]"` 被接受并识别 1M 上下文；工具调用（Bash）成功。
- **Codex 0.178.0**
  - 必须显式 `-c model_provider="magpie"` 与 `-c model_providers.magpie.{name,base_url,wire_api="responses",experimental_bearer_token}`；`-c model_reasoning_effort=ultra` 可用。
  - `model_catalog_json` 指向缺失文件时**硬失败**（`os error 2`，exit 1）；缺该 key 时仅 `Defaulting to fallback metadata` warning 且成功；`model_catalog_json=""` 失败（`os error 5`）。因此方案二：接受 fallback metadata warning，不生成 catalog。
  - 继承用户 `CODEX_HOME`（含 `magpie-models.json`）正常；真实桌面实测（见下）中工具 `command_execution` 成功。空 `CODEX_HOME` 时 P0 曾遇 `orchestrator_helper_exit_nonzero` 环境问题，未改适配器安全姿态。

## 四、真实 Electron 实测（2026-12-21）

命令（仓库根目录）：

```sh
pnpm -C apps/desktop build
node apps/desktop/scripts/verify-local-cli-magpie-desktop.mjs \
  --evidence=C:/Users/C/AgentCore-markdown-mainline-20261205/local-cli-magpie-evidence-20261221/electron
```

真实输出摘要（exit 0）：

```text
STEP real Magpie status=ready version=0.1.6651 origin=http://127.0.0.1:3425 models=12
STEP option label: DeepSeek V4.1 Flash 1214 (free) · 691 · 1M 上下文 · 免费
STEP create claude session via Magpie
STEP claude turn1 -> 已完成 (24569ms): 本地 CLI Magpie 已连通。
STEP claude turn2(tool) -> 已完成 (72962ms): MAGPIE_TOOL_OK
STEP create codex session via Magpie
STEP codex turn1 -> 已完成 (14173ms): 本地 CLI Magpie 已连通。
STEP codex turn2(tool) -> 已完成 (32118ms): MAGPIE_TOOL_OK
PASS real Magpie phase: agents=2 rejects recorded
PASS fake Magpie auth_required: Magpie 拒绝了连接，请在 Magpie 中检查访问权限。
PASS fake Magpie missing model: sessions=0 error=...MagpieError: 请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。
LOCAL_CLI_MAGPIE_DESKTOP_PASS
```

落盘事实（来自 `electron/magpie-desktop-result.json` 与临时 profile 的 `cli-sessions/`）：

| 项 | Claude Code | Codex |
|---|---|---|
| `meta.model`（数据库） | `691/deepseek/deepseek-v4.1-flash-1214-free`（原始 ID，无 `[1m]`） | 同左 |
| 轮次 / 状态 | 2 轮 / completed | 2 轮 / completed |
| 第 1 轮文本（耗时） | 已完成，`本地 CLI Magpie 已连通。`（24.6s） | 已完成，同左（14.2s） |
| 第 2 轮工具（耗时） | 已完成，`MAGPIE_TOOL_OK`（73.0s，`Bash`） | 已完成，`MAGPIE_TOOL_OK`（32.1s，`command_execution`） |
| JSONL 事件 | 10 条：`message_start×2`、`content_delta×4`、`tool_use_start×1`、`tool_use_end×1`、`message_end×2`，seq 连续 | 8 条：`message_start×2`、`content_delta×2`、`tool_use_start×1`、`tool_use_end×1`、`message_end×2`，seq 连续 |

- 旧凭据哨兵：启动进程 env 预置 `ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL=http://127.0.0.1:1`、`OPENAI_API_KEY`、`CODEX_API_KEY`，两 CLI 仍经 Magpie 成功（未回落旧凭据）。
- 真实 Magpie 目录下 spawn 前失败：空模型 → 「请从 Magpie 当前目录选择聊天模型。」；不在目录模型 → 「请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。」；会话数 2 → 2。
- 假 Magpie（`XDG_CONFIG_HOME` 临时 `settings.json` 指向临时端口）：
  - 401 → 状态卡 `auth_required`、文案「Magpie 拒绝了连接，请在 Magpie 中检查访问权限。」、创建/模型下拉禁用、IPC 同文案拒绝、会话 0；
  - 目录仅 `fake/other-model` → 模型下拉无免费模型，`createSession(免费模型)` 报「请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。」、会话 0。
- 截图见证据目录 `electron/electron-magpie-*.png`。

## 五、未验证项与已知边界

- **真实 Electron 中「Magpie 完全未运行」**：本机真实 Magpie 正在运行（0.1.6651），无法在不动用户进程的前提下制造全端口不可达；该分支（`unavailable` 文案、离线禁用、`magpie_unavailable` 错误事件）由 `magpieDiscovery.test.ts` 与 `cliSessions.test.ts` 单测覆盖；真 Electron 用假 Magpie 401（`auth_required`）与目录缺模型覆盖「spawn 前明确失败、不创建会话」。
- **平台**：仅在 Windows x64 实测；macOS / Linux 未验证。
- **Codex catalog**：按拍板接受 fallback metadata warning，不生成 catalog；未验证生成 catalog 后的行为。
- **界面覆盖**：renderer 自动化覆盖三页（状态卡、离线/空目录禁用、目录选择、旧模型保留报错、档位按目录生成）；未逐像素视觉回归。
- **P6**：全量 `apps/desktop lint` 既有约 120 条未格式化错误清理与 `maxRunning` 设置界面为后续独立提交，不在本文范围。

## 六、Success Criteria / Validation Criteria 对照

### Success Criteria

| ID | 成功条件 | 状态与证据 |
|---|---|---|
| SC1 | 只读发现本机 Magpie：settings 端口 → 3425、loopback、身份校验、目录投影、超时/预算/缓存、拒绝重定向、401 不换端口；边界仅 GET `/api/hello` 与 `/v1/models` | ✅ `magpieDiscovery.test.ts` 13 passed（含共享 fixture 29 例连接状态）；Python 共享契约 87 passed |
| SC2 | 模型强制来自 Magpie 当前目录：空/不在目录/老会话明确报错、不自动替换、不回落原生默认 | ✅ `cliSessions.test.ts`「Magpie 模型目录校验」3 tests；`cliWork.test.ts`/`cliSchedules.test.ts` 各 1；UI 测试 5 个新增用例；Electron 真实拒绝 2 例 |
| SC3 | 凭据隔离：provider 模式清旧 `ANTHROPIC_*`/`OPENAI_*`/`CODEX_API_KEY`，继承 `CLAUDE_CONFIG_DIR`/`CODEX_HOME`；Claude 内联 `--settings`，Codex `-c`（普通/resume/fork）；数据库存原始 ID，`[1m]` 仅传参 | ✅ `cliAdapters.test.ts` Magpie 5 tests；`cliSessions.test.ts` `[1m]` 装饰用例；Electron 哨兵凭据下两 CLI 成功 |
| SC4 | 档位按目录生成：Claude 交集（low/medium/high/xhigh/max），Codex 全部（含 ultra）；会话/助手/自动化统一 | ✅ `magpieDiscovery.test.ts` `effortOptionsFor`；`cliSessions.test.ts` codex ultra + 档位变化失败；`cliWork.test.ts`、`cliSchedules.test.ts`；UI 助手/自动化档位测试 |
| SC5 | 三处界面模型目录 Select + 连接状态卡片（版本/模型数/刷新/错误文案）；离线或空目录禁止提交；旧选择标「不在当前目录」 | ✅ `LocalCliPage.test.tsx` 12 tests、`LocalCliAutomation.test.tsx` 6 tests、`LocalCliWork.test.tsx` 6 tests（24 passed）；Electron 截图 `electron-magpie-*.png` |
| SC6 | 目录不可用/模型不在目录时 spawn 前失败、不回落旧凭据 | ✅ 单测（unavailable + 队列失败暂停 + 恢复重试）；Electron 真实目录缺模型拒绝 + 假 Magpie 401/缺模型拒绝；「真未运行」见未验证项 |
| SC7 | 文档与索引同步、证据留存、本地提交（P6 独立提交） | ✅ 本文 + `docs/索引.md`；证据目录 `local-cli-magpie-evidence-20261221/`；P5 本地提交；P6 另提交 |

### Validation Criteria（命令 + 真实输出 + exit code）

| ID | 命令 | 真实输出摘要 | exit |
|---|---|---|---|
| V1 | `pnpm -C apps/desktop typecheck` | `tsc --noEmit` 无报错 | 0 |
| V2 | `pnpm -C apps/desktop exec vitest run src/main/__tests__/magpieDiscovery.test.ts src/main/__tests__/cliAdapters.test.ts src/main/__tests__/cliSessions.test.ts src/main/__tests__/cliWork.test.ts src/main/__tests__/cliSchedules.test.ts src/main/__tests__/localCliService.test.ts src/main/__tests__/localWorkService.test.ts` | `Test Files 7 passed (7)` / `Tests 76 passed (76)` | 0 |
| V3 | `pnpm -C apps/desktop exec vitest run src/renderer/pages/local-cli/__tests__` | `Test Files 3 passed (3)` / `Tests 24 passed (24)` | 0 |
| V4 | `pnpm conformance` | `apps/desktop conformance: PASS (36/36)`、`apps/admin 37 passed` | 0 |
| V5 | `pnpm -C apps/desktop build` | `✓ built in 48.32s` | 0 |
| V6 | `cd apps/server && uv run pytest tests/test_magpie_shared_contract.py -q` | `87 passed in 3.25s` | 0 |
| V7 | `pnpm -C apps/desktop exec tsx scripts/verify-cli-sessions.ts` | claude/codex 回环各 2 轮 `resumed: true`（provider 路径） | 0 |
| V8 | `pnpm -C apps/desktop exec tsx scripts/verify-cli-adapters.ts` | claude/codex `history matched`（非 Magpie 回环透传未回退） | 0 |
| V9 | `node apps/desktop/scripts/verify-local-cli-magpie-desktop.mjs --evidence=...` | `LOCAL_CLI_MAGPIE_DESKTOP_PASS`（见第四节） | 0 |
| V10 | `python ~/.atomcode/hooks/dev_gate_selfcheck.py` | `DEV_GATE_SELFCHECK_PASS` | 0 |
| V11 | 全量 `pnpm -C apps/desktop exec vitest run` | 877 文件中 874 passed / 6928 tests passed；2 个既有 `Sidebar.*` 文件失败源于并行未提交的 `Sidebar.tsx` 改动（非本次文件），1 个本次自动化用例失败已修复并定向重跑通过 | 1（既有并行改动导致） |

> 说明：V11 全量跑于本次最终修改前；修复后定向重跑 `LocalCliAutomation.test.tsx` 通过（见 V3）。`Sidebar.*` 失败与本次改动无关，未触碰也未带入本次提交。
