# 本地双来源验证与 Magpie-only 历史记录

## 当前验证入口（2026-12-06）

最新需求允许在 AgentCore 内直接添加供应商，与 Magpie 自动发现并存。当前标准、复现命令和结果统一记录在 [直连供应商与界面精简](local-provider-ui-change.md)。当前最终验收未通过；不要使用本页历史测试数替代本轮结果。

## 历史：Magpie-only 阶段验证

**以下全部记录属于需求修订前。** 「无供应商表单」「拒绝本地供应商写入」是旧阶段的行为，不是现行期望。历史成功、失败及安全限定原样保留；后续双来源修改需重新构建并验证。

历史日期：2026-12-06。分支：`dev/personal`；基线：`8f5f08eef2da6110d8e9785eebe2a53cb883d939`。改动留在工作区，未 commit/push。方案及逐项 Success Criteria / Validation Criteria 见 [接入方案](magpie-local-integration.md)。

## 范围和安全边界

- 实测平台仅 Windows 11 x64；Node 24.18.0、仓库固定 pnpm 10.28.1、Electron 42.9.0。
- Magpie 独占供应商、账户、Key、上游、路由与 fallback。AgentCore 自动发现已运行的本机 Magpie，不增加地址、端口、Key、协议表单，不改变共享 Magpie 配置。
- 使用独立的一次性测试 profile、真实 PostgreSQL/API、操作系统加密和普通产品用户；不读取或迁移已安装用户的资料、旧供应商秘密，不绕过 JWT/CSRF。
- 真实 Magpie 仅执行身份与目录只读请求。没有执行付费或费用不明的模型推理。
- 证据位于仓库外 `../magpie-validation-20261206/`。该目录含一次性加密 profile 和私有运行日志，**不得整体打包、上传或分享**。本记录不包含凭据、模型 ID 列表或私有 profile 内容。

## 本轮判定

| 目标 | 结果 | 证据边界 |
|---|---|---|
| 自动发现、目录、状态与刷新 | ✅ | 真实 Magpie 0.1.4916，30 个聊天模型；无手填供应商表单 |
| 本地身份、持久化和安全边界 | ✅ | 真实 PG/API 共 11 项；401/403、Host/Origin、重启身份与认证状态、对话/文件、正常关闭 |
| 原始模型 ID 数据库存储 | ✅ | 主/worker 均 2048 字符原样往返；2049 字符 SQLSTATE 22001；测试事务回滚 |
| 本地出口、协议、故障与流语义 | ✅ 测试范围内 | 后端 297 项与独立变异；不等同于真实模型端到端推理 |
| Windows 编译态 Electron | ✅ | 真实界面 5 项检查，实际刷新与数据库交互，已查看截图 |
| Windows 解包 EXE | ✅ 有限定 | 副本 manifest-only QA，真实 app.isPackaged、捆绑 API/PG，7 项检查 |
| 捆绑 Sidecar | ✅ initialize 范围 | 真实进程与 JSON-RPC initialize；没有模型 turn |
| 类型检查 / 打包 | ✅ | tsc exit 0、desktop-local 构建 exit 0、生产依赖收集器 pnpm 10.28.1 |
| 真实模型推理 / 工具 turn | ❌ 未执行 | 未授权费用不明调用；不以目录成功替代推理成功 |
| 严格离线 | ❌ 未证明 | strict_local fail-closed 测试通过，但无 OS 全量出站验收 |
| 完整备份、降级、恢复 | ❌ 未验证 | 真实新库 migration 不等同于 backup/downgrade/restore |
| NSIS 安装、卸载、升级 | ❌ 未验证 | 本次仅构建并运行解包 EXE 副本，不是未改动安装器验收 |
| 全量 hosted/server 回归、其他平台 | ❌ 未验证 | 不把针对性回归外推为完整兼容性认证 |

## 复现条件

以下命令使用 PowerShell；各代码块为可单独运行的命令。仓库路径为 `C:\Users\C\AgentCore-markdown-mainline-20261205\source`。依赖、API/Sidecar bundle 和解包目录已按方案生成。真实运行脚本只创建自己的新 profile，只停止自己拥有的进程；18474/18475 被占用时应拒绝启动，不结束其他服务。

### 后端针对性回归

工作目录：`source/apps/server`。

```powershell
Set-Location 'C:\Users\C\AgentCore-markdown-mainline-20261205\source\apps\server'
```

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_magpie_*.py tests/test_local_*.py -q
```

实际输出（`final-focused-backend.log`）：

```text
297 passed in 56.43s
exit code: 0
```

该次命令与此前 138、105 项运行存在重叠，不能相加为独立测试总数。

### 桌面针对性回归与类型检查

```powershell
Set-Location 'C:\Users\C\AgentCore-markdown-mainline-20261205\source\apps\desktop'
```

```powershell
corepack pnpm@10.28.1 exec vitest run src/main/__tests__/local-runtime.test.ts src/main/__tests__/updater.manualOnly.test.ts src/renderer/pages/more/__tests__/MagpieSettings.test.tsx src/renderer/services/__tests__/magpie.test.ts
```

```text
Test Files  4 passed (4)
Tests       43 passed (43)
exit code: 0
```

来源：`final-focused-desktop.log`。仍有既有 `MODULE_TYPELESS_PACKAGE_JSON` 提示，不宣称零警告。

```powershell
corepack pnpm@10.28.1 exec tsc --noEmit
```

```text
(no stdout/stderr)
exit code: 0
```

来源：`final-typecheck.log` 为空；执行任务的退出状态为 0，不能只用空文件判断通过。

### 真实 PG/API、重启与长度边界

工作目录仍为 `source/apps/desktop`。

```powershell
corepack pnpm@10.28.1 exec tsx scripts/verify-local-runtime.ts C:/Users/C/AgentCore-markdown-mainline-20261205/magpie-validation-20261206
```

实际 PASS 行（`local-runtime-boundaries-green.log`；省略 PowerShell 首次加载模块的 CLIXML progress，不隐藏失败）：

```text
PASS real_postgresql_migrations_api_ready_and_token_login
PASS ordinary_product_user_not_admin
PASS real_cookie_identity_handshake_supplies_csrf
PASS unauthenticated_and_missing_csrf_rejected_valid_csrf_write_201
PASS real_authenticated_filesystem_write_and_read
PASS host_and_origin_guards_reject_untrusted_requests
PASS graceful_api_and_pg_ctl_shutdown
PASS restart_preserves_identity_conversation_asset_logout_and_password_change_without_autologin
PASS postgres_2048_opaque_main_worker_roundtrip_2049_rejected_transaction_rolled_back
PASS one_persisted_user_one_migration_head_no_reseed
PASS second_clean_pg_shutdown_data_retained
exit code: 0
```

该脚本使用真实 UUID 与自身生成的 `identity.json` 对照，不只比较字段存在性。2048 字符值包含 `route/group/`，主/worker 均原样读回，provider_id 均为 null。2049 字符更新必须触发 22001；最后回滚事务，不保留边界测试行。

**保留的失败**：`local-runtime-final.log` exit 1，原测试误用令牌响应中不存在的 `user.user_id`，导致插入 user_id 为 null。实际契约为 `user.id`。已修正夹具，增加 UUID 格式、marker 和重启 ID 相等断言，再运行上述 11 项。旧 `local-runtime-raw-http.log` 的精确身份相等检查不足，不再作为该项证明。没有为此修改产品认证代码或放宽数据库约束。

### Windows 解包构建与真实 EXE

已有完整 API、Sidecar 和 renderer bundle 的情况下，本次实际重新打包命令：

```powershell
node scripts/package-local.mjs --dir --output=release/local-validation-20261206
```

`unpacked-local-latest.log` 的关键输出：

```text
LOCAL_PACKAGE_MANAGER=10.28.1
resolvedPackageManager=pnpm
searching for node modules pm=pnpm
LOCAL_COLLECTOR_PNPM=10.28.1 production_list_observed=true
LOCAL_PACKAGE_PASS resources_present=true global_package_manager_unchanged=true
exit code: 0
```

```powershell
node scripts/verify-local-electron.mjs C:/Users/C/AgentCore-markdown-mainline-20261205/magpie-validation-20261206 --packaged-dir=release/local-validation-20261206/win-unpacked
```

`electron-packaged-sidecar.log`：

```text
PASS native_electron_isolated_profile_and_sandbox
PASS real_magpie_settings_without_supplier_form
PASS refresh_button_reads_authenticated_real_connection_state
PASS native_cookie_csrf_and_real_database_write_read
PASS bundled_sidecar_real_initialize_without_inference
PASS local_updater_ipc_registered_without_network_updates
PASS no_inference_or_uncaught_renderer_error
LOCAL_ELECTRON_PACKAGED_PASS checks=7 database_stopped=true
exit code: 0
```

已查看 `electron-packaged-magpie.png`：真实服务商设置界面显示连接正常、30 个模型、Magpie 0.1.4916、刷新按钮和本地部署不等于离线的说明，没有供应商地址/Key 表单。

**QA 限定**：脚本复制解包目录，仅修改副本 package.json 的 main 以接入官方 Playwright loader，并在产品 main 执行前隔离 appData、documents、日志与临时目录；不伪造 app.isPackaged、不替换 renderer。原始 manifest 与 main/preload/renderer 入口 hash 不变；副本上述入口也不变，manifest 除 main 外相同。不是对全树的密码学验证，不是原封不动安装器验收。

结果 JSON 中 `page_errors=[]`、`magpie_state=ready`、`magpie_model_count=30`、`database_stopped=true`。0 推理/0 外部请求计数仅覆盖 Electron session webRequest guard，**不是 Python/Magpie 全进程网络抓包或离线证明**。Sidecar probe 只执行 initialize，不传推理票，不执行模型请求。

编译态的同一脚本（不带 packaged-dir）另有 `electron-local-updater-fix.log`：`LOCAL_ELECTRON_PASS checks=5 database_stopped=true`，exit 0，实际截图亦已查看。

## 缺陷回归与变异

| 因果检查 | 真实结果 | 证据 |
|---|---|---|
| 网关策略、完整 ID、目录范围、协议中性、禁止重试/旧出口等 | baseline/restored exit 0；12/12 mutants killed，活动源码未改 | `mutation-suite-final.log` |
| debate 本地默认模型与显式选择 | 17 mutants killed，活动文件 SHA 不变；独立回归 105 passed | `debate-mutation.log`、`debate-post-format.log` |
| PG namespace constructor、native 路径、冷 ESM race | baseline/restored exit 0；3/3 mutants killed，不预热 native 缓存 | `postgres-cold-mutations.log` |
| rendererDir 编译态判断 | 实际生产选项 4 种情况；2/2 mutants killed | `renderer-origin-mutations.log` |
| packaged-local updater IPC | 原失败保留；baseline/restored exit 0；移除 local guard 变异 exit 1 | `local-updater-red.log`、`local-updater-mutation.log` |
| 分块日志脱敏与 UTF-8 | baseline/restored exit 0；逐 chunk 解码变异 exit 1 | `runtime-log-mutation.log` |

可重复运行的生产源码副本变异（工作目录 `source/apps/desktop`）：

```powershell
node scripts/verify-local-renderer-origin.mjs
```

```powershell
node scripts/verify-local-updater.mjs
```

PG 冷加载变异的精确选项见保留脚本 `scripts/verify-local-postgres-bundle.mjs`；不能用预热 native 的 import 冒充冷启动验证。网关变异入口为仓库根 `scripts/validate_magpie_mutations.py`，使用实际 API venv 运行。上述独立变异证明相应缺陷能够使测试变红，不代表全量产品验收。

## 生产接线证据

已对实际生产文件执行定向检索，得到 6 处 import 与 6 处调用（不以测试文件或定义数代替接线）：

| 生产位置 | 定义导入 → 实际调用 |
|---|---|
| billing/gate.py | 227 → 232：`magpie_connection.credentials(model)` |
| llm/catalog.py | 542 → 544；639 → 643：`magpie_connection.models()` |
| llm/model_selection.py | 261 → 267：`magpie_connection.credentials(expanded.main.model)` |
| llm/resolve.py | 315 → 318；407 → 409：`magpie_connection.credentials(...)` |

以上路径均位于 `apps/server/agentcore/`。它们对应准入、目录、模型选择和解析，不是只添加孤立 helper。检索原始输出保存为 `production-wiring.log`。

## 方案页面 QA

- 使用 html-plan 的现成 pack 脚本生成 packed/artifact 两种页面，检查 5 个真实源码引用；最终 pack 命令 exit 0，无 pack warning。
- 已在 Ego Lite 浏览器实际打开折叠树及 7 个顶层区块，截图并查看；树深度为 3，顶层为 5 项行为加 shared/scope，未发现页面横向溢出。修正了连接状态图回路标签遮挡，不改变产品代码。
- 期间图示精简后 pack 曾 exit 1，原因是 4 个无出边状态未标 final；已明确图示为单次连接尝试，并标明失败终态后重新打包。失败输出摘录保存在 `html-pack-state-red.log`，文件注明从工具输出恢复，不冒充原始字节日志。
- 内置 preview 工具返回了不匹配的服务配置，因此立即停止该次新建服务；没有将其视为本方案验证。最终页面 QA 使用本机 Ego Lite 的隔离空间与本地 HTML，未修改共享浏览器设置。
- 私有 Magpie Artifact 地址沿用原方案；只有本机可访问，不对外分享。浏览器页面验证不代替产品 Electron/API/PG 验证。

## 其他验证与剩余限制

- 完整 API bundle：`FULL_API_IMPORT_OK modules=18`、`MIGRATION_HEAD=c6a9e2f4b8d1`、`ISOLATED_RELOCATION_OK`、`MISSING_PROTECTED_ENV_REJECTED exit=1`、`MIGRATIONS_AND_ASSETS_OK`、`LOCAL_API_BUNDLE_OK`；外层命令 exit 0。内部 exit=1 是预期的缺配置拒绝，不是被忽略的构建失败。
- 契约生成和校验：268 paths、68 events/payloads、4 kinds、49 error codes；validations OK，exit 0。实际 migration 仅一 head。
- `git diff --check` exit 0；现有 CRLF→LF 提示保留，不修改无关行尾。
- `python -I C:/Users/C/.atomcode/hooks/dev_gate_selfcheck.py` 实际输出 `DEV_GATE_SELFCHECK_PASS`，exit 0。
- 未签收：真实推理、严格离线、完整备份/降级/恢复、NSIS 安装/卸载/升级、全量 hosted/server 回归、macOS/Linux/WSL。没有宣称签名证书或商业分发许可通过。

回退需要匹配代码、配置与 schema/数据备份；不能用旧二进制直接打开不兼容 schema。本次未修改许可证、版权、现有上游 Markdown PR 或用户共享服务，未 commit/push。保留验证脚本和失败记录，不删除数据以获得通过。
