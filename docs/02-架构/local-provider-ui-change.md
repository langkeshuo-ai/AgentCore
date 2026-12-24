# 本地版：直连供应商与界面精简

日期：2026-12-06。状态：代码已在 dev/personal 工作区修改，最终验收未通过。最新完整构建、原生 Electron 11 项和解包 EXE 副本 12 项交互均返回 exit 0。最新组合后端仍为 `1 failed, 478 passed in 194.88s`，exit 1；启动日志测试在原有 45 秒限制超时，根因尚未确诊，未修改限时或断言。最新隔离变异返回 `SNAPSHOT_IMPORTS_OK modules=6`、`DIRECT_MUTATIONS_KILLED=10/10`，exit 0；前后端 baseline/restored 均 exit 0。所有失败记录保留；未 commit/push。

## 授权与范围

用户要求删除消息、消息隐私、订阅入口，精简 Magpie 卡片并恢复自行添加供应商，去掉输入框「统筹」。已确认选择「在 AgentCore 内直接添加」，允许不经过 Magpie 使用所添加的供应商。继续在 dev/personal 实施；保留已有未提交的本地运行时改动。

非目标：不删除历史数据，不修改支付或共享 Magpie 配置，不迁移安装版旧 Key，不绕过登录/CSRF/所有权，不提交或推送，不调用付费或费用未知的真实推理。

## Success Criteria

- SC1：本地版不显示消息、消息隐私、订阅入口；路由、命令面板及错误/用量链接无悬空入口。历史 IM/订阅数据不删。
- SC2：空草稿与已有会话的更多菜单不再显示「统筹」；不删除历史 delegate_mode 或后台编排能力。
- SC3：服务商页面保留紧凑 Magpie 状态、版本及刷新，显示原有新增/编辑供应商表单；不新增解释段落。
- SC4：新供应商复用现有加密存储、预设、URL/Key 校验与用户所有权。列表仅返回遮罩；保存不自动发出推理探测。
- SC5：本地模型目录、能力主/工作模型、准入、凭据解析、工厂、后台调用与 Sidecar 代理支持明确选择的 BYOK，Magpie 自动发现仍可用。
- SC6：选定来源失效、删除或不可解密时明确报错，不静默换 Magpie、其他供应商或平台 Key。strict_local 仍拒绝不能证明本地的路由；平台凭据仍禁用。
- SC7：相关回归、类型检查、构建、隔离资料真实界面交互与关键链路变异验证有真实结果。无法验证项明确列出，不复用旧任务的测试数作本次证据。

## 当前架构与验证边界

用户设置 → 原有 ModelKeyForm → 已认证供应商 API → KeyEncryptor/用户所属行 → 模型目录/能力选择 → 准入与网络策略 → 明确选定 BYOK 或 Magpie → 原有协议分派。

- Magpie：`origin=magpie`、`provider_id=null`、`@magpie/<完整不透明ID>`；不按原始 ID 的斜杠、UUID 或厂商前缀猜来源。
- 直连：`origin=byok`、明确的本人 `provider_id`、`@byok/<provider_id>/<原始ID>`。凭据内部标记为 `source=user`，不与模型配置的 `byok` 枚举混淆。
- 主模型、worker、后台、Sidecar API 代理及显式 delegate/debate 保留来源。fallback TurnProfiles 保留主来源；同名模型参数比较 model/origin/provider_id，避免跨来源泄漏。
- 所选源缺失、删除、不可解密时失败，不默换付费方；本地平台凭据禁用。`magpie_managed` 才允许已选直连；严格/未知策略拒绝，包括无法证明下游本地的 loopback 服务商。
- UI 使用构建标记及状态缓存判别本地；状态请求失败不恢复托管入口。移除只作用于本地 UI/路由，不删除后台编排能力或历史数据。

最新真实 Electron run 3 使用新建独立资料，取消、新增、编辑、删除、Magpie 刷新、真实 cookie/CSRF 与数据库读写、两个输入位置、导航/直接路由、updater IPC 和无未捕获 renderer 错误均通过。已目视供应商和输入框截图。最新解包 EXE 的一次性副本另有 12 项通过记录，包含内嵌 Sidecar 真实初始化；原包和副本产品 bundles 保持不变，只有副本 manifest.main 改为 QA 引导入口。已目视该副本供应商和输入框截图。两种原生结果均不证明安装器、真实推理或全进程严格离线；两轮原生失败证据仍保留。

## 开源证据与复用决策

开源检索证据（2026-12-06 再次复核，仅含公开包名）：

- GitHub 检索 `site:github.com/tanstack/query license MIT tanstack query`，命中官方仓库 `https://github.com/tanstack/query` 与 `https://github.com/tanstack/query/blob/main/LICENSE`；仓库用途为异步服务端状态管理，许可证为 MIT。
- npm 检索 `site:npmjs.com/package/@tanstack/react-query repository license MIT`，命中包页面 `https://www.npmjs.com/package/%40tanstack/react-query?activeTab=readme`；页面列出 Repository `github.com/tanstack/query`、License `MIT`。此前 npm registry 查询的仓库与许可证结果一致。
- 复用决策：不新增表单依赖或 SDK。仓库 ModelKeyForm 已使用 React 状态与现有 UI 组件，服务商页面已使用 `@tanstack/react-query`，后端已有 LlmProviderService、KeyEncryptor、厂商预设及协议分派。恢复并接通这些现有实现，不另造供应商层、状态库或加密格式；不修改既有许可证或版权。
- 收尾来源复核：再次打开 GitHub LICENSE，确认其 MIT 标识；npm 包页面本次经网页工具读取不可用。此前已取得的 npm 检索记录保留，本次读取失败不计作新的 npm 复核成功。

本地复用位置：apps/desktop/src/renderer/components/llm/ModelKeyForm.tsx；pages/more/ProviderSettings.tsx；hooks/useLlmProviders.ts；apps/server/agentcore/llm/provider_service.py、resolve.py、factory.py、model_profiles.py、catalog.py。

## Validation Criteria

- VC1：前端定向 Vitest，覆盖移除项、直连表单、Magpie 共存、保存无自动付费探测。
- VC2：后端定向 pytest，覆盖 CRUD/加密遮罩/所有权、来源选择、策略与无平台回退、主/工作/后台/代理。
- VC3：tsc --noEmit；相关格式/静态检查；desktop-local 实际构建。
- VC4：更新并运行已有隔离 Electron 验证脚本；点击新增/取消/刷新；检查导航和输入菜单；截图并目视。仅假 Key/本机捕获端点，不读取真实用户资料。
- VC5：关键接线生产 import+call 证据至少两处，连同行为测试；关键防回退/来源分派变异应使回归失败，恢复后重跑通过。
- VC6：git diff --check 与 python C:/Users/C/.atomcode/hooks/dev_gate_selfcheck.py；保留命令、stdout/stderr、exit code 及失败日志。
- VC7：文档和本地计划反映双来源；旧 Magpie-only 验证保持历史范围，不充作本次验收。

## 回退边界

仅定点撤销本次经核对的代码片段；不自动 git restore/reset/clean，不覆盖此前未提交改动，不动真实数据库/配置/Key。未有用户授权不执行任何破坏性回退。

## 本次结果

证据在 `source/` 外的 `../magpie-validation-20261206/`；其中含一次性加密 profile 和私有日志，**不可整体打包或分享**。下列命令之间存在覆盖重叠，测试数不相加。历史 Magpie-only 结果不证明本次修改有效。

| 验证 | 当前真实结果 | 证据及限定 |
|---|---|---|
| 前端定向回归 | ✅ `11 files / 189 tests`，exit 0 | `direct-ui-final.log`；含本地/托管兼容、供应商保存不自动探测、手册及错误链接。保留既有模块类型与 React act 警告，不代表全量 UI |
| 来源/直连针对性后端 | ✅ `176 passed in 64.81s`，exit 0 | 当前功能定向回归；不等于全部 server 测试 |
| 首轮变异 | ✅ `DIRECT_MUTATIONS_KILLED=10/10`，exit 0 | `direct-mutations-run1.log` 与 `direct-mutations-run1/`；backend/frontend baseline/restored 均 exit 0。该轮早于 runner 导入自检；含自检的最新结果见「最终隔离变异串行复跑」 |
| 最终组合后端（并行运行） | ❌ `1 failed, 478 passed in 242.77s`，exit 1 | `direct-backend-combined.log`；真实 logger 子进程导入超过原有 45 秒；未放宽超时/断言 |
| 原失败测试串行复核 | ✅ `2 passed in 46.24s`，exit 0 | `direct-startup-serial.log`；测试文件未修改。此结果不能冒充完整组合回归通过 |
| 此前变异并行复跑（失败） | ❌ import preflight 60 秒超时，exit 1 | `direct-mutations-final.log`；没有产生新的 10/10 结果。此前错误 cwd 的单独探针失败记录保留；等效 snapshot cwd 探针 `SNAPSHOT_IMPORTS_OK modules=6`，exit 0 |
| 首次最终完整构建 | ❌ relocated Python 导入 120 秒超时，exit 1 | `direct-local-build-final.log`；失败日志保留，不以随后成功覆盖 |
| 最新串行完整构建 | ✅ exit 0 | `direct-local-build-serial.log`：`FULL_API_IMPORT_OK modules=18`、`ISOLATED_RELOCATION_OK`、`MIGRATIONS_AND_ASSETS_OK`、`sidecar import OK`、`sidecar office OK`、`LOCAL_PACKAGE_PASS resources_present=true global_package_manager_unchanged=true`。生成当前 1.0.4 Windows x64 解包目录；保留已有字体、chunk、包元数据等警告，不代表原生交互或安装器验收 |
| 独立 main 导入诊断 | ✅ 探针 exit 0；根因仍未确诊 | `direct-import-diagnostic.log`：`MAIN_IMPORT_SECONDS=42.156`，导入 1882 个模块。两次栈采样位于不同模块的 importlib 文件读取链；不能据此断言死锁、磁盘或杀毒原因，也不放宽原有测试限制 |
| 原生 Electron run 1 | ❌ 3 项后失败，exit 1 | `direct-electron-run1.log`；删除后过早断言。已增加等待行消失；失败证据保留 |
| 原生 Electron run 2 | ❌ 6 项后失败，exit 1 | `direct-electron-run2.log`；供应商新增/编辑/删除、Magpie 刷新、真实 cookie/CSRF 与数据库读写通过。已有会话加载遮罩阻止更多菜单，未强制点击 |
| 修订后的原生 Electron run 3 | ✅ `LOCAL_ELECTRON_PASS checks=11 database_stopped=true`，exit 0 | `direct-electron-run3.log`、`electron-local-results.json`；真实 API/PG，无 renderer stub，sandbox/contextIsolation 保留。新增取消流程，grouped/messages 检查及 reload 后从真实侧栏进入会话，两个 composer 与路由检查均通过。`inference_requests=0`、`blocked_external_requests=0`、`page_errors=[]`、`bundles_unchanged=true`；只覆盖 Electron guard，不是全进程离线证明 |
| 静态检查与交付自检 | ✅ tsc、定向 Ruff、脚本语法、`git diff --check` 均 exit 0；`DEV_GATE_SELFCHECK_PASS`，exit 0 | `direct-tsc-final.log`、`direct-ruff-final.log`、`direct-closeout-8kHKag/git-diff-check.log`、`direct-closeout-8kHKag/dev-gate-selfcheck.log`、`direct-closeout-8kHKag/exit-codes.log`。仅覆盖指定静态检查，不是全仓 lint；保留 Git 的 CRLF→LF 提示。此后仅更新验证记录，并再次检查最终差异 |
| 生产接线 | ✅ 定向检索 exit 0 | `direct-production-wiring.log`：run.py、continue_ceo.py、resume/pipeline.py、crash_delegate.py 均导入并调用 `turn_profiles_for_turn`；后面三处实际调用 `build_turn_router`，不以测试或定义计数 |
| 串行完整后端及最终变异 | ❌ 组合后端 `1 failed, 478 passed in 190.09s`，exit 1；后续变异未启动 | `direct-backend-serial.log`；相同启动测试的另一参数在原有 45 秒限制超时。串行仍失败，不能确定是并行争用。`direct-mutations-serial.log` 未生成，不计为通过 |
| 原生关闭后的串行组合后端 | ❌ `1 failed, 478 passed in 194.88s`，exit 1 | `direct-backend-after-native.log`；此前原生及解包测试均已确认 PG 停止。仍为启动日志测试 `[True]` 的原有 45 秒子进程超时；不再重复盲跑，不以其他通过项抵消 |
| 最新解包 EXE 副本 | ✅ `LOCAL_ELECTRON_PACKAGED_PASS checks=12 database_stopped=true`，exit 0 | `direct-electron-packaged-final.log`、`electron-packaged-results.json`；使用本轮 1.0.4 构建的新副本，含真实 Sidecar 初始化。`product_bundles_unchanged=true`、`bundles_unchanged=true`、`disposable_manifest_only_main_changed=true`、`page_errors=[]`、`inference_requests=0`、`blocked_external_requests=0`；已目视截图 |
| 最终隔离变异串行复跑 | ✅ `SNAPSHOT_IMPORTS_OK modules=6`、`DIRECT_MUTATIONS_KILLED=10/10`，exit 0 | `direct-mutations-after-native.log`、`direct-mutations/results.json`；七项后端与三项前端变异均由指定断言杀死，backend/frontend baseline/restored 均 exit 0，`live_tree_mutated=false`。运行前保留旧结果；不把旧文件充作本轮结果 |
| 本地方案页面 | ✅ pack exit 0；私有页面 version 6；浏览器读取最新证据与截图已核对 | 页面保留 native 11、packaged 12、最新变异 10/10 及组合后端失败。375px 下 `documentWidth=375`、`overflow=false`，代码块可内部滚动；控制台无错误，测试后已恢复桌面尺寸。仅为文档 QA，不替代产品原生验证 |
| 最终交付范围 | ❌ 最终验收未通过 | 组合后端仍有一个启动导入超时，根因未确诊；不以变异、构建或原生通过抵消。无真实推理、全进程严格离线、NSIS 安装/卸载/升级、跨平台或完整恢复验收 |

### 复现命令

以下使用 PowerShell。先在仓库根目录执行；重型任务串行运行。原生脚本使用新建的一次性资料与假 Key，仅对真实 Magpie 做只读身份/目录刷新，不执行推理。

```powershell
Set-Location 'C:\Users\C\AgentCore-markdown-mainline-20261205\source'
```

```powershell
Push-Location apps/server; ./.venv/Scripts/python.exe -m pytest tests/test_magpie_*.py tests/test_local_*.py tests/test_provider_service.py tests/test_model_selection.py tests/test_inference_proxy.py -q --tb=short; Pop-Location
```

```powershell
./apps/server/.venv/Scripts/python.exe scripts/validate_local_direct_mutations.py
```

```powershell
corepack pnpm@10.28.1 --dir apps/desktop exec vitest run src/renderer/pages/more/__tests__/MagpieSettings.test.tsx src/renderer/components/layout/__tests__/AppShell.narrow.test.tsx src/renderer/components/chat/message-input/__tests__/TurnComposer.test.tsx src/renderer/pages/__tests__/MorePage.test.tsx src/renderer/pages/more/__tests__/ProviderSettings.test.tsx src/renderer/pages/more/__tests__/ModelSettings.test.tsx src/renderer/pages/more/__tests__/ModelsSettings.test.tsx src/renderer/pages/more/__tests__/UsageSettings.test.tsx src/renderer/pages/more/__tests__/AboutSettings.test.tsx src/renderer/pages/toolbox/manual/__tests__/primitives.local.test.tsx src/renderer/lib/__tests__/errors.local.test.ts --reporter=dot
```

```powershell
corepack pnpm@10.28.1 --dir apps/desktop exec tsc --noEmit
```

```powershell
node apps/desktop/scripts/bundle-local-api.mjs --build --dir
```

```powershell
node apps/desktop/scripts/verify-local-electron.mjs C:/Users/C/AgentCore-markdown-mainline-20261205/magpie-validation-20261206
```

```powershell
node apps/desktop/scripts/verify-local-electron.mjs C:/Users/C/AgentCore-markdown-mainline-20261205/magpie-validation-20261206 --packaged-dir=C:/Users/C/AgentCore-markdown-mainline-20261205/source/apps/desktop/release/1.0.4/win-unpacked
```

解包路径来自当前 desktop `package.json` 的 1.0.4；必须先确认本次构建成功并生成该目录，不能直接使用同名旧产物。QA 只修改新副本 manifest 的 main；原包和副本产品入口 hash 均须保持不变。Electron session 的 0 推理/0 外部请求只覆盖该 guard，不是 Python/Magpie 全进程抓包或严格离线证明。

```powershell
git diff --check
```

```powershell
python -I C:/Users/C/.atomcode/hooks/dev_gate_selfcheck.py
```

所有未通过项保持未通过。供应商支持不授权代理读取真实 Key、自动发付费探测、改共享 Magpie、清库、提交或推送。
