# AgentCore 本地接入：双来源现行方案与历史记录

## 现行范围（2026-12-06 修订）

以用户后续确认的「在 AgentCore 内直接添加」为准，当前方案不再是 Magpie-only。逐项标准、当前验证及未通过项统一见 [直连供应商与界面精简](local-provider-ui-change.md)。本轮最终验收尚未通过；下文旧阶段的成功记录不能替代本次验证。

- **Magpie 自动发现保留**：AgentCore 只读发现已运行的网关，不增加网关地址、端口或 Key 配置，不管理共享 Magpie 的生命周期或上游设置。
- **用户可自行添加供应商**：复用原有表单、厂商预设、所有者校验和加密存储。AgentCore API 仅按明确选择解密本人供应商凭据；列表遮罩。保存不自动调用付费测试，不导入安装版旧 Key。
- **模型身份始终显式**：Magpie 使用 `origin=magpie`、`provider_id=null`、`@magpie/<完整不透明ID>`；直连使用 `origin=byok`、本人 `provider_id`、`@byok/<provider_id>/<原始ID>`。主模型、worker、后台、代理及显式 delegate/debate 均保留来源；不按裸 ID 的 UUID、厂商前缀或斜杠猜来源。同名模型的参数也按来源及 provider_id 隔离。
- **不静默改变付费方**：所选来源缺失、被删、不可解密时明确失败，不换 Magpie、其他供应商或平台凭据。`magpie_managed` 允许明确选择的直连；`strict_local` 与未知策略拒绝无法证明下游本地的供应商，包括 loopback URL。平台凭据在本地仍禁用。
- **调用边界不变**：Renderer → 已认证本地 API；Sidecar → 窄票 → 本地 API；API 解析用户所选 Magpie 或 BYOK，并沿用已有协议分派。Sidecar 不持有供应商 Key。保持普通产品身份、JWT/CSRF、所有权及 Host/Origin 防护。
- **本地 UI 精简**：移除消息、消息隐私、订阅的导航、直接路由、命令及错误/用量跳转；两个输入位置均无「统筹」。Magpie 卡片只保留紧凑状态、版本、刷新；服务商表单恢复。不删历史 IM、订阅、模型或编排数据，不删除后台多代理能力。托管模式保持原功能。
- **运行时不变**：Electron 只管理自己拥有的 API `18474`、PostgreSQL `18475` 与 Sidecar；构建模式仍为 `desktop-local`。不改许可证，不 commit/push，不做费用未知的推理。

## 历史：Magpie-only 阶段方案及证据

**以下全部章节描述本次需求修订前的 Magpie-only 阶段，不是当前供应商配置规范。** 其中「唯一真源」「拒绝供应商写入」「无表单」仅保留为历史；当前行为以上节及现行标准为准。

历史状态（2026-12-06）：已按用户授权在 `dev/personal` 工作区实施；基线 `8f5f08eef2da6110d8e9785eebe2a53cb883d939`。Windows x64 开发态和解包可执行文件的独立副本均通过真实 Electron、API、PostgreSQL、Magpie 目录及刷新交互验证。以下证据按范围分别记录，不代表所有验收目标均通过。不等待 HTML Respond；未 commit/push，不改变独立上游 Markdown 修复 PR、许可证和版权。

## Success Criteria

目标：个人版业务、身份、数据和执行落本机；Magpie 是供应商、Key、上游、路由和 fallback 的唯一真源。AgentCore 自动发现**已经运行的**本机 Magpie，不让用户填写网关地址、端口、Key 或协议。

非目标：不启动、重启或配置 Magpie；不重写 Sidecar、不建第二套模型网关、不新增供应商表单、不导入供应商秘密、不导出旧 Key、不修改共享 Magpie、不绕过 JWT/CSRF、不更改支付逻辑、不以 mock/preview 冒充真实产品。

下列各项是验收目标，不表示全部通过。当前证据和待验证项见后文。

| ID | 可观测成功条件 |
|---|---|
| S1 | 明确 local profile；缺失或损坏时启动失败，不回读旧 dotenv 或托管 API |
| S2 | 本机真实 PostgreSQL、API、普通产品身份和 filesystem 可初始化、写入并重启保留；不依赖 Podman |
| S3 | 先取 settings.json 中的自定义端口，再试 3425；只有身份正确才读目录；失败有界且不拉起 Magpie |
| S4 | 聊天、worker、标题、压缩及后台模型调用仅经本地 API → Magpie；完整模型 ID 不拆分 |
| S5 | 供应商配置只在 Magpie；本地版旧供应商写入/测试路由拒绝；预置旧环境 Key 也不会回退 |
| S6 | magpie origin、产品 ref、profile、推理准入、后台任务和序列化一致；旧数据不悄悄改模型 |
| S7 | SSE/工具分片/取消/网关故障保留正确语义；网关错误不清产品身份、不重放原推理或工具请求 |
| S8 | 真实 Electron 连接真实本地 API/数据库可用；托管模式回归不被个人版本地行为污染 |

## 关键修订与职责

1. **本地部署与严格离线分开验收**。默认策略为 `magpie_managed`：业务在本机，Magpie 的上游可按其既有配置访问网络，界面必须明确告知。`strict_local` 在请求发送前 fail-closed；不能证明约束覆盖上游和全部 fallback 时，拒绝推理。连接 loopback、目录标签或模型 ID 均不证明完全离线；本次不宣称严格离线通过。
2. **Electron 只管理自己拥有的运行时**。桌面应用拥有 loopback API `18474`、PostgreSQL `18475` 和既有 Sidecar 的生命周期。运行配置使用受保护的 `local.env` 和操作系统加密的 profile。AgentCore 不启动、重启、配置或关闭共享 Magpie，也不修改其开机自启。
3. **本地 API 独占 Magpie 发现、目录和推理出口**。只读解释用户 Magpie `settings.json` 的端口字段，候选顺序为自定义端口、默认 `3425`，去重且不扫描其他端口。先请求 `/api/hello` 并核对 Magpie 身份，再请求默认聊天目录 `/v1/models`（不带 `kind=all`）。没有 CLI 状态接口、运行元数据文件或打开应用 URI 的依赖。
4. **改造穿过准入与模型身份**。不仅修改 provider factory，还包括 billing admission 的本地分支、model_ref/profile/snapshot、代理模型解析与后台模型选择。普通产品用户、JWT、cookie/CSRF、权限和窄作用域推理票继续生效；本地请求不伪装为平台代付或用户 BYOK。

调用路径：UI → 本地 API（普通产品身份、JWT/CSRF、权限、持久化）；UI → stdio Sidecar → 本地 API（窄作用域推理票）→ Magpie → Magpie 的既有模型路由。后台模型调用同样经本地 API → Magpie。Renderer 和 Sidecar 均不持有供应商秘密、不各自配置上游。API 的鉴权代理不是第二套供应商网关。

供应商 URL/Key/账户/上游/路由/fallback 由 Magpie 独占。AgentCore 只保存完整模型 ID、普通产品设置和连接策略；worker 为 null 时跟随主模型。产品模型引用为 `@magpie/<完整不透明ID>`，`origin=magpie`、`provider_id=null`；原始 ID 最长 2048 个字符，不按斜杠、前缀或显示名称猜供应商。旧加密 Key 保留但不使用，不自动迁移、解密或删除。`magpie-agentcore` 是公开应用归属标识，不是供应商秘密或产品认证凭据。

## 实施范围与接口

| 范围 | 最小改造 |
|---|---|
| config/paths、local profile | `AGENTCORE_ENV=local` 是 API 运行模式；专用受保护配置必须存在；不回读托管环境 |
| 桌面 local runtime | Electron 管理自己拥有的 API 18474、PG 18475、随机凭据、数据路径和加密 profile；只停止自己的进程 |
| llm/magpie | 只发现已运行的 Magpie；settings.json 端口 → 3425；身份 → 目录；loopback、有限超时、拒绝重定向和环境代理 |
| model_ref / profile / catalog / schemas | `origin=magpie`、`provider_id=null`、`@magpie/<完整ID>`；原始 ID 上限 2048；无法映射旧选择则要求重选 |
| factory / resolve / model_selection / admission / inference proxy | 本地源显式分支；无 platform/vendor extras；标题、压缩和 worker 不得改道旧供应商 |
| provider service/routes | 本地模式拒绝 create/update/test，不能仅隐藏表单；无供应商配置或秘密导入入口 |
| 设置界面/模型选择/推理错误 | 连接状态、目录模型选择和网络策略；网关错误与产品身份、CSRF、票据错误分开 |
| 完整 API runtime / Sidecar bundle | 完整 API runtime 含业务、数据库迁移和必要资产；既有 subset Sidecar bundle 范围不变，不能代替完整 API |

沿用认证接口和 `GET /v1/users/me/models`。认证后的 `GET /v1/users/me/magpie` 仅返回白名单状态：backend、state、version、model_count、network_policy、message，不返回供应商配置。默认目录只包含聊天模型；`type="model"` 是对象标记，不作为模型种类。缺少 `kind` 时按聊天目录契约处理，显式非聊天或未知 `kind` 不准入。`kind=all` 会带入非聊天目录并可能出现跨种类重复 ID，因此不请求。仅启用当前生产链路明确支持的能力；未知 tools/vision 不猜测。

发现请求为只读，不发推理探测。当前发现代码对单请求设 2 秒超时，总预算 10 秒，成功目录缓存 60 秒、失败缓存 3 秒；认证拒绝不通过另一端口绕过。重新发现或刷新目录不能重放原推理请求、流或工具副作用。内部 endpoint 和目录是可丢弃缓存，不增加用户手填 endpoint/key。

桌面构建模式必须为 **`desktop-local`**；Vite 保留 `local`，不能使用 `--mode local`。这与 API 的 `AGENTCORE_ENV=local` 不同。`apps/desktop/package.json` 中的现有命令如下，命令存在不表示最新构建通过：

| 命令（在 apps/desktop 执行） | 用途 |
|---|---|
| `pnpm bundle:local-api` | 打包完整本地 API runtime 并执行其验证步骤 |
| `pnpm verify:local-api` | 验证已打包的本地 API runtime |
| `pnpm build:unpack:local` | 构建 Windows x64 本地版解包目录 |
| `pnpm build:win:local` | 构建 Windows x64 本地版安装产物 |

## 接入流程与配置项

1. 用户先在 Magpie 管理供应商、账户、模型及路由，并保持 Magpie 运行。AgentCore 不代管 Magpie 的生命周期。
2. 启动本地版后，Electron 打开操作系统加密的独立 profile，启动自己拥有的 PostgreSQL 和完整 API，迁移 schema，并在首次启动创建普通产品用户。
3. API 自动读取 Magpie 的端口字段、核对身份，再获取聊天目录。用户在 AgentCore 选择模型，不填写网关 URL、端口、Key 或协议。
4. 连接失败时显示明确状态，用户可刷新；不清除产品会话，不重放推理，也不回退旧供应商。

| 项目 | 所有者与默认行为 | 是否需要用户填写 |
|---|---|---|
| 桌面构建模式 | `desktop-local` 在构建时固定本地 API origin；托管构建保持原行为 | 否；开发者选择构建命令 |
| API 模式 / 配置路径 | `AGENTCORE_ENV=local`；`AGENTCORE_LOCAL_ENV_FILE` 指向已存在的绝对路径，由桌面进程提供 | 否 |
| profile / 数据目录 | `%APPDATA%/AgentCore Local`；profile 使用 OS 加密，目录使用当前用户 DACL | 否；禁止手工复制秘密到仓库 |
| API / PostgreSQL | loopback `18474` / `18475`；冲突时拒绝启动，不结束占用端口的其他服务 | 否 |
| Magpie 端口 | 只读其既有 `settings.json` 端口字段，兼容 `XDG_CONFIG_HOME`；随后尝试默认 `3425` | 否；不增加 AgentCore 端口配置 |
| 供应商、Key、路由、fallback | Magpie 独占；AgentCore 不导入、复制、解密、迁移或删除旧供应商 Key | 只在 Magpie 管理 |
| 网络策略 | 默认 `magpie_managed`；`LOCAL_NETWORK_POLICY` 可将 app-owned profile 收紧为 `strict_local`；未知值 fail-closed | 正常接入无需填写；严格策略不是离线通过证明 |
| 模型选择 | 完整不透明 ID；worker 为 null 时跟随主模型；目录移除后要求重选 | 选择目录模型，不填写供应商参数 |
| 产品身份与数据库秘密 | 首次生成彼此独立的随机值；已有身份、logout 和修改后的密码在重启后保留 | 不手配；正常产品认证仍生效 |

## 开源复用边界（Open Source First）

- 复用已查阅的 Magpie 官方接入契约 `https://usemagpie.ai/docs/integrate`，不另建供应商注册表、路由真源或协议网关。
- 复用项目既有 httpx、HTTP/SSE provider、Sidecar、JWT/CSRF、PostgreSQL ORM 和 filesystem；完整 API runtime 与 subset Sidecar 分别打包。新增运行依赖为 `embedded-postgres@18.7.0-beta.19`，依赖和 pnpm lock 同步；不自制数据库分发器。
- 复用项目已有 Playwright/Electron、Vitest、pytest、Alembic 和 electron-builder 验证真实接线。包收集器通过 Corepack 使用仓库固定的 pnpm `10.28.1`，不改全局 pnpm、不绕过版本检查。
- 不以 stars、registry latest 或未核实的许可证归属代替测试证据。AgentCore 现有许可证和版权不变。
- Windows x64 是本轮唯一实测目标。macOS、Linux 和跨宿主 WSL 均未验证；不将 Windows 原生结果外推到其他平台。

## Validation Criteria

验收级别 L3；主代理保留命令、真实输出、exit code，并补入最终结果。测试 fixture 只证明其覆盖的生产链路，不冒充真实 Magpie 推理。

| ID | 验证操作 | 判定 |
|---|---|---|
| V1 | 全新/缺失/损坏 local profile；预置旧云环境 | 不回读 dotenv，不连接托管 API，不弱化安全验证 |
| V2 | 初始化真实 PG/API/普通身份，写入对话/文件，关闭并重启 | 数据、身份、logout 和密码变更保留；一个用户、一个 migration head |
| V3 | settings.json 自定义端口、默认端口、假身份、空目录、超时、401/503 | 先身份后目录；有界错误；不启动或配置 Magpie，不付费探测 |
| V4 | 生产主聊/worker/标题/压缩入口接请求捕获；预置旧供应商 Key | Magpie-only 请求；旧平台/供应商请求为零 |
| V5 | 含斜杠/路由组的不透明 ID、长度边界、旧 profile、目录移除模型 | 原始 ID 不变且上限 2048；不静默替换；历史快照不重写 |
| V6 | SSE/工具参数分片、断流、取消、重新发现 | 无重复内容/工具副作用；取消释放上游；网关故障不登出或重放 |
| V7 | 旧供应商写 API、JWT/CSRF、远程地址、redirect、代理环境、恶意 Origin/原始 Host | 明确拒绝；本地能力不变成未鉴权网络接口 |
| V8 | 托管模式回归、桌面类型检查、最新完整 API 导出及 desktop-local 构建 | 托管行为不变；所有最新改动重新验证，历史结果不能代替 |
| V9 | 本地 guard、模型 ID、fallback 和请求重放等变异 | 变异使对应测试失败，恢复后通过；生产定义和调用均有证据 |
| V10 | 原生 Electron 操作真实本地 API/数据库；只读连真实 Magpie | 有实际交互及网络证据；不自动执行付费或费用不明的推理 |
| V11 | strict_local 与云 fallback、未知路由 | 请求前 fail-closed；未证明全部出站约束则不标严格离线通过 |
| V12 | Windows x64 独立运行、数据迁移和回退 | 只报告实际运行的平台和步骤；未运行的平台不标通过 |

### 当前证据与未决验证（2026-12-06）

证据目录相对 `source/` 为 `../magpie-validation-20261206/`。下表记录已给出的真实日志范围，不表示本次文档编辑重跑这些命令。

| 证据 | 已知结果与适用边界 |
|---|---|
| `local-runtime-boundaries-green.log` / `local-runtime-evidence.json` | exit 0，11 项 PASS。真实 PG/API migration、普通非管理员身份、cookie/CSRF、对话和文件读写、401/403、原始 Host 400/Origin 403、正常关闭；重启保留真实 UUID、logout、修改后的密码和数据，且不自动登录；一个用户/一个 migration head。主/worker 的 2048 字符不透明 ID 原样往返、2049 字符以 SQLSTATE 22001 拒绝，测试事务回滚。不是 Electron E2E |
| `local-runtime-final.log`（保留失败证据） | exit 1：补充 SQL 检查最初误用令牌响应中不存在的 `user.user_id`。实际字段为 `user.id`；已修正夹具并增加 UUID 格式、identity marker 及重启后真实 ID 相等断言。旧 `local-runtime-raw-http.log` 的身份相等断言不足，不再作为精确身份保留证据；修正后结果见上一行 |
| `contracts-final.log` | exit 0。268 paths、68 events/68 payloads、4 kinds、49 error codes；契约 validations OK。只证明该次契约生成与校验，不证明推理或当前桌面构建 |
| `scoped-ruff-final.log` | exit 0，`All checks passed!`、`10 files already formatted`；仅检查指定的 Python 改动，不代表全仓 lint |
| `local-api-bundle-latest.log` | exit 0；frozen/hash-lock 导出，18 个完整 API 模块在迁移后的独立 Python 中导入；一个 migration head；缺受保护 env 时按预期拒绝；迁移和资产字节校验通过 |
| `backend-final.log` | exit 0，138 passed；覆盖 Magpie 发现、认证、出口、模型长度/选择、协议/流、本地 profile/HTTP/startup 和 security；不是全部 server 测试 |
| `mutation-suite-final.log` | exit 0，12/12 变异被杀；独立副本 baseline/restored 均 exit 0，未修改活动源码 |
| `debate-post-format.log` / `debate-mutation.log` | 105 passed（格式整理后重跑 exit 0）；17 项独立副本变异被杀，活动源码 SHA 不变；两项证据分开记录 |
| `frontend-final.log` / `prompt-catalog-final.log` | 分别 exit 0：13 files/179 tests；1 file/44 tests。不同命令的结果不冒充全量前端回归 |
| `main-runtime-final.log` / `desktop-typecheck-latest.log` | 分别 exit 0：2 files/23 tests；`tsc --noEmit`。不等于原生桌面验收 |
| `runtime-log-mutation.log` | exit 0；真实日志 helper baseline/restored 均 exit 0；逐 chunk 解码/脱敏变异 exit 1；UTF-8 与跨 chunk 秘密回归通过 |
| `magpie-readonly-final.log` | exit 0；真实 Magpie 0.1.4916，`ready`、30 个聊天模型、0 次推理。只验证身份和目录，不展示 ID 或秘密 |
| `postgres-bundle-red.log` / `postgres-cold-mutations.log` | 原失败 exit 1 保留。修复本地 Rollup interop、native 路径与冷启动 ESM race 后，冷 Electron baseline/restored exit 0，3/3 变异被杀，活动 bundle 不变；未用预热模块缓存掩盖 race |
| `renderer-origin-mutations.log` | exit 0，实际 `new LocalRuntime` 选项 4 种情况通过；旧 `!is.dev` gate 和忽略 dev-server URL 两个变异被杀，源码未变。编译态不再因缺少 rendererDir 返回 404 |
| `local-updater-red.log` / `local-startup-regressions.log` / `local-updater-mutation.log` | 先观察 packaged-local IPC 用例失败，再修复。15 项针对性测试通过；禁用 local guard 的变异 exit 1，baseline/restored exit 0。local 模式仍注册安全 no-op updater IPC，不联网更新；托管 updater 原测试保留 |
| `desktop-typecheck-updater-fix.log` / `desktop-local-updater-fix.log` | `tsc --noEmit` 和最新 `electron-vite build --mode desktop-local` exit 0；构建仍有原有字体、Browserslist、模块类型及 chunk 提示，不宣称 warning-free |
| `electron-local-updater-fix.log` | exit 0，5 项真实 Electron 检查；真实 Magpie 状态、刷新按钮、cookie/CSRF、数据库写读、无页面异常；0 推理/0 外部请求，原入口文件不变，关闭后 PG 停止；已查看实际截图 |
| `unpacked-local-latest.log` | exit 0；实际 production dependency collector 使用 pnpm 10.28.1；API、Sidecar、renderer、rg、7z 和 Windows PG 二进制齐全，无 Vitest 混入；全局 package manager 未改。不是 NSIS 安装验收 |
| `electron-packaged-sidecar.log` / `electron-packaged-results.json` | exit 0，7 项真实解包 EXE 检查。`app.isPackaged=true`，捆绑 API/PG 和 Sidecar 真实 initialize 握手通过；Magpie 0.1.4916/30 个聊天模型；刷新、cookie/CSRF、数据库写读、禁用 updater IPC、沙箱通过；页面异常为零，PG 正常关闭；已查看截图 |
| `final-focused-backend.log` | exit 0，`297 passed in 56.43s`；运行全部 `test_magpie_*.py` 和 `test_local_*.py`，不是全量 server 回归，不与此前重叠命令相加 |
| `final-focused-desktop.log` / `final-typecheck.log` | exit 0；4 files/43 tests（runtime、updater、Magpie service/settings）；`tsc --noEmit` exit 0、正常无输出。保留模块类型 warning，不宣称全仓零警告 |

打包态 QA 复制整个解包目录到新的独立目录，仅将**副本**的 package.json `main` 改为 QA bootstrap，以接入官方 Playwright loader 并在生产主进程加载前隔离 appData。未伪造 `app.isPackaged`，未替换 renderer 或产品入口 bundle；原始 package manifest 和入口 hash 保持不变，副本 manifest 除 `main` 外相同。这是带 manifest-only 驱动的解包可执行文件验收，不能写成原封不动安装器验收。

GUI 日志中的 0 推理/0 外部请求是 Electron session webRequest guard 的观测范围，不是 Python/Magpie 进程的 OS 全量抓包，也不证明严格离线。Sidecar 检查只执行真实 initialize，不执行模型 turn。

仍未验证：真实模型推理、完整 backup/downgrade/restore、NSIS 安装/卸载和升级、原封不动安装器启动、全部 server/hosted 回归、严格离线、其他平台。不执行付费或费用不明的调用，不迁移已有用户资料。

完整复现命令、输出和 exit code 见 `magpie-local-validation.md`。debate 改动已接回同一工作区并复核。未运行或失败的验收保持未通过。

## 回退与边界

本次实现和文档均不 commit/push；实现改动继续保留在用户分支工作区。回退前停止 AgentCore 自己拥有的进程，备份对应用户数据和 schema，再恢复匹配代码/配置；不清库、不修改用户 Magpie、不删除旧 Key、不结束其他服务。旧二进制不能直接打开不兼容 schema。

本方案不依赖历史目录成功记录、未存在的 CLI/元数据接口或打开应用 URI。已授权实施不因 HTML 反馈界面而等待；主代理继续实施、修复和验证，并按最新真实结果更新证据。
