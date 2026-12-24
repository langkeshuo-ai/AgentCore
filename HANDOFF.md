# 会话表面开发交接

## 2026-12-23 Magpie 原生协议分流修复

- **真实根因**：Magpie `/v1/models` 行带 `native_endpoints`；部分模型仅声明 `/v1/responses`，但 `factory.build_provider` 对 `source=magpie` 固定构造 `OpenAICompatibleProvider`，请求硬编码 `/chat/completions`，上游 404 被误报为 `MagpieError("incompatible")`。
- **修复**：`magpie.py` 新增 `native_endpoints()` 与只读缓存的 `cached_native_endpoints()`，`MagpieError` 支持透传 `upstream_status`；新增 `provider/magpie_dispatch.py` 按目录端点懒分流 `/v1/responses` 与 `/v1/chat/completions`；`responses.py` 允许本地 Magpie 构造，状态 401/403 → `auth_required`、408/429/5xx → `unavailable`、其余 3xx/4xx → `incompatible`（均携带 `upstream_status`），传输错误映射 `unavailable` 且 gateway-owned 不重试；`openai_responses.py` 对 Magpie 使用 `WireDialect()` 干净形态（保留 temperature、不注入 reasoning）；`openai_compatible.py` 408 归入 `unavailable` 并携带 `upstream_status`；`factory.py` 改用分流 provider。不从模型 ID 猜测协议，Magpie 状态/传输错误均不自动重试。
- **复审修复（F1-F4）**：F1 responses-only 传输错误只发 1 次并抛 `MagpieError("unavailable")`；F2 opaque 模型 ID 的 Responses payload 不再推断方言；F3 状态测试同时隔离两叶并新增 probe/probe_tools/stream/close 与传输错误回归；F4 3xx 映射与文档对齐、`NEW_FILES.txt` 文本清理。
- **验证**：`test_magpie_protocol_dispatch.py + test_magpie_protocol_boundary.py` RED 7 failed/42 passed exit1 → GREEN 49 passed exit0；扩展回归 211 passed exit0；`ruff check` exit0。日志与备份在 `tmp/magpie-protocol-20261223/`（`red-fix.log`/`green-fix.log`/`regression-fix.log`/`ruff-fix.log`，`backup-fix/`）。
- **状态/下一步**：仅源码、测试与文档；未 commit/push/安装/重启活动实例，未调用真实 provider。下一步由独立复审复核 F1-F4；后续如需生效需按既有流程构建并切换本机包。

## 2026-12-20 旁聊通讯改为后台（参考 Claude Code side chat）

- **目标**：旁聊与主对话的通讯默认在后台完成，不再把「[自动同步资料…]」当用户消息刷进两边聊天；只有用户在旁聊里明确发起的任务消息才是可见真实回合。
- **后端上下文**（`apps/server/agentcore/conversation/history.py`）：`load_chat_context` 对 `side_chat_owner_id` 非空的旁聊返回「主对话只读窗口 + 旁聊自身窗口」（assistant 边界注记分隔）；`_fold_history_messages` 跳过 `usage.side_chat_delivery` 自动同步资料行；主对话/已脱离/主对话缺失时保持原窗口。
- **自动同步默认关闭**（`auto_delivery.py::_policy`、`api/routes/conversations/deliveries.py` 状态默认）：缺省 `enabled=False`，旁聊菜单显式开启仍可投递；`messages.py::_project_message_detail` 把资料行投影为 `origin=side_chat_delivery`，桌面 `lib/sideChatMaterial.ts` 在聊天流隐藏（`MessageList` 使用 `filterTimelineMessages`）。
- **验证**：`tests/test_side_chat_context.py` 7 passed（旁聊窗口含主对话、资料行被跳过、主对话不变、owner 缺失/删除回退、origin 投影）；`test_side_chat_auto_delivery_unit.py` 35 passed（含默认关闭新用例）；`test_side_chat_auto_delivery_migration.py` + `test_sidecar_chat_history.py` 共 21 passed；`test_compaction.py` 91 passed；`tsc --noEmit` exit0、Biome 3 文件 exit0；前端 `sideChatMaterial.test.ts` 2 passed、`messages.toMessage/loadLatestWindow` 36 passed；Ruff check 通过。
- **未做/下一步**：主会话 AI 主动「开旁聊交代任务」的工具（主会话 → 旁聊建会话+发任务+起回合）尚未新增；当前例外路径是用户在旁聊里亲手发的任务消息（可见并启动回合）与显式投递。新包尚未构建/切换。

## 2026-12-20 本机新包切换完成 + 工作树提交推送

- **切换结果**：`tmp/current-validation/switch-to-new-build.ps1` 在 17:37:05 收到本轮结束事件后执行：17:37:22 旧 app 停止、17:37:24 PostgreSQL 停止；profile 冷备 `C:\Users\C\AgentCore-profile-backup-20261220-161500`（749,255,480 bytes，hasPostgres=True、hasLocalEnv=True）；旧安装目录改名 `E:\AgentCore-local-dev\20261219-nsis-verify.before-sidechat-20261220`；新包 `apps/desktop/release/current-validation-20261220-160523/win-unpacked` 复制到原路径（`COPY_NEW_EXIT 1`，robocopy 1=成功），17:39:55 启动新 exe，17:40:35 日志 `SWITCH_DONE`（`tmp/current-validation/switch-20261220.log`）。脚本 15s 监听检查 `api18474Listen=False`（API 尚未起）；随后 18474/18475 正常监听，18:56 复核 `/readyz` 200（database=true）。
- **切换后核对**：安装目录 `resources/app/out/renderer/index.html` 引用 `index-DzLo51m9.js`（旧 `index-DQxCST3A.js`），`resources/app/package.json` version 1.0.4；sidecar/api-runtime 的 `agentcore/conversation/auto_delivery.py`、`llm/model_profiles.py` SHA256 与源码一致；`/version` 返回服务端包版本 1.0.3（git_sha=unknown，既有口径）。
- **提交推送**：`718638a`（server）、`e4a7787`（desktop）、`6a64d68`（docs）已推送 `origin/claude/infallible-snyder-4dc50f`；工作树仅剩未跟踪 `experiments/`（未入库）。提交前修复 `tests/test_model_profiles.py::test_provider_first_fallback_uses_url_seed_not_stored_column`（对齐新契约：custom 无 seed 抛 ValidationError，不再回退 PLATFORM_MODEL_FLASH），`test_model_profiles.py` 37 passed。

## 2026-12-20 旁聊通知点击回到「主对话 + 旁聊」视图 + 本机新包切换

- **Bug 与根因**：点击旁聊的 OS 通知或 toast「查看/去处理」后，`teamActivityNotifications.ts` 的 `jumpTo(conversationId)` 无条件 `switchConversation(sideId)` + `#/conversations/<sideId>`，把仍挂在主对话上的旁聊当普通对话直达，丢失右坞旁聊页签；同时 `isConversationOnScene` 不认右坞激活的旁聊页签，正在看旁聊时也会弹「已完成」。
- **修复**：`jumpTo` 先查 `getConversations()`，若目标 `sideChatOwnerId` 指向列表内的主对话且当前账号已认证，则切到主对话、路由到主对话并 `openSideChatView(accountId, ownerId, side)` 打开并激活右坞旁聊页签；已脱离/主对话缺失时保持原直达。`lib/teamActivity.ts` 新增 `sideChatIdsOnScene`（右坞 open、激活页签为该旁聊、owner=当前路由、账号一致），`notifyAmbient` 并入在场判定。
- **红→绿证据**：新增 `nativeNotificationRouting.sideChat.test.ts`，旧代码红（`expected 'side' to be 'owner'`）；修复后 4 passed。`teamActivityNotifications.test.ts` 新增 2 条（右坞激活旁聊不打扰 / 未激活仍提醒），两文件 **37 passed**；关联套件（teamActivity、sideChats、SidePanel.sideChats、conversationFollow）**63 passed**；`tsc --noEmit` exit0、Biome 4 文件 exit0。
- **新包（已生成，尚未切换）**：备份 `tmp/current-validation/pre-switch-20261220-155515`（out/api-runtime/sidecar + HEAD + git status）。`bundle-local-api` → `LOCAL_API_BUNDLE_OK`（`MIGRATION_HEAD=a8d6c4e2f0b9`）；`bundle-sidecar` 完成；`electron-vite build --mode desktop-local` exit0（renderer 入口 `index-DzLo51m9.js`，含「推送情况」「仓库项目文件」与旁聊路由修复）；`package-local --dir` → `LOCAL_PACKAGE_PASS`，产物 `apps/desktop/release/current-validation-20261220-160523/win-unpacked`。包内 `chat_context.py`、`auto_delivery.py`、迁移 `a8d6c4e2f0b9` 与源码 SHA256 一致。
- **切换脚本**：`tmp/current-validation/switch-to-new-build.ps1`（经 WMI 脱离本进程树启动）：等本轮 `chat.local_turn_recorded` → 优雅关闭旧 app → 等 PG/旧 sidecar 退出 → 冷备整个 `%APPDATA%\AgentCore Local` 到 `C:\Users\C\AgentCore-profile-backup-20261220-161500` → 旧安装目录改名 `E:\AgentCore-local-dev\20261219-nsis-verify.before-sidechat-20261220` → robocopy 新包到原路径 → 启动原路径 exe 并检查 18474 监听；失败回退旧目录并重启旧 exe。日志 `tmp/current-validation/switch-20261220.log`。**注意：当前会话运行在旧 app 内，脚本在本轮结束后执行，会关闭并重启客户端。**

## 2026-12-20 修复长对话“未能加载对话历史，请稍后重试”

- **真实根因（非猜测）**：`%APPDATA%\AgentCore Local\runtime.log` 在用户报错窗口反复记录同一长对话 `compaction.timeout`（每次45s）、`compaction.near_ceiling wrote=false input_tokens=393278 context_length=0`。每次发送先有 desktop 的 `/v1/account/conversations/chat-context` 请求等摘要超时，再有 `client_version=-` 的 sidecar 请求重复等一次；共约90–100秒后桌面只显示通用历史加载失败。根因是历史读接口 `assemble_owned_chat_context` 调用了可选 LLM `compact_before_turn`，摘要器慢/不可用会拒绝已保存历史的读取；renderer 又把 `ApiError.serverMessage` 丢掉并允许 sidecar 重试同一不可重试的上下文溢出。只投影日志事件/计数/耗时，未输出聊天正文或凭据。
- **后端修复**（`apps/server/agentcore/conversation/chat_context.py`）：历史读仅保留所有权/不存在/handoff 校验，随后直接 `load_chat_context` 返回已有摘要+近端记录，不再解析模型或调用摘要器；纯读取即时返回且不改会话数据/摘要/水位。云发送和真实回合仍使用 `compact_before_turn` 原保护，回合后后台压缩调度未改，未关闭全局压缩。
- **桌面修复**（`apps/desktop/src/renderer/services/streamConversationViaSidecar.ts`）：保留首个 chat-context 请求的原始错误；明确模型窗口类413/`CONTEXT_OVERFLOW` 立即以其中文原因失败，不让 sidecar 再拉同一窗口；无 account ticket 时若为带 `serverMessage` 的 `ApiError` 则显示真实后端原因，普通网络/未知异常仍保留原通用文案与票据回退。`chatContext.ts` 无需修改。
- **红→绿证据**（`tmp/history-load-fix-20261220`）：后端新增 `test_assemble_owned_chat_context_reads_saved_window_without_compaction`，旧代码真实红测触发摘要器调用 `AssertionError`（1 failed/11 passed exit1），删除耦合后同一套12 passed exit0；后端历史+压缩关联套件 **103 passed exit0**（185.12s）。前端新增两条测试，旧代码红 `2 failed |64 passed` exit1（413竟继续进 sidecar；无票ApiError被改写成通用句），修复后 `streamConversationViaSidecar.test`66项 + `chatContext.test`3项合计 **69 passed** exit0；消息始终保留原准确原因、不重复调用。`tsc --noEmit` exit0、Biome两文件 exit0、UI tokens exit0、Ruff check/format exit0、目标diff-check exit0；桌面 `electron-vite build` exit0（51.41s，最终renderer入口 `index-PWbGsO0p.js`）。未真实重发用户的393k token对话（避免外部LLM调用/改写会话）；生产规则边界记入 `AGENTS.md`。
- **状态/回退**：仅源码、测试、构建产物与交接更新；未覆盖 `E:\AgentCore-local-dev\20261219-nsis-verify` 活动安装、未重启/终止任何 AgentCore 进程。用户若要当前窗口实际使用，需用包含后端Python改动与桌面新bundle的版本更新并重启。改前备份 `tmp/history-load-fix-20261220/backup`（后端2文件+桌面服务及其测试+`AGENTS.md`/HANDOFF；`chatContext.ts`及测试备份未改），回退只还原实际修改并移除新增测试，不整体 reset。无新增依赖。

## 2026-12-19 23:09 真实窗口复核 + 临时垃圾清理

- **“仍没看到更改”核查**：不再用构建文件代替界面。CUA 实际读取并截图当前唯一 AgentCore 窗口（pid 3892，`E:\AgentCore-local-dev\20261219-nsis-verify\AgentCore.exe`，22:33 启动），画面已经显示新版本：侧栏「文件→本机文件/仓库项目」子菜单；工具箱只读「完整」提示与可见「新建我的方案并编辑」；信封默认折叠为「都开／展开」、本机技能默认折叠为「只读 · 73 项 · 不随方案开关」；内置技能独立重复区已消失，只在「交代」一处并带用途说明。桌面与开始菜单快捷方式都指向该 exe，没有第二个 AgentCore 进程/旧安装实例在运行。证据：`tmp/toolbox-flow-20261219/actual-runtime-toolbox.png`（2178×1080，真实 Electron 窗口，非 Vite 合成图）。若其他屏幕仍停在旧画面，正常关闭重开该窗口即可；无需再做安装或重置数据。
- **磁盘垃圾清理（仅本轮工作树/构建生成物）**：工作区 `tmp` 清掉387个旧测试/隔离构建目录（约73.9GB，保留9个本轮证据/小备份目录共4.1MB）与用户 TEMP 下24个 `agentcore-*`/`electron-download-*` 临时目录（705.3MB）。未删用户数据库、对话、项目、Git 记录、活动 runtime、最近回退备份或9个证据目录。C盘可用由4.38GB升至85.79GB；运行中 `/readyz` 的磁盘 used_pct 从97.9%降到81.9%，仍返回200 `ready,database=true`，原有4个 AgentCore 进程未被重启或中断。
- **审计备注**：`/version` 仍由 bundled API 报 `1.0.3/unknown/unknown`，桌面安装包为 `agentcore-desktop@1.0.4`；界面是否更新应以活动 Electron 实际引用入口（`index-DQxCST3A.js`）和真实窗口为准。本轮无代码修改、无新增依赖。

## 2026-12-19 工具箱首包已部署到本机并启动验收

- **部署后复核（22:33 起）**：安装目录 `resources/app/out/renderer/index.html` 实际引用 `assets/index-DQxCST3A.js`（不是目录里遗留的旧哈希文件）；活动 Electron 主进程 PID 3892 自 `E:\AgentCore-local-dev\20261219-nsis-verify\AgentCore.exe` 启动，18474 `/readyz` 返回 200 `status=ready,database=true`。安装版与 `release/1.0.4/win-unpacked` 引用同一入口，已实测含解锁 CTA、MCP 锁定说明、内置技能单一入口提示、本机技能默认折叠、主题图标胶囊、GitHub 新文案及 `update-install-attempt.json`；main SHA256 两者一致 `54170F983B8016C7FE652FE63218C40FA1C1C9D292F92C1AA8EECA8235326001`。部署后聚焦测试 **9 文件 120 passed**、tsc exit0。磁盘使用率约99.1%，未清理用户数据。
- **源码/测试**：工具箱首包已完成：锁定官方方案显示只读原因并提供「新建我的方案并编辑」；MCP 锁定编辑器隐藏无效启用开关、保留 CRUD/测试/登录；内置技能只保留「交代」一处控制面；信封和本机技能默认折叠（锚点 `#envelope`/`#local-skills` 自动展开）；命令面板移除误导「官方」和宽屏重复「能力」。
- **回归门禁**：工具箱焦点 5 文件 **53 passed**；关联最终回归 **27 文件、221 passed / 1 skipped**；`tsc --noEmit` exit0、renderer token OK、Biome 9个生产文件 exit0、目标 diff-check exit0、`DEV_GATE_SELFCHECK_PASS`。构建 `pnpm run build:win` 的本地 API/sidecar/renderer/main/preload 产物已生成；NSIS 阶段父进程10分钟超时，未把旧 installer 声称为新 installer。
- **本机更新**：当前安装版原目录 `E:\AgentCore-local-dev\20261219-nsis-verify` 已在用户授权后先备份到 `E:\AgentCore-local-dev\20261219-nsis-verify.before-toolbox-flow-20261219`（备份 **27,199 文件**），再用新 `apps/desktop/release/1.0.4/win-unpacked` 以 `robocopy /E /COPY:DAT` 替换（exit **3**，仅复制/更新与 extras，无失败）。随后用清除 `ELECTRON_RUN_AS_NODE` 的正常 Electron 启动方式重启。
- **真实运行证据**：活动进程路径均为 `E:\AgentCore-local-dev\20261219-nsis-verify\AgentCore.exe`；18474/18475 正常监听；`GET http://127.0.0.1:18474/readyz` 返回 **200**：`status=ready,database=true,disk.path=C:\Users\C\AppData\Roaming\AgentCore Local\data`。运行安装目录 renderer/main 实测含本轮 marker：`localSkills:list`、`float-window:set-enabled`、锁定解锁文案、MCP 锁定提示、`不随方案开关`；包 `agentcore-desktop@1.0.4`。CUA 先确认旧窗口仍是旧内存，完整关闭全部旧进程并重新启动后，当前无障碍树实际显示文件子菜单、本机文件/仓库项目、工具箱、新建方案 CTA、信封展开按钮、本机技能折叠摘要、交代说明和 MCP 区；这证明之前用户看不到是旧窗口状态未刷新，不是 bundle 未替换。本轮截图无法回传，改以 accessibility/进程/HTTP/bundle 证据替代。
- **更新策略答案**：是，**已下载更新并由用户确认后，Windows updater 会 `quitAndInstall(true,true)` 静默安装并自动重启**；合法当前安装目录经 `/D=` 保留。若静默安装失败，写入 `userData/update-install-attempt.json`，下次仍是旧版本会提示重试并回退非静默向导。单纯“重启”只会让已安装的包生效，不能把未构建/未替换的源码带进安装版；本轮已实际完成「构建→备份→替换→重启→readyz/进程/bundle marker」链路。
- **未验证/风险**：未运行真实 GitHub 外部登录、真实 `gh auth setup-git`、真实发送；磁盘健康日志显示 `AgentCore Local/data` 使用率约 **98.6%**，这是现有环境风险，未清理任何用户数据。新 installer 文件未生成成功（只完成 unpacked 部署），当前安装目录可回退到上述备份；未整体 reset/stash/清理并行改动。无新增依赖。

## 2026-12-19 工具箱首包优化与本机更新状态

- **工具箱首包已完成源码实现**：官方标准/完整方案锁定提示改为明确的「只读官方模板」说明，并提供可见「新建我的方案并编辑」入口；新方案仍按当前真实后端语义从标准起点创建，不伪造复制完整方案。锁定 MCP 编辑器隐藏无效「启用」开关，保留编辑/删除/测试握手/登录，显示先新建个人方案的说明。内置技能从货架独立开关区移除，保留「交代」中的官方技能唯一控制面，共用既有 `omitted_factory_skills` 数据；「交代」标题旁说明内置技能可开关、官方规则只读、我的条目可编辑。
- **长货架收敛**：信封区支持 `defaultOpen`，工具箱默认收起，标题显示「都开/关了 N 行」，直达 `#envelope` 自动展开；本机技能支持 `defaultOpen`，工具箱默认折叠为「只读 · N 项 · 不随方案开关」摘要，直达 `#local-skills` 自动展开，原刷新/前12项/显示全部行为保留。命令面板移除误导「官方」入口，宽屏移除重复「能力」入口，窄屏仍保留能力设置入口；市场过滤继续保留。
- **验证**：工具箱焦点回归修正后 **5文件53 passed**；最终工具箱/设置/GitHub/侧栏/胶囊关联回归 **27文件221 passed / 1 skipped**；`tsc --noEmit` exit0，全 renderer token OK，工具箱9个生产文件 Biome exit0，目标 `git diff --check` exit0。`pnpm run build:win` 已完成本地 API/sidecar/renderer/main/preload 构建并生成 `apps/desktop/release/1.0.4/win-unpacked`，产物 marker 实测：新 bundle 含本机技能桥、锁定 MCP 说明、工具箱折叠/解锁文案；构建过程在 NSIS 阶段因父进程10分钟超时退出，旧 installer `AgentCore-1.0.4-win-x64.exe` 未被新的完整 installer 替换，不能把 installer 说成已更新。新 unpacked 目录可作为待部署候选。
- **当前安装版事实**：活动实例是 `E:\AgentCore-local-dev\20261219-nsis-verify\AgentCore.exe`，4个 AgentCore 进程，API `18474/18475` 正常；`/readyz` **200**、`database=true`、`disk.path=C:\Users\C\AppData\Roaming\AgentCore Local\data`，`/version` 返回 `1.0.3`（API 版本，不等同桌面 package）。活动安装 renderer marker 无新工具箱内容；新 unpacked renderer marker 有。当前用户实例正在运行，不能覆盖目录或强制终止。
- **更新策略核对**：源码 updater 当前是 Windows 下载完成后 `quitAndInstall(true,true)` 静默安装并自动重启，合法当前安装目录经 `/D=` 保留；安装尝试写 `userData/update-install-attempt.json`，下次仍旧版本提示可重试并回退非静默向导。这个策略只在包含新 updater 的已更新包中生效；当前安装版尚未证明包含本轮 updater。当前本机更新因此停在安全边界：需用户先正常关闭 `E:\AgentCore-local-dev\20261219-nsis-verify`，再备份该目录，复制新 unpacked 内容并启动，随后用 `/readyz`、进程路径、renderer marker 和 UI 真实截图验收。不可用“重启”替代构建或在运行目录热复制。
- **回退**：工具箱目标备份 `tmp/toolbox-flow-20261219/backup`；若部署新 unpacked，先复制活动目录到带时间戳备份，再仅在端口释放后替换，失败按备份恢复。当前未覆盖运行目录、未杀进程、未改用户数据。无新增依赖。

## 2026-12-19 Electron 桌面启动问题已定位并解决

- 根因：当前开发会话继承了环境变量 `ELECTRON_RUN_AS_NODE=1`。该变量让 `AgentCore.exe` 以 Node 模式运行，Electron 不加载 `out/main/index.js`，因此进程立即退出、无窗口、无 listener、无 startup 探针。修复模型代码没有导致桌面启动失败。
- 解决：启动 AgentCore 前清除 `ELECTRON_RUN_AS_NODE`（同时清除 `ELECTRON_NO_ATTACH_CONSOLE`）。清除后同一隔离安装正常启动：`READYZ_HTTP=200`、`database=true`、`PROCESS_COUNT=22`、`LISTENERS=2`；CUA 列出窗口 `AgentCore`，窗口可见。
- 真实复验：桌面 AgentCore 正常运行期间，使用真实本地 API 创建临时 BYOK assembly，TokenRouter provider `https://api.tokenrouter.com/v1` test HTTP 200 / `active`，模型 `deepseek/deepseek-v4.1-flash-1214-free`；`/v1/inference/token` HTTP 200；`/v1/inference/v1/chat/completions` HTTP 200；assistant 返回 `OK`；脚本 exit 0。临时 assembly 已恢复原默认 `b13c6677-92db-5e58-840d-f8827599a8be` 并删除。
- 启动建议：从当前开发环境启动时先执行 `$env:ELECTRON_RUN_AS_NODE=$null`，再启动 `AgentCore.exe`。正常 Windows 桌面快捷方式若没有继承该变量，不需要额外操作；若快捷方式也继承它，应在快捷方式/启动器环境中移除该变量。
- 清理：API/PostgreSQL 临时直接验证已停止；18474/18475 listener 已由桌面 AgentCore 自己接管；临时 bootstrap 已删除；用户数据和 provider Key 未删除。HANDOFF 本节改前备份：`tmp/20261219-1305-tokenrouter-model-binding/HANDOFF.before-electron-env-fix-20261219-1935.md`。

## 2026-12-19 TokenRouter 错绑修复：bundled API 真实入口验收通过

- 代码修复：BYOK `vendor_id` 与 endpoint 身份已分离；DeepSeek 官方 seed/preset 只对官方 `api.deepseek.com` 生效；tokenrouter/relay 以自身 `GET /models` 为准；旧自动 `deepseek-flash` 槽位发送前可临时切到同 endpoint 真实目录项；`model_access_denied` 不再误报 Key 整体失效。相关服务端回归 `283 passed in 29.82s`，Ruff、桌面 tsc、API relocation smoke、隔离包 smoke 均通过。
- 真实 API 入口：Electron 壳在 Windows 上有独立启动阻塞（修复包与 known-good 旧包都从 PowerShell/直接 exe/CUA 立即退出，早于 `out/main/index.js`，无进程/18474 listener）；按最优路径直接启动**同一修复包的 bundled API runtime**和内置 PostgreSQL，使用现有本地数据库和 `profile.enc`。`/readyz` 真实 HTTP 200、`database=true`。
- 真实 TokenRouter provider：登录 `POST /v1/auth/token` HTTP 200；`GET /v1/users/me/llm-providers` 找到 provider `abc4b726-2ae5-416d-87c2-c45d075348ce`，`base_url=https://api.tokenrouter.com/v1`、`vendor_id=deepseek`；`POST /v1/users/me/llm-providers/{id}/test` HTTP 200、status `active`，返回消息确认通过 `GET /models` 验证。
- 真实代表性请求：原默认 assembly 是只读 Magpie 系统组合，脚本临时创建用户 assembly，把 main 指向该 TokenRouter provider 和真实模型 `deepseek/deepseek-v4.1-flash-1214-free`；`POST /v1/inference/token` HTTP 200，返回同一模型；`POST /v1/inference/v1/chat/completions` HTTP 200，assistant content=`OK`，脚本 exit 0。整个流程没有尝试发送 `deepseek-flash`。脚本最后恢复原默认 assembly `b13c6677-92db-5e58-840d-f8827599a8be` 并删除临时 assembly。
- 清理：API 持久终端已停止；本轮启动的 PostgreSQL `pg_ctl stop -m fast` exit 0；18474/18475 listener 均为0；删除临时 `C:\Users\C\AppData\Roaming\AgentCore Local\bootstrap.json`；删除临时桌面 helper。用户数据库、TokenRouter provider、Key 和默认 assembly 未留临时改动。DPAPI 解密脚本只在内存使用 profile，不打印密码或 token。
- 仍有边界：Electron 壳启动链问题单独保留为后续桌面启动任务；它不阻塞本轮服务端模型绑定与真实 API 验收。失败包目录 `E:\AgentCore-local-dev\20261219-nsis-verify.failed-tokenrouter-fix`、known-good 回退目录 `E:\AgentCore-local-dev\20261219-nsis-verify.before-tokenrouter-fix` 和 API runtime 旧备份仍保留。HANDOFF 本节改前备份：`tmp/20261219-1305-tokenrouter-model-binding/HANDOFF.before-direct-api-success-20261219-1920.md`。

## 2026-12-19 TokenRouter 错绑修复：代码通过，真实安装入口被启动器阻塞

- 代码结论：`vendor_id` 与 endpoint 身份已分离；DeepSeek 官方 seed/preset 只对官方 `api.deepseek.com` 生效；tokenrouter/relay 以自身 `/models` 目录为准；旧自动 `deepseek-flash` 槽位发送前可临时切到同 endpoint 真实目录项；`model_access_denied` 不再误报 Key 整体失效。服务端相关回归 `283 passed`，Ruff、桌面 tsc、本地 API relocation smoke、隔离包 smoke 均通过，详见本节之前的验证记录和 `tmp/20261219-1305-tokenrouter-model-binding/`。
- 已构建包：`tmp/tokenrouter-model-fix-final/win-unpacked`（最终纯代码包）；后续为测试显式 APPDATA 根而加入的临时 `AGENTCORE_LOCAL_APPDATA_ROOT` 已从源码恢复，startup.ts 当前 `git diff` 为空。临时 probe 包、诊断包和日志均保留在 `tmp/` 作为失败证据，不是交付包。
- 安全切换：用户授权后正常关闭旧隔离实例，确认旧进程/18474/18475 listener 均为0；旧安装完整备份 `E:\AgentCore-local-dev\20261219-nsis-verify.before-tokenrouter-fix`，关键 hash 一致。修复包曾复制到当前目录；因启动失败，当前目录随后移到 `E:\AgentCore-local-dev\20261219-nsis-verify.failed-tokenrouter-fix`，再从 known-good 备份恢复当前目录，恢复 EXE SHA256 `3C2BC1ACA8A9E3810A2EF6B1A1E2B1695B1BC5DB5CCD0AAF89B34E98CC22F547`。用户数据 `C:\Users\C\AppData\Roaming\AgentCore Local` 未删除、未修改；隔离数据副本在 `E:\AgentCore-local-dev\20261219-tokenrouter-appdata`。
- 启动阻塞证据：修复包和回退旧包均通过 PowerShell `Start-Process`、直接 exe、CUA `app.launch()` 尝试；均无 AgentCore 进程、无 18474/18475 listener，修复包 stdout/stderr 为空、`exit 0`，即使把 startup.ts 临时探针改为无条件写 `%TEMP%\agentcore-local-startup-diagnostic.jsonl` 也没有产生文件，说明退出早于 packaged `out/main/index.js` 执行。`--user-data-dir`/`--enable-logging=file` 被入口返回 `bad option` / exit 9，不是有效隔离参数。旧 runtime.log 最后一段是 `server.shutdown`、`Application shutdown complete`、`Finished server process [89516]`，此前 `/readyz` 200/database=true；当前重启未恢复，属于当前机器/Windows Electron 启动链阻塞，不能归因于 TokenRouter 模型逻辑。
- 未完成：由于新包没有真正启动，未能从新安装入口读取模型目录并发送真实 TokenRouter assistant 请求；不能声称真实 assistant 成功回复，也不能完成 Goal。当前无 AgentCore 进程，旧数据保留；回退目录、失败新包目录和完整 API runtime 备份均保留。下一会话应先单独解决“已知旧包现在也无法启动”的 Electron/Windows 启动问题（检查应用快捷方式/父进程/Windows 事件日志/启动器参数），恢复 `/readyz` 后再切入新包并做真实请求；不要再改模型代码或删除锁/数据目录。
- HANDOFF 改前备份：`tmp/20261219-1305-tokenrouter-model-binding/HANDOFF.before-startup-blocker-20261219-1840.md`，哈希已核对。

## 2026-12-19 设置真实有效性修复（第一性原理，三子代理并行）

- **根因/原则**：控件必须对应可观察效果；受限运行时不能展示可改却无效的状态；同源多窗口的持久偏好必须同步到内存消费者；外部命令 UI 只描述该命令真实作用域和撤回后果。三份写集互不重叠，主代理集成复审。
- **受限外观说真话**（`appearance-truth`；`GeneralSettings.tsx:L93-L96,L299-L374`）：保持 AppShell 产品规则（`isNarrow || __NATIVE__` 强制浅色/100%），在受限外观页隐藏主题胶囊和缩放控件，显示 `role=note` 说明：固定浅色与100%，字号仍可调，已保存主题/缩放宽屏恢复。never 改写 store/不丢偏好；`isNarrow` 变 false 时同一页面恢复控件和保存值。真实 Chromium 探针（`tmp/first-principles-settings-fix-20261219/audit-restricted-appearance.log`）：预存 dark/1.1，700px 时 `htmlDark:false,htmlZoom:"",themeControl:false,zoomButton:false,fontControl:true,persistedTheme:"dark",persistedZoom:"1.1"`；同页调宽1440后 `htmlDark:true,htmlZoom:"1.1",themeControl:true,zoomButton:true,note:null`。GeneralSettings 20项（新增窄屏隐藏/原生宽视口隐藏/变宽恢复与保存值保留）。
- **已有浮窗实时跟随外观**（`float-live-sync`）：`stores/ui.ts` 抽出 `normalizeTheme/normalizeFontSize/normalizeZoom` 供启动加载和跨窗同步共用；新增 `lib/uiPreferenceSync.ts` 幂等安装 `window.storage` 监听，只处理完整键 `agentcore:theme`/`agentcore:font-size`/`agentcore:zoom`，坏 JSON/删键安全回落、数值按 clamp 规则，不写回 localStorage 无回环；`main.tsx` 启动安装一次，浮窗现有 `useApplyTheme/useApplyAppearance` 随 store 更新自动重绘。真实 Chromium 同一 context 两个同源页面（`audit-cross-window.log`）：第二页初始 `htmlDark:false,htmlZoom:"",fontScale:"1"`；第一页点击深色、放大、字号大后700ms，第二页变 `htmlDark:true,htmlZoom:"1.1",fontScale:"1.125"`，持久值 dark/lg/1.1。`uiPreferenceSync.test` 17项（真实jsdom localStorage+StorageEvent，含三键/删键/坏JSON/越界/相似无关键/幂等清理/-mounted hooks实际DOM）+ appearance 8项通过。范围明确只同步外观三键；`localStorage.clear()` 的 `key=null` 广播不处理，显式 removeItem/正常设置覆盖。
- **GitHub HTTPS 凭据助手文案说准确**（`github-git-copy`；`GitHubAccountSettings.tsx:L32-L38,L84-L89,L198-L204`）：按钮改「配置 GitHub HTTPS 凭据」，确认标题/按钮「配置 GitHub HTTPS 凭据？」/「配置凭据助手」，成功「已为 github.com 的 HTTPS Git 操作配置 gh 凭据助手。」说明明确仅配置当前用户全局 Git 的 github.com HTTPS credential helper、不配置 SSH、不覆盖仓库本地凭据；移除命令仅移除 gh helper 条目，不恢复旧 GCM 等助手，去掉暗示原状恢复的“撤销”。真实 `configureGitHubGit()` 调用/CAS不改；GitHubAccountSettings 7项（确认前不调用、只调用一次无参数、成功/边界文案）通过。未实际执行 `gh auth setup-git` 或改本机配置。
- **集成验证**：根 `tsc --noEmit` exit0、全 renderer `check-ui-tokens` OK、8个生产/测试文件 Biome exit0、目标 `git diff --check` exit0；根合并后聚焦4文件52 passed；最终跨模块回归25文件 **266 passed**（含外观、分段控件、GitHub设置、main GitHub/float、sync hooks、composer、notifications、侧栏/技能等）。最终 `electron-vite build` exit0（44.54s，renderer 大入口 `index-CGPKvaD-.js`；产物包含受限说明、HTTPS按钮/成功/不恢复旧助手文案）。并行其他任务改动已保留，未重置。
- **边界/回退**：备份 `tmp/first-principles-settings-fix-20261219/{appearance-truth,float-live-sync,github-git-copy,root}/backup`。真实 Electron OS 浮窗未启动；浏览器双同源页面是 Chromium storage 事件与现有 hooks 的真实运行证据，Electron 使用默认同 session/同 origin（主代理核对）。活动 runtime 未覆盖部署。无新增依赖。

## 2026-12-19 去掉重复「模式」预设 + 工具箱流程只读审计

- **已改并构建**：`GeneralSettings.tsx` 删除 `ModeId`、`LEVEL_ITEMS`、`MODE_PRESETS`、`activeMode`、`applyMode` 以及「模式」选择行。通用设置现在只保留真实生效的两项：默认权限（只写 boundary 的 `rememberBoundarySelection`）和默认能力（只写装配的 `rememberAssemblySelection` / draft / 查询失效）；不再有一处会同时覆盖两项的重复预设，也不再有「改了权限后模式变自定义」的状态。旧的用户、后端方案数据与能力列表全部未改。GeneralSettings 测试由20减为18（删除3条模式专属测试，新增1条「无模式 tablist，仅保留两项」）；重跑 **18 passed**、tsc exit0、Biome exit0、`electron-vite build` exit0（最新大入口 `index-g2GUljfx.js`）。备份 `tmp/default-settings-cleanup-20261219/backup`。
- **子代理讨论证据（只读）**：`toolbox-ux`、`toolbox-config-audit`、`toolbox-lean` 三路审计，本轮未改工具箱代码。
  - “标准/完整不能设置”的主因是官方模板只读（`profile.kind=system`，后端也拒绝）；工具、信封、内置技能开关禁用；唯一解锁是右上角小 `＋` 新建用户方案，且新方案从标准快照起，不是复制当前完整方案。标准下 MCP 连接本身仍可新增、编辑、删除、测试握手、登录，并非只能添加。
  - 确认一个真实 UI 缺陷：锁定时 `McpRoute` 不传 `onPlugToggle`，但 `ConnectorInspector` 仍渲染「启用」Switch；远程 HTTP 点击无效果，本机 stdio 改的是另一层 enabled，和方案启用不一致。此缺陷尚未修，优先候选。
  - 明显冗余：同一批出厂内置技能在独立「内置技能」区和「交代」官方卡各有一套开关/批量，共用 `omitted_factory_skills`；信封和本机只读技能卡墙把「交代/MCP」推低；术语与能力边界未就地说明；手册在关于页而不在货架。
  - 建议的最小首包（待用户选）：①锁定时给可见「新建我的方案并编辑」与准确说明、修锁定 MCP 假开关；②统一内置技能唯一控制面；③信封/本机只读清单默认折叠；④命令面板去重。暂不动后端能力方案、MCP CRUD、本机只读扫描、路由大改。两位子代理对保留哪一处内置技能入口建议不同（独立区 vs 交代内官方卡），实施前需定唯一控制面并回归 `?skill=` 深链/正文查阅。

## 2026-12-19 外观与设置多选统一为图标/文字胶囊

- `ui/segmented-control.tsx`：保留默认 `size="md"` 给既有19处调用，新增 `size="sm"` 紧凑轨道（32px 高、`rounded-full` 外轨与选项、小号文字、选中仍 `bg-card + shadow-raised`）。选项可带 `icon` / `iconOnly`；纯图标时 `label` 保留为 `aria-label` 与 `title`，图标包在 `aria-hidden` 中，键盘焦点、`role=tab`、`aria-selected`、受控值与 `onChange` 都不变。
- `GeneralSettings.tsx`：主题改成图一顺序的纯图标三选一：显示器=跟随系统、太阳=浅色、月亮=深色（`Monitor/Sun/Moon` lucide，14px）；默认值与持久化仍是 `useUIStore.theme`，没有新值或数据迁移。所有设置内多选统一 `size="sm"`：顶部分类、模式、默认权限、默认能力、主题、字号、发送方式都走同一个控件，不再混尺寸。界面缩放仍是 −/百分比/＋步进；截图二的 Response font / Transcript width / Motion / Contrast / Popups 等本应用没有对应后端与功能的选项没有伪造加入。
- 后续文案微调：顶部分段的第一项由「通用设置」缩为「通用」，与另外两项「外观」「发送」等长；改前备份 `tmp/capsule-settings-20261219/backup-short-label`，GeneralSettings 20项重跑通过、tsc exit0、最终构建成功（`index-DD1BFv2I.js`）。
- 验证（`tmp/capsule-settings-20261219`）：全量定向回归 **29 文件、270 passed / 1 skipped**（skip 为未设 env 的可选真实目录 smoke）；segmented-control 7项（新增纯图标可访问名/紧凑类）、GeneralSettings 20项（新增所有 tablist 的 compact 类与主题三图标顺序/无文字/可访问名）。`tsc --noEmit` exit0、全 renderer `check-ui-tokens` OK、Biome 4文件 exit0、目标 diff-check exit0、`electron-vite build` exit0（44.06s，最终大入口 `index-BgmIETKD.js`，产物含 `w-7 flex-none px-0` / `rounded-full px-2.5 text-xs`）。
- 真实渲染：`appearance-capsule.png` 与 `general-capsule.png`（1440×810，当前 Vite/AuthGate 浅色默认状态，无真实 GitHub 数据）确认主题为灰底白色凸起三图标胶囊，字号/模式/权限/能力/分类均为同款紧凑胶囊；外壳默认 md 未受影响。未部署到活动 window，真实 Electron 点验待部署。改前备份 `tmp/capsule-settings-20261219/backup`，仅按本任务4个源码/测试文件 diff 回退；无新增依赖。

## 2026-12-19 GitHub 账户操作、文件子菜单与仓库本地筛选

- **GitHub 设置页**（`GitHubAccountSettings.tsx`）：已登录时新增「让本机 Git 使用此账号」「切换 GitHub 账号」「退出 GitHub」，全部先弹现有 `ConfirmDialog`，执行中锁按钮，成功/失败在「Git 与刷新」区反馈。批准后分别调用新 IPC `github:configure-git`（`gh auth setup-git --hostname github.com`）或 `github:sign-out`（`gh auth logout --hostname github.com`）；切换账号先退出并刷新缓存，再启动原有浏览器登录等待。没有读取/传递 token。退出确认明确只删本机 CLI 登录态、不撤销 GitHub 网站授权；配置 Git 提示会改当前用户全局 Git 配置及撤销命令，不改仓库内容。
- **自动刷新偏好**：`useUIStore.githubAutoRefresh` 默认 `false`，持久化 `github-auto-refresh`；设置页一个 Switch。开启后 GitHub/仓库项目页每60秒通过现有 `gh` 查询刷新，登录等待仍3秒轮询，手动刷新不变；`UserMenu` 不轮询。新主进程方法与 preload 类型均在 `github-contract.ts`/`github-service.ts`/`preload/index.ts`/`useGitHub.ts`。只对真实 CLI 帮助做了只读核验，没有实际执行退出、切换浏览器授权或改 Git 全局配置；备份/测试均用 mock/合成数据。
- **侧栏文件子菜单**（`Sidebar.tsx`）：一级导航只剩新对话、文件、工具箱；展开态「文件」带 chevron 与 `aria-expanded`，下面 `fieldset[aria-label="文件子菜单"]` 含「本机文件」(`/files`) 与「仓库项目」(`/repos`)，仓库路由不变、仍选中子项。折叠态保留「文件」和「仓库项目」两个图标入口（tooltip/aria-label），窄屏 overlay 同样可达。
- **仓库项目本地筛选**（`RepositoryManagementPage.tsx`）：新增纯函数 `filterGitHubRepositories`，三个维度——来源 全部/自建(non-fork)/Fork，可见性 全部/公开/私有，语言 全部/各仓库实际语言；可叠加。顶部显示 `显示 X / Y 个`，无结果时提示并可「清除筛选」。全部在原 `gh repo list --limit 100` 结果上内存筛选，不发搜索请求、不改 GitHub。自动刷新偏好也接入仓库页。
- **验证**：最终全量定向回归 **28 文件、262 passed / 1 skipped**（`tmp/github-settings-files-20261219/final-regression.log`；skip 为未设 env 的可选真实目录 smoke）。新增/更新覆盖：main GitHub 11项（含 logout/setup-git 固定参数）、hook 2项（超时+60秒自动刷新）、账户页7项（确认前不执行、Git 配置反馈、退出回登录、切换先退出再登录、自动刷新开关）、仓库页5项（筛选叠加不重复请求 API/空结果清除）、Sidebar 5+2项（嵌套组与折叠）、偏好持久化8项。收尾文案微调后账户页7项重跑 passed。`tsc --noEmit` exit0、全 renderer `check-ui-tokens` OK、生产文件 Biome exit0、目标 diff-check exit0、最终 `electron-vite build` exit0（67s，最新 renderer 大入口 `index-B5QbECj7.js`，main/preload 均含新 IPC/方法）。
- **真实渲染**（当前源码 Vite+AuthGate，合成 `window.githubApi` 数据）：`tmp/github-settings-files-20261219/github-settings-actions.png` 显示新按钮、自动刷新默认关与文件子菜单；`repos-filters.png` 显示 4 条合成仓库与来源/可见性/语言筛选、计数和侧栏选中仓库项目。两图1440×900，仅界面证据，不是实际 GitHub 数据或真实动作执行。
- **边界/回退**：备份 `tmp/github-settings-files-20261219/backup`。活动 runtime 未覆盖、未重启；真实 Electron 中的退出/切换/`setup-git` 外部副作用未点验，用户点按钮确认才会执行。无新增依赖。

## 2026-12-19 审计八项全部收官（ponytail 修复）

- **旧账户菜单**：`UserMenu` 改用现有 `useGitHubAccount()`；显示 GitHub `name || login` 和头像，取不到时显示中性「GitHub」。删除旧 `logout`、内部用户态依赖及展开态「登出」，只保留设置入口；底部不再可能把内部本地会话退出回旧登录页。
- **GitHub 登录失败/取消**：`GitHubErrorCode` 增 `SIGN_IN_FAILED`；main 跟踪 `gh auth login` 子进程，非零退出后下一次账户查询返回失败（不再永远 `NOT_AUTHENTICATED`）；`cancelSignIn` 通过新通道 `github:sign-in-cancel` 终止等待中的 helper。hook 180 秒超时自动取消并恢复按钮，账户/仓库页等待态均显示「取消登录」，取消/失败后可直接重试。主进程仅保留进程状态，不读取/传递 token；未真实启动浏览器授权。
- **推送身份说明**：GitHub 账户页明确「仅用于查询账户与仓库；本地提交、推送使用系统 Git 凭据」；仓库页账号行标注「推送使用系统 Git 凭据」。没有改系统 Git/GCM 配置或把 `gh` token 注入推送；统一登录仍是另一个显式外部配置动作。
- **技能多段描述**：折叠/literal frontmatter 块跨空行继续收集缩进内容，遇下一顶层字段结束；补两段回归测试。真实本机只读 smoke（`AGENTCORE_LIVE_SKILLS=1`）**3 根、73 个去重技能、跳过4**（较上轮66增长；以当前磁盘与最新去重结果为准）。
- **技能长度**：`LocalSkillsSection` 默认只挂前12张卡，底部「显示全部 N 项」可展开全部，「收起」返回前12；真实目录上百目录不再一次全部堆在工具箱。计数仍显示总数。
- **浮窗主进程硬门控**：`float-window-contract` 增可选 `setEnabled` 与 `float-window:set-enabled`；preload 暴露，main `openFloatWindow`/open IPC 在 `floatsEnabled=false` 时直接拒绝。`AppShell` 的 `sidebarFloatEnabled` effect 同步偏好到主进程再回收已有标签；main reset 恢复 true。旧测试 mocks 不提供可选方法仍兼容。DevTools 若显式调 `setEnabled(true)` 仍属同权限脚本，不是安全沙箱；修复的是关闭后直接 `open` 仍可开窗的缺口。
- **真实集成测试**：`AppShell.floatHost.test` 新增从常驻 AppShell 把设置 store 置 false，断言已有 float 回坞、OS `dock` 收到 tab、`setEnabled(false)` 被调用；保留 `FloatPreferenceRecall` 对可关标签不 destroy 的验证。main 新增 disabled 拒绝/恢复允许测试。
- **过时手册**：内置参考撤掉「顶栏右侧市场」两条，改成工具箱「技能」区只读查看本机技能与「交代」维护账号库提示词。
- 证据（`tmp/ponytail-audit-fix-20261219`）：最终定向回归 **28 文件、252 passed / 1 skipped**（skip 是未设环境变量的 live-root smoke；单独 live run **5 passed**）。新增覆盖 main GitHub failure/cancel 9项、hook timeout 1项、GitHub两页7项、UserMenu2项、AppShell集成5项、main浮窗18项、local UI4项/解析5项。`tsc --noEmit` exit0、全 renderer `check-ui-tokens` OK、生产14文件 Biome exit0、目标 diff-check exit0、`electron-vite build` exit0（46.01s，renderer 大入口 `index-DbB4KKz6.js`，main/preload/renderer 均有本轮新标记）。真实渲染截图 `github-audit-fix.png`（1440×760，当前 Vite 源码 + 合成 `window.githubApi` 数据）：底部只显示 GitHub 身份 Mona 与设置点菜单，账户页显示推送说明；授权失败等待/取消与折叠按钮由组件测试验证，未截该两态。
- 回退与边界：改前备份 `tmp/ponytail-audit-fix-20261219/backup`，新增 `useGitHub.session.test.tsx` 可直接删除；只按本任务 diff 回退。活动 runtime 仍未覆盖部署/重启；未在真实 Electron 点验 GitHub 浏览器流程、真实 push 身份、OS 浮窗 IPC 或新版截图全部状态，也未启动 `gh auth login`/改系统 Git 凭据。无新增依赖。

## 2026-12-19 TokenRouter 错绑 DeepSeek preset 修复（包已构建，现装版待切换）

- 现象：安装版真实请求曾向 `https://api.tokenrouter.com/v1` 发送 `deepseek-flash`，得到上游 HTTP 403 `model_access_denied`。这证明请求已到达 endpoint，但该模型 ID 被拒；不证明 Key 对任意模型均有效，也不等同网络/API 地址不通。
- 根因：`vendor_id` 本意是协议/厂商身份、与 `base_url` 独立，但 provider 创建/编辑、catalog、credential default 和 profile fallback 却只按 `vendor_id=deepseek` 套官方 seed。relay 自己的 `/models` 被官方 preset 混入；已有 profile 也会继续发旧 seed。旧错误分类又用“API Key 无效或无权限”覆盖 `model_access_denied`。
- 修复：仅当 endpoint 精确命中官方 DeepSeek preset/alias 时注入官方 seed、目录和隐藏规则；DeepSeek vendor 指向 tokenrouter/其他 relay 时，以该 endpoint `/models` 为目录。新建/换 endpoint 时清空不适用的内部官方 seed。旧槽位若是自动 seed 且 relay 目录不包含它，发送/解析时从该 endpoint 目录缓存取首个真实 ID；若目录确有该 ID则保留显式选择；不写回数据库、不伪造 ID。403 `model_access_denied` 显示“当前模型无权限，请更换模型后重试”，不会再被归成 Key 整体鉴权失败。
- 源码/测试：`apps/server/agentcore/llm/{byok_provider_presets,provider_service,resolve,catalog,model_profiles,errors}.py`；测试 `test_byok_provider_presets.py`、`test_model_catalog.py`、`test_provider_service.py`、`test_local_direct_catalog_profiles.py`、`test_deepseek_errors.py`；`AGENTS.md` 记录 vendor 身份与 endpoint preset 的边界。
- 备份：改动前源码/测试副本在 `tmp/20261219-1305-tokenrouter-model-binding/`；重建前旧 `apps/desktop/resources/api-runtime` 的备份在 `api-runtime.before`（12906 files、三个锚点哈希匹配）；HANDOFF 改前备份 `HANDOFF.before-runtime-approval-20261219-1415.md` SHA256 与原件一致。恢复源码按该目录对应文件；恢复 bundle 则将 `api-runtime.before` 复制回 `apps/desktop/resources/api-runtime`。本轮没有触碰用户数据库或 Key。
- 验证：`uv run --python 3.12 --project apps/server --extra dev --locked pytest -q apps/server/tests/test_byok_provider_presets.py apps/server/tests/test_model_catalog.py apps/server/tests/test_provider_service.py apps/server/tests/test_deepseek_errors.py apps/server/tests/test_local_direct_catalog_profiles.py` → `283 passed in 29.82s`，exit 0；同一写集 Ruff `All checks passed`；桌面 `pnpm exec tsc --noEmit` exit 0；最终 `node scripts/bundle-local-api.mjs` 完整隔离导入 smoke 输出 `FULL_API_IMPORT_OK modules=18`、`MIGRATION_HEAD=f9d3e5b7a1c2`、`ISOLATED_RELOCATION_OK`、`MISSING_PROTECTED_ENV_REJECTED exit=1 (expected)`、`MIGRATIONS_AND_ASSETS_OK`、`LOCAL_API_BUNDLE_OK`，exit 0；`pnpm exec electron-vite build --mode desktop-local` exit 0；`node scripts/package-local.mjs --dir --output=../../tmp/tokenrouter-model-fix-final` exit 0；包内 smoke `PACKAGED_TOKENROUTER_FIX_PASS` exit 0，关键 API 源文件 SHA256 与包内 6/6 一致。Mutation probe 若恢复 vendor-only seed，会再产生 `deepseek-flash`，输出 `MUTATION_REJECTED: tokenrouter was incorrectly seeded deepseek-flash`。`git diff --check`、开发门禁自检均 exit 0。
- 未完成：当前运行的隔离安装仍是旧包，`/readyz` HTTP 200、26 个进程，`C:\Users\C\AppData\Roaming\AgentCore Local\data` 仍在使用。新包在 `tmp/tokenrouter-model-fix-final/win-unpacked`，为 unpacked 构建而非 installer，未启动/未覆盖现有 runtime。尚未用真实 TokenRouter 成功回复验收。切换需要在窗口空闲时正常关闭当前 AgentCore，再备份原隔离安装目录、用新包替换并启动；在现有 18474/18475 服务被占用时不能并行启动，否则会碰端口/数据目录。下次接续先核对当前会话是否空闲与服务路径，然后取得对关闭/替换当前安装实例的明确确认，再进行真实请求验收。编辑前备份：`tmp/20261219-1305-tokenrouter-model-binding/HANDOFF.before-runtime-approval-20261219-1415.md`。

## 2026-12-19 TokenRouter DeepSeek 模型错绑根治（源码与隔离包已验，现装版未切换）

- 现象：安装版真实请求曾向 `https://api.tokenrouter.com/v1` 发送官方 DeepSeek seed `deepseek-flash`，上游返回 403 `model_access_denied`；这是当前模型 ID 无权限/不属于该 endpoint，不证明 API Key 整体失效。用户确认其 API 正常。
- 根因：`vendor_id` 是协议/厂商身份、设计上与 `base_url` 独立，但 provider 创建/编辑、catalog seed 和 profile fallback 均仅按 `vendor_id=deepseek` 套官方 seed；tokenrouter `/models` 发现结果因此与官方 seed 混列，旧 profile 继续发送错误 ID。通用 auth-body 文案又把 `model_access_denied` 归类为 Key 鉴权失败。
- 修复：仅当 DeepSeek endpoint 精确匹配官方 preset 地址/alias 时，才注入 `deepseek-flash` seed、preset 模型和 hideFromPicker；相同 vendor 指向 relay 时以该 endpoint 的 `/models` 为目录。provider 创建/改地址会清空不适用的内部 seed。旧显式 profile 若仍指向自动生成的 `deepseek-flash` 且 relay 目录不包含它，运行时从同一 provider/base_url 发现缓存中选首个真实目录项作为当前请求模型，并同步让 catalog current 展示该项，不改 DB；若目录确实仍包含 `deepseek-flash` 则保留该 ID，尊重可验证的显式选择。403 `model_access_denied` 现在显示“当前模型无权限，请更换模型后重试”，不再误导为 Key 整体无效。
- 改动文件：`apps/server/agentcore/llm/byok_provider_presets.py`、`provider_service.py`、`resolve.py`、`catalog.py`、`model_profiles.py`、`errors.py`；测试 `test_byok_provider_presets.py`、`test_model_catalog.py`、`test_provider_service.py`、`test_local_direct_catalog_profiles.py`、`test_deepseek_errors.py`；根 `AGENTS.md` 追加 endpoint/preset 不变量。
- 备份：改动前源码/测试副本在 `tmp/20261219-1305-tokenrouter-model-binding/`；`api-runtime` 目录改写前完整备份 `tmp/20261219-1305-tokenrouter-model-binding/api-runtime.before`（12906 files，3 个锚点 SHA256 匹配）；HANDOFF 改前备份 `HANDOFF.before-model-fix.md`，SHA256 与原件一致。回退可按该目录对应文件恢复，本地用户数据未动。
- 验证：`uv run --python 3.12 --project apps/server --extra dev --locked pytest -q apps/server/tests/test_byok_provider_presets.py apps/server/tests/test_model_catalog.py apps/server/tests/test_provider_service.py apps/server/tests/test_deepseek_errors.py apps/server/tests/test_local_direct_catalog_profiles.py` → `283 passed in 29.82s`，exit 0；同一文件集 Ruff `All checks passed`；桌面 `pnpm exec tsc --noEmit` exit 0；`git diff --check` exit 0；最终 `node scripts/bundle-local-api.mjs` 完整 API relocation smoke：`FULL_API_IMPORT_OK modules=18`、`MIGRATION_HEAD=f9d3e5b7a1c2`、`ISOLATED_RELOCATION_OK`、`MISSING_PROTECTED_ENV_REJECTED exit=1 (expected)`、`MIGRATIONS_AND_ASSETS_OK`、`LOCAL_API_BUNDLE_OK`，exit 0。随后 Electron local build exit 0，隔离 unpacked 包 `tmp/tokenrouter-model-fix-final/win-unpacked` 构建 exit 0；包内 smoke `PACKAGED_TOKENROUTER_FIX_PASS` exit 0，4 个关键 API 文件 SHA256 均与源码匹配。Mutation probe 恢复 vendor-only 逻辑会得到 `deepseek-flash`，输出 `MUTATION_REJECTED: tokenrouter was incorrectly seeded deepseek-flash`，说明回归条件能捕获原缺陷。
- 限制：当前运行的隔离安装仍是旧包，`/readyz` 仍 200、26 个进程，用户数据未更改。没有把新包覆盖安装或启动它，因为同一 APPDATA runtime/18474/18475 正被用户实例占用；没有对真实 TokenRouter 再发一次模型请求，因此“真实 assistant 正常回复”仍待在窗口空闲且更新安装后验收。隔离 unpacked 包的 Electron.exe SHA 与现有包相同（仅 API runtime 源代码 bundle 变化），不能把它表述成新 installer 或已部署修复。

## 2026-12-19 私有分支面板重构：隐藏上游入口、本机技能、浮窗偏好、唯一改动入口

- 工作区「改动」选项：右坞 `ActivityNavigation` 只保留 活动 / 上下文与统计 / 文件；`SidePanel` 里的 `changesOpen`、`CHANGES_TAB_ID`、`showChanges` 原链路保留。输入区 `ComposerChangesChip` 仍是原改动入口，Git 分支 chip 仍可调用同一个 `showChanges`。未删除 `ConversationChangesPanel`、Git 改动内容、浮窗能力或后端。
- 设置面板收拢为私有本地结构：账户组 GitHub / 用量，模型组 模型 / 服务商，偏好组 通用 / 快捷键 / 关于；宽屏能力仍只在工具箱，窄屏保留能力。市场、联网搜索、Git 凭据、订阅、消息隐私入口从导航及命令面板隐藏。旧地址 `/more/search→/more/general`、`/more/git→/more/account`、`/more/subscription` 与 `/more/sponsor→/more/usage`；关于页本地隐藏软件更新、官网投诉及协议外链，保留版本与手册；后端路由/数据/旧页面未删。Git 凭据云 PAT 与 GitHub `gh` 登录仍不互相覆盖，本地 push 归 Git/GCM/gh。
- 工具箱：`AssemblyShelf` 和 `SkillConfigSection` 去掉市场及“管理我的技能→交代”误导链接，原出厂技能改称「内置技能」。新增只读「本机技能」：`shared/local-skills-contract.ts`、`main/local-skills-service.ts`、`renderer/hooks/useLocalSkills.ts`、`pages/toolbox/LocalSkillsSection.tsx`，经 `window.localSkillsApi` 固定 IPC。只读 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills` 的直接子目录 `SKILL.md`，只解析 name/description（含折叠块、截断描述），跳过隐藏目录、坏 frontmatter、超大文件及越界路径，不读正文返回值/不执行脚本/不写回不落库；同名同描述跨客户端合并来源。最多每根250目录/总300技能/单文件64KiB。真实本机只读 smoke：3 根、66 个去重技能、跳过4项（`tmp/panel-refactor-20261219/local-skills-live.log`）。市场 `MarketPage`、`skillStore`、后端表和路由保持休眠；`/toolbox/market`、`/toolbox/store` 重定向 `/toolbox#skills`，命令面板隐藏 store/search/subscription 命令。
- 侧栏浮窗偏好：通用设置「界面」新增「侧栏标签弹为浮窗」默认开；`useUIStore.sidebarFloatEnabled` 持久化 `sidebar-float-enabled`。`floatTab` store 入口关闭即拒绝；SidePanel 不给工作区/内容标签传弹出按钮。常驻 `AppShell` 在偏好关闭时调用 `recallFloatingTabs()`，把标签回坞并调用主进程 `floatWindowDock` 收回已有 OS 浮窗（保留可关标签，不 destroy）；无活跃会话时也清掉浮层条目。Web 应用内浮窗同一回收逻辑。直接 DevTools 调 preload 主进程 `floatWindowOpen` 不在偏好硬门控范围，正常 UI 全经过该 store 入口。
- 验证（日志 `tmp/panel-refactor-20261219`）：最终定向回归 24 文件 **221 passed / 1 skipped**（可选真实目录 smoke 未设环境变量时跳过；单独设 `AGENTCORE_LIVE_SKILLS=1` 运行 `local-skills-service.test.ts` 为 **4 passed**）。覆盖 GeneralSettings 19、GitHub 两页7/主桥7、本地技能服务4/UI3、SkillConfig3、AssemblyShelf2、MorePage宽窄7、About9+更新5、SidePanel store95+偏好1、原始改动 chip4、浮窗回收2、SidePanel popOut10等。`tsc --noEmit` exit0；全 renderer `check-ui-tokens` OK；生产重构20文件 Biome check exit0；`git diff --check`（本任务目标）exit0；`electron-vite build` exit0（约1m03s），新大入口 `index-PAIHKPlv.js`，产物含 `localSkillsApi`/`localSkills:list`/「本机技能」「侧栏标签弹为浮窗」标记。
- 视觉证据：`tmp/panel-refactor-20261219/07-general-private-panel.png`（1440×840，真实 Vite/AuthGate 当前源码，stub 数据）确认私有设置导航只显示 GitHub/用量/模型/服务商/通用/快捷键/关于，新浮窗开关与紧凑行布局正常。工具箱整页截图 harness 的旧 assembly fixture 未解析出 profile，只拍到“请先选择能力方案”，未当验收；本机技能紧凑列表由组件测试验证，未截图；活动导航移除改动按钮由 SidePanel runMount/popOut 单测验证，未开真实 Electron。
- 回退与边界：改前备份 `tmp/panel-refactor-20261219/backup`（新文件可直接删；`ui.ts`/`float.ts` 备份取自 HEAD），仅按本任务 diff 回退，不整体 reset。活动 runtime 未打包覆盖或重启（`readyz=200` 仍为上一版），真实 Electron 中本地技能刷新、OS 浮窗回收与侧栏视觉尚待部署后点验；旧手册文案仍提市场但旧深链会重定向技能区，未改大段静态手册。无新增依赖。

## 2026-12-19 自用分支：紧凑通用设置 + GitHub 账户/仓库项目第一切片

- 通用设置重排：`/more/general` 标题右侧直接放分类胶囊，只剩「通用设置 / 外观 / 发送」三项；字号合并进外观（主题、字号、缩放三行）。每个选项行改为左侧设置名、右侧原生宽度胶囊，窄屏可换行；不新增依赖、不改共享 `SegmentedControl`。新增「能力」动态胶囊，选项来自当前账户实际可用能力方案（包含自定义方案，默认组合也能选中），独立写默认装配并刷新草稿；「模式」仍原子地同时写权限与能力。此前的模式原子、提示词增强、忙时草稿、旁聊本机根、BYOK 模型名修复保留。
- GitHub 自用桥：新增 `shared/github-contract.ts`、`main/github-service.ts`、`renderer/hooks/useGitHub.ts`、`pages/more/GitHubAccountSettings.tsx`、`pages/RepositoryManagementPage.tsx`。主进程只以固定参数调用本机已登录的 `gh`；身份仅返回 login/name/avatar/url，仓库仅返回 owner/name、描述、公开/私有、Fork、语言、最近推送、链接；token 留在 gh keyring，不进 renderer、数据库或日志。未登录时由 `gh auth login --web --clipboard` 打开浏览器，页面轮询；浏览器/非 Electron 明确显示不可用。`/more/account` 已换新页，旧 `AccountSettings.tsx` 休眠；本机内部 AgentCore 主体和底部 UserMenu 仍是隐藏技术身份，并未让后端 principal 变成 GitHub。
- 仓库项目管理：侧栏「消息」、命令面板入口改为「仓库项目」，新 `/repos` 直接可进（不加 HostedOnlyRoute），旧 `/messages/*` 重定向到仓库页；IM 后端、表、旧组件与测试保留休眠，未删除账号自动入群或公告依赖。首页显示本机 `gh` 当前账户与最多 100 个仓库的最近推送等真实字段，属于只读总览；没有做 clone、提交、push/pull、事件流或本地工作区与远端仓库映射。`/more/account` 与侧栏标签同步改 GitHub，宿主仍保留旧 PAT「Git 凭据」页和路由。
- 备份/回退：改前文件在 `tmp/ui-compact-settings-20261219/backup`、`backup-github`，追加补丁快照在 `tmp/ui-compact-settings-20261219/patched`。新文件可直接删；旧文件按 `backup*` 对应路径恢复。仅恢复本任务文件，不能整体 reset（工作树原有多方未提交改造）。`main/index.ts` 与 `router.tsx` 为避开原文件格式债只做最小增删，未全文件重排。
- 验证（日志 `tmp/ui-compact-settings-20261219`）：最终相关回归 22 文件 `210 passed`（`final-expanded.log`）；其中通用设置 `18 passed`，GitHub 两页 `7 passed`，主进程桥 `7 passed`。`tsc --noEmit` exit 0；改动自有 18 个文件 Biome check exit 0；全 renderer `check-ui-tokens` exit 0；`electron-vite build` exit 0（77s 左右），新 renderer 入口 `index-CvLGai2m.js`。`gh auth status` 显示本机 keyring 已登录、`gh api user` 与 `gh repo list` 真实只读返回；未读/打印 token。
- 视觉证据（同目录）：`07-general.png`、`07-general-appearance.png`（主题/字号/缩放同组）、`07-general-send.png`、`github-account.png`、`repository-management.png`。均由真实 Vite/AuthGate/当前组件渲染，1440×810；GitHub 页使用 `window.githubApi` 合成账号/仓库 stub，因为浏览器 harness 没有 Electron preload，不能把这些图当真实私仓数据或 Electron 登录验收。
- 未验证/下一步：活动 runtime 仍未重新打包/部署，用户当前窗口看不到本轮改动；未启动真实 `gh auth login` 浏览器授权（会改外部登录状态），未用重建后的 Electron 实际点刷新/读真实仓库；本地 push 仍由 Git/GCM/gh 配置决定，`/more/git` 的 PAT 只服务云端辅助，身份不一致风险需后续统一而非删除后端。工具箱审计（只读）：市场是本地通用 API 的数据库商店，本地库为空且无供给，建议藏入口并把旧市场深链收向技能区；「管理我的技能」目前跳账号库「交代」，不读磁盘，本机 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills` 扫描/只读展示尚未实现。联网搜索审计（静态）：本地实际走本机 API 的 SearXNG `localhost:18888/search`，包内无 SearXNG，DeepSeek 槽本地排除，不是官网直接带死；未动态探测是否为用户运行了 SearXNG。关于页更新链接与 Git 凭据页是否隐藏、哪套搜索后端保留，待用户确认再改，不在本轮写集。

## 2026-12-19 马尾辫：界面需求核验与真实缺口修复

- 核验基线：`HEAD=4194178` 已包含九项需求的主实现（唯一改动入口、工具箱技能区、设置胶囊、模式、提示词增强、单主发送图标、插话/排队、账号/会话思考档位修复），活动 v4 包中也能检出对应产物。本轮不重写这些实现，不新增依赖，未触碰并行会话仍在修改的 `SidePanel*`。
- 已修真实缺口（产品源码相对备份只增约 100 行）：通用设置的模式改为先成功写远端能力默认，再写本地权限；能力配方缺失或写入失败不再留下半套状态。新建旁聊继承本机裸聊的容器根，旧旁聊在解析本地绑定时从裸聊 owner 回退取根，避免落入云路径；项目旁聊仍只走文件夹根。生成中受理/排队成功仅在草稿仍是本次提交时清空，用户等待期间新输入的下一句保留。提示词增强迟到结果不得覆盖新输入、复活已发送草稿或撤销新编辑；本地 BYOK 改写 preflight 现在传入已选模型名（`assist/rewrite.py`）。
- 改动源码：`GeneralSettings.tsx`、`TurnComposer.tsx`、`useComposerSend.ts`、`sideChats.ts`、`conversations.ts`、`sidecarRouting.ts`、`server/.../assist/rewrite.py`。对应测试：`GeneralSettings.test.tsx`、`TurnComposer.test.tsx`、`useComposerSend.interject.test.tsx`、`sideChats.test.ts`、`sidecarRouting.bareScratch.test.ts`、`test_assist_rewrite.py`。编辑前备份与补丁后快照位于 `tmp/ui-ponytail-20261219/{backup,patched}`；回退单文件即恢复 `backup` 下对应路径，或按该任务 Diff 反选，不触碰其他未提交改造。
- 验证证据（日志均在 `tmp/ui-ponytail-20261219`）：首轮 7 文件 `116 passed`；改前相关 15 文件 `204 passed`（`baseline-focused.log`）。修改后 5 文件 `121 passed`（`after-targeted.log`）；`test_assist_rewrite.py` `12 passed`（`after-assist-pytest.log`）。反证回滚到改前产品源码时，新前端测试 `8 failed | 113 passed`，Python 新用例因 preflight 未收到 `model` 单败，恢复补丁后全绿；快照哈希恢复一致。
- 最终门禁：相关 15 文件 `181 passed`（`final-focused.log`）；Python `12 passed`、Ruff 通过、`git diff --check`（Python 目标）exit 0；`tsc --noEmit` exit 0；改动 11 个桌面文件 Biome check 与全 renderer `check-ui-tokens` 通过；`electron-vite build` exit 0（58.19s），写入 `apps/desktop/out/{main,preload,renderer}`，最新 renderer 大入口 `index-DkRlyWJF.js` mtime 00:55:31。`shoot-settings` 的原命令因本机 Playwright 缺 chromium-1228 失败，改用已装 chromium-1248 的临时脚本副本成功截取真实 Vite/AuthGate 渲染 `07-general.png`（1440×1000，证据副本在本目录）：四个胶囊、模式、新会话默认权限与插话布局一致、无溢出。工具箱子区由此前 `SkillConfigSection` 3 项与 `ToolboxPage.store` 4 项测试验证；现有 toolbox 截图脚本的页面标记已过时，未把失败截图当验收。
- 未验证/边界：没有重新部署或重启用户正在使用的活动 runtime、没有发真实消息或操纵其任务；本轮源码改动尚未进入活动包。未做真实 Magpie/BYOK 改写 E2E、真实旁聊双向 E2E、云 mid-flight 丢 ack 幂等重投；GPT-5/6 走 Chat Completions 的 `reasoning_effort` 仍未发送（Responses 与 DeepSeek 路径已发送，本轮未无依据改协议白名单）。下一步如需让本机用户看到本轮修复，应另选窗口空闲时构建并部署，沿用上方 v4 备份/回退流程，勿热复制活动目录。

## 2026-12-18 AgentCore 本地 v4 runtime 部署

- 已将 `apps/desktop/release/1.0.4/win-unpacked` 部署到 `E:\AgentCore-local-dev\20261218-runtime`。原活动 runtime 保存在 `E:\AgentCore-local-dev\20261218-runtime-pre-v4-2157`；旧备份 `E:\AgentCore-local-dev\20261218-runtime-prev` 也保留。部署前通过 AgentCore 窗口正常退出，随后确认 18474/18475 无监听。复制使用 `robocopy /E`，exit 1（复制新文件，无失败），25,076 个文件计数一致；活动与构建 `resources/app/out/main/index.js` SHA256 均为 `F7AE7909DA25E486AF7FD7A47AEA69C0ECB03430AADCA63EF8E793FBE7851F4F`。
- 活动包 `resources/app/package.json` 为 `agentcore-desktop@1.0.4`。安装程序 `apps/desktop/release/1.0.4/AgentCore-1.0.4-win-x64.exe` SHA256：`911C3A587CB6A210421EBBF898CA2540F4B0B4C1B12911C9CB1943D10BFC45D7`。包内确认 `initUpdater(mainWindow2, false)`、原子替换重试、conversation quarantine、EPIPE 安全文件日志/限频和 stdout/stderr EPIPE handler；渲染包含项目重命名与对话移动入口。
- 用 .NET `ProcessStartInfo` 启动活动 exe，并从子进程环境移除 `ELECTRON_RUN_AS_NODE`。启动后约 28 秒 API 仍拒连，随后 `/readyz` 返回 HTTP 200：`{"status":"ready","database":true,"disk":{"used_pct":96.3,"path":"C:\\Users\\C\\AppData\\Roaming\\AgentCore Local"}}`；18474/18475 各有监听。`C:\Users\C\AppData\Roaming\AgentCore Local` 存在，旧名 `agentcore-desktop` 不存在。活动 Electron/API/PostgreSQL 进程均来自活动 runtime。系统盘当时剩余约 18.9 GB；未做任何数据清理。
- 后续复核拿到真实 PostgreSQL PID 38492 的命令行 `-D` 参数，目录精确为 `C:\Users\C\AppData\Roaming\AgentCore Local\postgres`，路径存在，`PG_VERSION` 内容为 `18`。首次只按空格解析参数误截成 `...\AgentCore` 而报错；改为按引号解析后与预期路径相等，确认未发生数据库漂移。
- 源码链独立复核：`build:win`/`build:unpack` 经 `bundle-local-api.mjs` 和 `package-local.mjs` 设置 local build 并验证 `api-runtime`、`local-renderer`、本地 API origin；`startup.ts` 在首批路径消费者前将 Electron `userData` 固定为 `%APPDATA%\AgentCore Local\electron`；`index.ts` 只从打包的 API runtime 启动服务；PostgreSQL `databaseDir` 固定为 `<localRuntimeRoot>\postgres`，只接受 PG_VERSION 18 且拒绝覆盖现存 cluster。与活动解包包的 runtime 路径实测吻合。
- **安装器动态验收仍缺**：本轮尚未运行 `AgentCore-1.0.4-win-x64.exe` 完成 NSIS 安装，因此不能声称安装器安装后的首启/快捷方式路径已验收。下一次在 AgentCore runtime 可安全退出时，先选隔离安装目录运行该安装器，再核对安装后的 exe 进程路径、`/readyz` disk.path、PG `-D`、既有 profile 与数据样本；未核验前不得把“解包部署通过”扩写成“安装通过”。当前 AgentCore 窗口显示其他项目仍在执行，未停止 runtime、未启动安装器。
- 空闲基线 CPU 采样 5 秒：主进程 PID 52716 增量 0.06 秒、两个 renderer PID 119000/106016 分别 0.02/0.05 秒、GPU/辅助 PID 32816 为 0.22 秒。此采样未包含真实发送；部署后 `main-errors.log` 尚不存在，不能据此宣称发送失败路径已复测。历史运行日志确有 DeepSeek 403/model_access_denied，但不是本次发送证据。
- 尚未归档 AgentCore 对话。已确认服务端 `PATCH /v1/conversations/{id}` 接受可逆 `archived` 字段；候选对话为 `48cbebbf`、`aba907f5`，`c0224ee8` 范围待裁定，旁聊需随父会话关系谨慎处理。部署时 CUA 窗口后来显示另一个项目的活动回合，故未向该对话输入、未执行归档，也未通过 DB 直改。
- 下一步：在 AgentCore 窗口空闲且确认目标对话后，复测真实发送错误可见且 CPU 稳定；再按用户此前已授权范围通过 UI/API 归档明确属于 AgentCore 的会话，并读 `conversation_preferences.archived` 验证。若需回滚，先正常退出活动 v4，把活动目录移到新备份名，再将 `20261218-runtime-pre-v4-2157` 改回 `20261218-runtime`；不要触碰 `AgentCore Local` 数据目录。
- 收尾命令实测：`git diff --check` exit 0；`python C:\Users\C\.atomcode\hooks\dev_gate_selfcheck.py` 输出 `DEV_GATE_SELFCHECK_PASS`，exit 0。HANDOFF 编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-v4-deploy-20261218-2218.md`，SHA256 已核对一致。
- 2026-12-18 23:51 客户端右侧面板收敛：`SidePanel` 只在活动/工作区/改动固定工作区面板激活时挂载 `ActivityEnvironment` 与 `ActivityNavigation`；终端、浏览器及其它内容 tab 不再显示活动、上下文与统计、文件、改动导航。顶部 tab strip 移除重复的「改动」tab，唯一入口保留在工作区活动导航；内部 `CHANGES_TAB_ID` 状态与面板内容仍保留。定向测试 `SidePanel.popOut.test.tsx` + `SidePanel.runMount.test.tsx`：2 files / 17 tests passed，exit 0。回归覆盖终端/浏览器隐藏导航、单一改动入口、活动面板仍能切到改动且保留详情 tab。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-sidepanel-scope-20261218-2353.md`，SHA256 已核对一致。
- 2026-12-19 00:17 修复当前 worktree 的 workspace dependency 漂移：`apps/desktop/node_modules/@agentcore/contract-rest-types` 原 Junction 错指向主 checkout `C:\Users\C\AgentCore-markdown-mainline-20261205\source\packages`，导致当前 worktree 的 `ConversationSummary` 关系字段与 `RunPlanRunEntry.dispatch_batch_id` 不可见，`tsc` 报 4 个错误。执行 `CI=true pnpm install --offline --frozen-lockfile --ignore-scripts`，exit 0；Junction 已指向当前 worktree `packages/contract-rest-types`，关系字段可读，`pnpm exec tsc --noEmit` exit 0。随后旁聊关系、SideChat、SidePanel side chat、插话和占用发送回归：5 files / 33 tests passed，exit 0。该修复只刷新 node_modules workspace 链接，未修改源码、锁文件或用户数据。
- 本轮定向 UI/交互测试：设置/技能/模型/发送共 7 files / 148 tests passed，exit 0；覆盖通用设置胶囊切换、模式/默认权限、技能配置、思考强度、生成中单图标、发送/排队/插话。仍未以真实 GUI 复测旁聊 API ack，也未完成 NSIS 安装器首启验收；这些不能用单测替代。
- 2026-12-19 00:17–00:24 安装器验收阻塞复核：活动 v4 仍正常运行，`/readyz` HTTP 200、`database=true`、disk.path 为 `C:\Users\C\AppData\Roaming\AgentCore Local`，旧 `agentcore-desktop` 目录不存在；活动进程均来自 `E:\AgentCore-local-dev\20261218-runtime`。但 AgentCore 窗口当前正在编辑用户的其他项目（“人格”与内容蒸馏工作台），不能关闭以释放 18474/18475，也不能启动 NSIS 安装器抢占端口。安装器已只读记录：`apps/desktop/release/1.0.4/AgentCore-1.0.4-win-x64.exe` SHA256 `911C3A587CB6A210421EBBF898CA2540F4B0B4C1B12911C9CB1943D10BFC45D7`；静态 NSIS 配置为 per-user、可选安装目录、非 one-click，但这些不等于动态安装验收。下一次必须在用户任务结束且窗口空闲后，先正常退出 v4，再用隔离安装目录运行安装器，验证安装后 exe 路径、`/readyz`、PG `-D`、PG_VERSION=18 和既有业务数据抽样；当前不应强行结束进程或宣称安装通过。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-installer-blocker-20261219-0024.md`，SHA256 已核对一致。
- 2026-12-19 00:28–00:34 再次只读核对：AgentCore 窗口虽已最小化，但无障碍树仍显示“人格”编辑器正文处于焦点，以及内容蒸馏工作台；这仍属于用户进行中的任务，不能当作空闲。v4 runtime 保持 `/readyz` 200、`database=true`、disk.path 为 `C:\Users\C\AppData\Roaming\AgentCore Local`；本轮未关闭窗口、未停止进程、未启动安装器。安装器动态首启待用户任务结束后执行。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-installer-still-busy-20261219-0034.md`，SHA256 已核对一致。
- 2026-12-19 00:40–00:42 NSIS 包只读核验：使用活动解包目录自带 `resources/7z/7z.exe` 列出安装器，外层包含 `$PLUGINSDIR\app-64.7z`；从临时目录解出嵌套包后，`7z l -slt` 确认 payload 含 `resources\api-runtime`、内置 Python、`resources\api-runtime\site-packages\agentcore`。临时目录已清理。该证据证明 NSIS 包携带本地 API 资源，不能替代安装执行；当前窗口仍在编辑用户其他项目，未运行安装器。
- 2026-12-19 00:38–00:43 NSIS payload 精确文件核验：在嵌套包清单逐项查到 `resources\local-renderer\index.html`、`resources\api-runtime\site-packages\agentcore\main.py`、`resources\api-runtime\python\python.exe` 和 PostgreSQL `initdb.exe` / `postgres.exe` / `pg_ctl.exe`，每项均 `PRESENT`；`7z` 清单命令 exit 0，临时解包目录清理。活动窗口此时正在工具箱编辑“完整”能力方案，未碰 UI 或进程，安装后首启仍待验。
- 2026-12-19 02:06–02:10 **NSIS 动态安装验收通过**：用户确认窗口可关闭后，通过 AgentCore 原生窗口正常关闭 v4；复核 runtime 进程数 0、18474/18475 无监听，`AgentCore Local` 存在且旧 `agentcore-desktop` 不存在。运行 `apps/desktop/release/1.0.4/AgentCore-1.0.4-win-x64.exe` 的 NSIS `/S /D=E:\AgentCore-local-dev\20261219-nsis-verify`，`installer_exit=0`，隔离安装目录存在。启动 `E:\AgentCore-local-dev\20261219-nsis-verify\AgentCore.exe` 后约 38 秒 `/readyz` 返回 HTTP 200、`database=true`，disk.path 仍为 `C:\Users\C\AppData\Roaming\AgentCore Local`。活动进程全部来自隔离安装目录，旧 v4 进程数为 0；18474/18475 各有监听。安装后 PostgreSQL `-D` 精确为 `C:\Users\C\AppData\Roaming\AgentCore Local\postgres`，目录存在、`PG_VERSION=18`。`electron/local-store/meta.json` 仍存在，SHA256 `F29F3BF607CEF9B389DE276BB00E92D8210C491DA9322A10233BCE974F0EED12`，JSON 可解析，conversation JSON 数量为 5；确认安装器没有新建旧数据根，也没有替换既有本地数据库。安装后 `resources/app/package.json` 为 `agentcore-desktop@1.0.4`；安装 exe SHA256 `3C2BC1ACA8A9E3810A2EF6B1A1E2B1695B1BC5DB5CCD0AAF89B34E98CC22F547`，与 v4 解包构建 exe 相同。首次最终核验脚本只因 PowerShell 分组表达式失败，未改变状态；改用简单筛选后完整验证通过。
- 2026-12-19 02:18 安装后日志只读复核：`electron/logs/main-errors.log` 不存在；按安装时间过滤 `desktop.jsonl`（UTC `2026-12-18T18:06Z` 之后）未找到新的发送 placeholder、stream path、LLM failure 或 EPIPE 记录。该证据只说明安装后尚无匹配请求/错误日志，不能证明真实发送失败路径已复测。安装后 `/readyz` 仍为 HTTP 200、`database=true`，local-store meta SHA256 与安装验收时一致，5 个 conversation JSON 保留。下一步须选定明确的 AgentCore 测试会话/测试文本后执行真实发送失败与旁聊回执验收；随后按已授权范围归档明确属于 AgentCore 的会话并读回 archived 状态。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-postinstall-log-audit-20261219-0218.md`，SHA256 已核对一致。
- 2026-12-19 02:31 真实发送 CUA 尝试未执行：从设置页创建新对话后，首次 `setValue` 使用旧无障碍快照 ID，CUA 返回 `INVALID_ELEMENT`，输入没有派发；系统随后报告用户/程序交互窗口。重新只读获取树时，当前页面已切换为 AI-Hub 旧会话且显示新增用户内容，因此停止所有 UI 操作；未发送诊断消息、未更改该会话、未执行归档。当前发送失败与 EPIPE 的安装后真实路径仍未验证。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-send-path-cua-stale-20261219-0231.md`，SHA256 已核对一致。
- 2026-12-19 02:20–02:23 复核发送验证状态：安装后 `desktop.jsonl` UTC `2026-12-18T18:06Z` 起无 `send.assistant_placeholder` / `turn.stream_path` / `llm.call_failed` / EPIPE 匹配记录；`main-errors.log` 不存在，`/readyz` 仍 200/database=true，安装目录进程 24 个，旧 v4 进程 0。尝试在独立新对话中填写诊断文本时，首个 CUA `setValue` 返回 `INVALID_ELEMENT`（旧快照 ID），输入未派发；随后系统通知用户/程序操作该窗口，重新读取后显示 AI-Hub 的“家庭AI中枢V2接手任务”且有“执行中”标记。未重试、未向 AI-Hub 发送消息、未做归档。下一步需在 AgentCore 窗口不处于用户编辑/活动回合时重新建立干净测试会话，并且确认后按 UI/API 正常入口归档明确属于 AgentCore 的会话。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-aihub-window-active-20261219-0223.md`，SHA256 已核对一致。
- 2026-12-19 02:26 再次核对：AgentCore 无障碍树仍显示 AI-Hub“家庭AI中枢V2接手任务”执行中；随后的系统事件再次报告用户/程序交互窗口。继续保持只读，不在活动会话中输入或归档。Goal 剩余项为安装后真实发送失败/EPIPE 路径、旁聊 API 回执，以及 AgentCore 历史会话归档读回。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-active-aihub-block-20261219-0226.md`，SHA256 已核对一致。
- 2026-12-19 10:32–10:50 **安装后真实发送失败验收通过**：确认 AI-Hub 回合结束后，在安装实例 `E:\AgentCore-local-dev\20261219-nsis-verify` 新建独立空白对话，使用 CUA 正常输入并发送 `本地安装后发送链路验收。请只回复：收到。`。界面真实显示 `DeepSeek API Key 无效或无权限，请更新后重试。`；测试会话 ID `696106b3-eeed-4937-8659-0a8fb310d9c1`。`desktop.jsonl` 记录 `send.assistant_placeholder`、`turn.stream_path`（via sidecar）、`finish_reason=error`；后端 `runtime.log` 记录同一 conversation 的 `LLMAuthError`、上游 403、`model_access_denied` 和 `inference.proxy_stream_error`。安装后 `main-errors.log` 不存在，未发现 EPIPE。CPU 采样后台 job `pwsh-7f5f2b0dc1de4415` 完成 exit 0，5 秒内 AgentCore 主进程 CPU delta 为 0.00，Python 最高 0.38 CPU 秒，未出现高 CPU 忙循环。
- 2026-12-19 10:42–10:50 **AgentCore 历史会话归档读回通过**：客户端“全部对话 → 已归档”列表显示并检索到三条明确属于 AgentCore 的会话：`AgentCore 模型串扰与本地启动修复`、`我的AgentCore还有什么可以优化空间`、`工作系统第一性原理审查与重构`，均在 `已归档 6` 视图中可见。当前测试会话因模型失败未完成标题落库，搜索其临时标题/正文未找到匹配，不对它做伪归档结论。旁聊真实 UI→API ack 仍未单独复测；旁聊关系/发送 hook 与组件回归已通过先前 5 files / 33 tests。
- 2026-12-19 10:52–11:08 **旁聊真实 UI→API ack 验收通过**：从已归档的 AgentCore owner 会话 `AgentCore 模型串扰与本地启动修复` 打开右侧面板，使用 `+` 菜单的真实“新建旁聊”入口创建旁聊；UI 显示独立 `旁聊：旁聊` 面板和独立 composer。发送 `本地安装后旁聊链路验收。请只回复：收到。` 后，旁聊真实 conversation_id=`49e46977-95e7-4205-a578-6f62d9e9c589`；前端 desktop.jsonl 记录 sidecar recovery/hydrate、`send.assistant_placeholder`、`turn.stream_path`、`finish_reason=error`；后端 runtime.log 记录 `conversation.created`、`chat.local_turn_begin`、上游 403 `LLMAuthError/model_access_denied`、`inference.proxy_stream_error`。旁聊 UI 显示同样权限错误，主会话未收到该消息，确认 pane 目标没有串台。CPU 采样后台 job exit 0，AgentCore 主进程约 0.02 CPU 秒/5 秒，Python 最高 0.50 CPU 秒/5 秒，未出现 EPIPE 忙循环。至此真实主会话发送失败、真实旁聊发送失败/回执、EPIPE 稳定性和 AgentCore 归档读回均有证据。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-sidechat-real-ack-20261219-1108.md`，SHA256 已核对一致。
- 2026-12-19 第 14 轮复核：安装实例 `/readyz` 仍 HTTP 200、database=true，安装目录进程 4 个主/renderer + 18 个 PostgreSQL + 2 个 Python（查询时实际分组数量：AgentCore 4、postgres 18、python 2）；旧 v4 目录无进程；`main-errors.log` 不存在。安装后时间段 desktop.jsonl 仍无新的发送/LLM失败/EPIPE 记录。CUA 当前仍显示 AI-Hub“家庭AI中枢V2接手任务”执行中，工具箱“完整”方案编辑器仍打开；期间系统再次报告该窗口有用户/程序交互。未切换窗口、未输入消息、未归档。需要等该 AI-Hub 回合结束，再在 AgentCore 新对话创建唯一测试草稿，执行一次真实发送并读日志/进程 CPU；随后用客户端归档明确属于 AgentCore 的会话并读回状态。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-round14-window-active-20261219-0242.md`，SHA256 已核对一致。
- 2026-12-19 第 18 轮复核：安装实例仍 `/readyz` HTTP 200、database=true，进程分组 AgentCore 4 / PostgreSQL 18 / Python 3，`main-errors.log` 不存在。CUA 仍显示 AI-Hub“家庭AI中枢V2接手任务”带“执行中”状态，页面文字显示该回合正在运行 `audit-repo.py --all-tests --health` 全仓审计；未切换窗口、未输入、未归档。真实发送/归档验收继续等待该回合结束。编辑前备份：`tmp/local-install-rootfix-20261218/HANDOFF.before-round18-audit-active-20261219-0246.md`，SHA256 已核对一致。

## 2026-12-17 安装资源热更新部分状态

- 当前安装文件 `E:\软件\AgentCore\resources\api-runtime\site-packages\agentcore\llm\model_profiles.py` 已写入修复，SHA256 `70FDFE359E1C8ABF0D43D76D6B643CEE8B0B4F1845B74ECA81DA8CA75F50024D`。回退副本在 `tmp/installed-hotfix-backup-20261217/model_profiles.py`，原始 SHA256 `05DB8EE7AB9BE963AEB8052594628DA96E88AC0599FCADD93747DB5169B82ACC`。主程序版本仍为 1.0.4.0。
- 真实安装入口为 `E:\软件\AgentCore\AgentCore.exe`。Electron 外壳未完成启动；按安装包链路手动启动 PostgreSQL/API runtime 后，`/readyz` 返回 `status=ready,database=true`。随后用户反馈 Electron 的 Local startup failed 提示端口 18474 occupied；确认占用者是本轮自有 API PID 4368 和 PostgreSQL PID 112356。已通过 API `shutdown` stdin 与安装包自带 `pg_ctl stop -m fast -w` 优雅停止，18474/18475 均已释放。用户需重新打开 Electron 让其自主管理 runtime。
- 用户态 `C:\Users\C\AppData\Roaming\AgentCore Local\runtime.log` 没有本次 `[startup]` 记录；历史行含 `disk.high_watermark`，当时最低记录剩余空间约 3.6 GB。当前系统盘剩余约 23.5 GB。磁盘压力是历史告警，尚未证实为本次启动退出原因。
- 当前没有 AgentCore Electron/API/PostgreSQL 进程；本地 PostgreSQL 数据目录与 `PG_VERSION=18` 保留，临时 `bootstrap.json` 在 API 就绪后删除。端口 18474/18475 空闲。Computer Use 请求曾超时，未绕过该限制操作窗口。
- 新 installer 仍未生成。当前 worktree 缺少 `apps/desktop/package.json` 与打包配置。热补丁回退方法是复制上述备份文件回目标路径并比对原始 SHA；API 手工恢复依赖安装包自带 postgres 二进制、`local.env`、现有 `identity.json` 与持久 API 终端。

## 2026-12-17 全量回归与安装更新结果

- 服务端完整入口 `python -m pytest --tb=short -q` 已真实运行至约 67%，随后出现多项失败、错误并触发 pytest 超时，命令 exit 1。输出包含 `[WinError 1225] 远程计算机拒绝网络连接`，涉及 platform memory rules 与 journal 写入；不能称全量通过。此前定向 46 passed 仍有效，但不替代全量结果。
- 当前 worktree 无法生成可信桌面 installer：`apps/desktop/package.json` 与 `electron-builder.config.mjs` 均已被既有工作区差异删除；此前 `tmp/hydrate16` 构建快照/installer 在当前 worktree 不存在。旧回退包仍为 `tmp/n14/AgentCore-1.0.4-win-x64.exe`。
- 当前安装目录 `E:\软件\AgentCore` 的主程序版本为 1.0.4.0，原安装解析器 SHA256 为 `05DB8EE7AB9BE963AEB8052594628DA96E88AC0599FCADD93747DB5169B82ACC`。曾按用户要求做可回退的单文件热更新，但重启后 AgentCore 立即退出，未通过启动验收；已用备份恢复原文件，回退后 SHA 与备份一致。安装目录当前无 AgentCore 进程。
- 结论：本轮没有更新当前安装版本。要正式更新，需先恢复/提供包含桌面打包入口的完整构建输入，生成含修复的新 installer，再在隔离环境完成首开验收后替换安装；不得继续使用未验收热补丁。

## 2026-12-17 自定义直连空模型遮蔽 Magpie 默认

- 根因：fresh local 的默认 assembly 没有 main 时，`_provider_first_fallback(..., allow_first_magpie=True)` 仍先读最早的 BYOK provider。自定义 vendor 没有 seed model；空模型分支抛出“请为直连服务商明确选择模型”，因此未运行 Magpie fallback。模型目录捕获该错误并返回空 `current`，同时仍列出 Magpie 模型。
- 修复：仅在允许 Magpie 派生默认的 mainless 路径中跳过空 BYOK model；有效 BYOK 仍优先。不可解密凭据继续 fail closed；不允许 Magpie fallback 的路径仍要求明确直连模型。没有写数据库或修改用户选择。
- 红测：修复前，临时真实路由场景断言 `/v1/users/me/models` 的 Magpie current，实际得到空 id，1 failed。为遵守批准的四文件写集，该临时探针已撤回；持久回归位于 `test_local_direct_catalog_profiles.py::test_custom_provider_without_model_does_not_hide_magpie_catalog_current`。将生产条件变异回旧逻辑时，该测试因 current.ref 为空失败；恢复后通过。
- 验证：从 worktree `apps/server` 执行 `python -m pytest -q tests/test_local_magpie_fresh_default.py tests/test_local_direct_catalog_profiles.py tests/test_model_profiles.py::test_provider_first_fallback_uses_url_seed_not_stored_column`，`46 passed in 14.85s`，exit 0。新模型目录回归涵盖自定义直连空模型与可用 Magpie；边界测试确认无默认 assembly 的空模型直连仍要求明确选择。Ruff 检查生产解析器和批准测试文件通过；`git diff --check` exit 0。
- 状态限制：未运行后端全量、桌面或真实 Magpie/API E2E。用户提供的 `turn_phase_gate` 丢弃 `delivery_status` 是独立未解决线索；现有日志不能证明该次长任务失败由模型回退导致。工作树保留原有大量未提交更改；本任务没有提交、推送、安装或发布。
- 写集：只修改获批的 `apps/server/agentcore/llm/model_profiles.py`、`apps/server/tests/test_local_direct_catalog_profiles.py`、根 `AGENTS.md`、本交接文件。`test_local_magpie_fresh_default.py` 是本轮前已存在的未跟踪文件；临时探针已撤回，不保留本轮差异。model_profiles、AGENTS、HANDOFF 原有工作区差异均保留。

## 2026-12-16 安装包 ready / replacement pending

New package: tmp/hydrate16/installer/AgentCore-1.0.4-win-x64.exe
SHA256: abae241ce36a395dd1b0b329e5b828dd1be438a8119fc29ac88df0ea7e12c4c8
Build: python -I -X utf8 tmp/hydrate16/build.py build -> build EXIT 0 (2262 inputs).
Staging: stage.py failed on Windows long paths; stage-longpaths.py resumed the agent-owned partial directory, exit 0, BUNDLES 179. First package attempt stopped before builder because staging was still in progress; no installer or installation was created by that attempt.
Packaging: python -I -X utf8 tmp/hydrate16/package-verified.py -> BUILDER_EXIT 0; NSIS_AND_PAYLOAD_INTEGRITY_PASS; exit 0. Reuses prior Electron proof only as baseline; no current-version Electron or installed acceptance is claimed.
Current input hashes checked after build; installed binary bundles still match n14. No install, publishing, commit, user data access or cleanup. Original evidence retained.
Next: request one explicit approval to replace E:/软件/AgentCore with this exact new installer and perform new isolated first-open acceptance; rollback package tmp/n14/AgentCore-1.0.4-win-x64.exe.


## 2026-12-15 空对话首开与等待期间来消息

当前工作树已有 12 月 14 日的等待分支，E 盘 n14 安装版保持原样。本次只在 ConversationPage.tsx 的等待状态中订阅目标对话是否已有消息，并在列表返回时复核可见内容。消息先到立即显示，列表先确认零条也自动显示。列表失败或消息缺失保留错误和重试。ConversationPage.hydrateAbort.test.tsx 增加消息先到、列表无可用记录、消息缺失、请求失败、切换路由用例。未访问真实用户数据，未提交、安装、发布或清理。

从工作树根执行 `python -I -X utf8 tmp/hydrate15/run.py green`，末尾可换成 slow、mutant、types，每次生成独立目录。原始 stdout.log 与 exit.txt 位于 tmp/hydrate15 下各次运行目录。green、slow、types 通过的页面与测试文件 SHA256 均同工作树。

- red-_tuxue06 在原有等待分支复现消息已到但加载遮罩仍在，1 failed，exit 1。focus-3oy53mjz 同用例修复后 1 passed，exit 0。green-u4vih2vx 定向 13 passed，exit 0。
- mutant-2hkhx18w 仅在隔离副本替换为 ecf65ed 的旧页面，慢列表用例按预期出现“对话加载失败”，1 failed，exit 1。
- slow-kfq1mwle 使用 jsdom 实际渲染页面与加载遮罩，走项目 React Query、listGrouped 和数据映射，模拟接口并延迟 grouped 4500 ms。实测 elapsed 4509 ms、alerts 0、grouped/messages/recovery 各 1 次，无点击。另测 grouped 拒绝时保留重试。2 passed，exit 0。本轮没有重跑 Electron 或安装版验收，旧包结果只对应当时源码。
- types-v61e1g1e 的副本缺 resolve-api-base-url.ts，补入副本输入后 types-ymy333cg 的 tsc --noEmit --incremental false 退出 0。开发自检使用隔离活动文件，selfcheck.log 末行为 DEV_GATE_SELFCHECK_PASS，exit 0。

回退时对照 tmp/hydrate15/before 下三份原文件，仅撤销本轮差异，保留先前修复和隔离证据。后续如需把结果交付到安装版，先读本节并核对当前工作树，构建与安装另行授权。

## 2026-12-14 Windows 安装验证与空对话首开修复

E:\软件\AgentCore 仍为当前安装目录。本轮仅在 tmp/hydrate14 建隔离包复测，未重装、启动真实用户配置或改安装文件。分支 claude/infallible-snyder-4dc50f，保留脏工作树，未提交、推送或发布。

- 根因：ConversationPage.finishHydrateReveal 的异步回调直接调用了 useGroupedConversationsSettled()。该函数内部使用 React Query Hook，违反 Hook 调用规则；异常被 hydrate 的 catch 捕获后显示为“对话加载失败”。此前新增的等待分支在 E2E 中 987 ms 就触发错误，而 grouped 请求在 5193 ms 正常返回。
- 修复：在组件渲染期间读取 settled 状态并写入 ref；异步回调读取 ref 最新值，不再调用 Hook。测试 mock 也使用 useRef 保持 Hook 调用约束，旧写法红灯为 1 failed / 7 passed，修复后通过。
- node node_modules/vitest/vitest.mjs run --no-color src/renderer/pages/__tests__/ConversationPage.hydrateAbort.test.tsx src/renderer/hooks/__tests__/useFileTabSource.test.tsx 在 apps/desktop 下返回 17 passed，exit 0。pnpm typecheck 返回 exit 0。
- 新源码副本 tmp/hydrate14/source-green 使用 2262 个工作树输入构建，electron-vite build --mode desktop-local exit 0；输入 SHA 与当前工作树一致。新包 tmp/hydrate14/package-green2 仅用于隔离 Electron 运行。
- 用 tmp/hydrate14/late-green2.mjs 延迟 /v1/conversations/grouped 4.5 秒实测：请求 200，FIRST_OPEN_NO_ALERT；隔离 Electron LOCAL_ELECTRON_PACKAGED_PASS checks=8，无页面错误、无推理请求，数据库正常停止。旧版本结果 FIRST_OPEN_FAILED 保留在 tmp/hydrate14/late-e.log。
- 保护文件复核 PROTECTED_BYTES_UNCHANGED=True，开发自检 DEV_GATE_SELFCHECK_PASS，git diff --check exit 0。没有改 DACL、重装、提交、推送、发布或清理旧证据。

服务端全集结果见下方定向回归段和 tmp/cold14/results.py 的逐用例台账；Windows 长路径下初始分批 runner 的失败已用受支持的短路径复测覆盖。当前仍有 7 项既有跳过，不将其表述为 0 跳过。

## 2026-12-14 桌面与服务端定向回归

分支 `claude/infallible-snyder-4dc50f`，HEAD `ecf65ed`，保留脏工作树。当前桌面结果取代下方旧桌面数字。服务端两项定向失败和全集覆盖已验证。当时尚未安装，现以顶部安装记录为准。

- 跨文件夹解析在当前工作树直接通过。取消测试过早触发，只改 `apps/server/tests/runs_executor/test_identities.py`，等三个不同工具回执都出现在下一轮请求后再取消。生产逻辑和原断言未动。回退仅反向应用该测试的差异。
- `tmp/session-surfaces-continuation-20261207/` 下各目录的 `pytest.log` 记录了初测 `pg-20261213T183513698379Z`（1 failed / 1 passed）、两次相关回归 `pg-20261213T185942757842Z` 和 `pg-20261213T190559493571Z`（各 86 passed / 0 skipped，exit 0）。隔离副本移除上报记录后 `pg-20261213T190130378089Z` 命中原断言，预期 exit 1。四个受保护文件复核通过。
- 用临时 HOME、USERPROFILE、APPDATA、LOCALAPPDATA、TEMP 和 TMP，沿用 `tmp/cold14/check.py` 的环境白名单。从工作树根执行 `../../../apps/server/.venv/Scripts/python.exe -I -X utf8 tmp/session-surfaces-continuation-20261207/verify-relationships-pg.py -- tests/runs_executor/test_identities.py tests/delegate/test_cross_folder_chain.py tests/runs_executor/test_shared.py tests/test_run_salvage.py tests/runs_executor/test_timeout_cancel.py tests/test_folders_tools.py`。工作树自身的 venv 缺 httpx，使用原项目解释器，源码取自工作树。

- 8 个渲染测试套件沿用 App 的 Radix Provider。BrowserPanel 等列表加载后再关闭，断言 DELETE 成功前后和失败后的页面状态。Windows 三项真实权限用例按 PowerShell 调用次数给出局部时间，未变更 DACL 或加密逻辑。
- `git_run` 使用 `dirname(cwd)` 作为 Git 向上发现的排除边界。旧实现两项失败，修复后含树超时套件 15/15。生产入口 `dispatch.ts` 调用 `opGitRun`，再调用 `runGitCapture`。新构建 `tmp/c14src/apps/desktop/out/main/index.js` 第 15160、15256、23215 行可核对。
- 根目录执行 `python -I -X utf8 tmp/cold13/check.py full` 返回 `892 passed (892)`、`7110 passed | 3 skipped (7113)`、exit 0，日志 `tmp/cold13/full-h5q_ytlup.log`。相同入口 `types` 返回 exit 0。旧全量 `full-hv_5jejz4.log` 仅作基线。
- `python -I -X utf8 tmp/cold14/regressions.py match` 两轮定向 141/141，逐名比对 `BASELINE_MATCH 48 OF 48 MISSING []`。相同入口 `mutant` 在独立副本触发 47 个指定失败和原非仓库用例，内层 exit 1，校验 exit 0。日志在 `tmp/cold13/{match-hvt45bcjf,mutant-hcuzbsvcv}.log`。
- 无 dotenv 的新构建与隔离副本只用 `tmp/cold14/check.py build`、`tmp/cold14/stage.py` 生成过一次，保留现有目录，重建另选新路径。实测 `node tmp/cold14/cold.mjs tmp/cold14/normal --packaged-dir=tmp/c14/win-unpacked`（隔离环境），`python -I -X utf8 tmp/cold14/proof.py normal` 返回 `CHECKS=8 BUNDLES=179 DIALOGS=0 INFERENCE=0 PORTS_FREE=2 API_EXIT=0 PG_EXIT=0`。同一构建 `--delayed` 运行后 `python -I -X utf8 tmp/cold14/proof.py delayed` 返回 `REAL_API_AFTER_OLD_DEADLINE`、`API_READY_MS 171105`、`CHECKS=8`、`INFERENCE=0`、`PORTS_FREE=2`，exit 0。
- `python tmp/session-surfaces-continuation-20261207/verify-protected.py` 返回 `PROTECTED_BYTES_UNCHANGED=True`，开发自检返回 `DEV_GATE_SELFCHECK_PASS`。回退只反向应用本次测试及 Git 边界改动，不整文件还原。旧证据、隔离副本和生成目录保留。

服务端最新收集的 11257 个用例均有终态，11250 passed、7 skipped、0 failed、0 errors，完整覆盖台账在 python -I -X utf8 tmp/cold14/results.py 输出中。该汇总命令自身返回 exit 1，因为脚本将任何 skipped 都判为非通过；不能描述为 exit 0 或零跳过。

下次接手先核对本节、README、分支和工作树。未获新指令不重装、提交或推送。旧全量超时与 Windows 长路径批次失败保留为历史证据，不覆盖最新覆盖台账。

## 历史交接

日期：2026-12-08。**进行中，不是完成或总体验收声明。**

## 工作位置与保护

- 仅在当前 worktree `.claude/worktrees/infallible-snyder-4dc50f`、分支 `claude/infallible-snyder-4dc50f` 继续；不得回写原 `source` / `dev/personal`。
- 批准方案：`C:/Users/C/.claude/plans/nifty-moseying-toast.md`。权威进度与失败记录：[session-surfaces-20261206.md](docs/02-架构/session-surfaces-20261206.md)。不重新审计/规划，不拆独立写入会话；最后只作一次 fresh whole-change review。
- 保留全部已有改动；不 reset、stash、切分支、push、发布、替换安装版或清理证据。用户后来明确要求“验收；提交”，已按单个提交授权创建本地 `ecf65ed`（287 files changed，git add/commit exit 0）；这不等于技术验收通过，也不授权自动追加提交或推送。**不可重跑 capture.py**。
- 另一个 fork 的取消恢复补丁必须逐字保留：`runtime/runs/executor/{terminal,shared}.py`、`tests/test_run_salvage.py`、`tests/runs_executor/test_shared.py`（均在 apps/server 下）。`verify-protected.py` 比对 capture-manifest；最近 `cancel-protected-task5.log` 为 preserved=true ×4、exit 0。
- 不读真实 key/profile、不调用付费或费用未知模型、不改共享供应商。仅用隔离 HOME/数据库/工作区；正常解释器可复用原 source 已安装 venv，但源码和输出必须在本 worktree。

## 交接保全证据（当前，2026-12-08）

- `python -I tmp/session-surfaces-continuation-20261207/prepare-handoff.py` 首次因Windows长路径失败（handoff-checkpoint.log，exit 1），原源码未改；改用manifest映射的短文件名后，handoff-checkpoint-short.log真实输出：ALLOWLISTED_CODE_FILES=15；LIVE_AND_BACKUPS_MATCH=True；REVERSE_PATCH_CHECK_EXIT_CODE=0；HANDOFF_EXIT_CODE=0；COMMAND_EXIT_CODE=0。
- 保全目录 `tmp/session-surfaces-continuation-20261207/handoff-20261207T172806654913Z/`：manifest.json记录15个代码/契约文件的源码路径、短副本路径、SHA256、大小、当前branch/HEAD；code/*.bin为逐字副本；tracked.patch只含已跟踪代码差异，两个未跟踪文件在code副本中。reverse检查仅是`git apply --check --reverse`，没有实际应用/改写源码或Git状态。不复制真实配置、密钥或profile。
- 本轮交接前再次 `verify-protected.py`、主动dev_gate_selfcheck、git diff --check，分别exit 0/0/0；证据handoff-protected.log/handoff-dev-gate.log。生成paths的CRLF→LF警告保留。菜单后full已返回exit 1：3 failed/876 passed suites、4 failed/6953 passed/3 skipped tests、1768.66s；完整四项失败及证据见菜单接续段。新会话尚未创建；下一步按用户要求顺序接管。

## 接替会话当前状态（2026-12-08）

- 顺序接替会话已通过EnterWorktree(path)进入原infallible-snyder工作树；真实cwd/branch/HEAD与manifest一致。15/15 live与backup SHA匹配、两未跟踪源码仍在，四保护preserved=true，核验exit 0。父会话已收到逐项实测接管证明；本会话是唯一后续写入者。
- 已读既有reconcile/accept/claim/API/normal local dispatcher；只扩展tmp原生驱动`--uncertain`，尚无新生产改动。窗口为真实claim提交后、回执尚未进入所属renderer时forcefullyCrashRenderer；恢复走正常GET/原60s cutoff，检查needs-confirmation、同四ID、零新增Message/provider消费、UI警告及进程重启不重投。不能冒称执行中Sidecar crash或外部副作用exactly-once。
- `uncertain-build-source-check.json`真实核对2086个desktop源码及3个投递后端源码与菜单recipe一致，mismatches=[]、exit 0；node --check两驱动exit 0；native-test-provider.test.mjs为4/4、exit 0（回归baseline，不伪称TDD RED）。Context7查询fetch failed，不作有效文档证据。
- 首轮`--uncertain`已返回exit 1（`native-uncertain-first.log`；attempt-2026-12-07T18-08-44-081Z-ff0e1a9a）。真实claim已processing，renderer PID81876实际crashed/exitCode2，但驱动在crash后unroute报Target crashed，未到恢复/needs-confirmation检查。API/PG关闭exit 0、graceful=true/forced=false、bundle SHA不变。失败证据保留，不能计uncertain通过。
- 驱动最小调整为crash前unroute、存活main的webContents.reload恢复并核新renderer PID；只读PG脚本按真实turn_queue_items字符串ID核对Message/journal/lease/FIFO，在崩溃前/恢复后/进程重启后取事实。最新两驱动node --check及Python AST检查输出NATIVE_DRIVER_SYNTAX_PASS、exit 0；行为尚未验证。第二轮已exit 1（native-uncertain-second.log，attempt-2026-12-07T18-22-11-665Z-a2d6e1d8），仅2项前置checks：首次主会话发送按钮禁用30s，未进入Sidecar/投递/crash。截图已目视为编辑区空白且能力菜单打开，page_errors=[]；API/PG正常close0、graceful=true/forced=false、bundle未变。不能归因为环境或crash驱动修正。下一轮只加只读composer填入/焦点事实与Playwright trace，不改变产品、原动作预算或盲重试。第三轮native-uncertain-third.log亦exit1：8项前置通过、seed成功，真实claim processing且只读PG四类计数0，renderer92304→98012，但现装Playwright Page/CDP永久crashed状态导致locator拒绝。trace与失败保留；恢复路径现改复用正常owned进程关闭/重启并重新取得Page，不patch库内部或产品，尚待行为验证。第二轮发送禁用未复现，根因未明。原桌面四失败、后端full与其余SC仍未关闭；最终唯一fresh review尚未运行。没有追加commit/push。

- 第四轮uncertain命令14 PASS/exit0，产物离线交叉核对exit0（uncertain-fourth-artifact-check.log）：同四ID、60.773614s真实cutoff、PG三检查点四类计数0、provider0、真实main18236→4400→15000、三次正常关闭与bundle不变。恢复后警告截图已目视。发现crash JSON错把Windows shell句柄标成main，二次重启截图为初始页；历史产物原样保留，不把它们当身份/二次UI证明。现装Playwright明确Windows shell=true。验证器改app-side PID比较，两个新断言RED2 fail→GREEN4 pass，改比launcher的内存变异2 assertion fail；restored已4 pass/exit0。第五轮fresh原生补强exit1，尚未到新增身份/二次UI/跨进程网络分支。全部仅tmp验证器，无生产修改；全套四失败及其余SC不变。
- 新SC/VC与开源依据详见权威台账“验证器身份补强”；追加二次重启后真实UI警告/GET和bootstrap全程网络审计，接受/claim总数各1。内联Python命令被范围检查拒绝未执行；简单tmp脚本首次GBK解码exit1、显式UTF-8后exit0，均留账。无新增依赖或追加commit/push。

- 第五轮失败已独立核：主seed DOM输入/按钮正常，真实Sidecar/provider已完成准确回复，但90s UI等待超时；随后failure截图是工具箱。trace显示无驱动后续点击时页面先回新对话再到工具箱，中途加号菜单打开；来源未诊断，不归因为用户/环境/产品。main58092、Sidecar/API/PG均正常owned关闭，bundle不变，无投递/claim/crash。细节与下一次只读输入/导航观测的有界SC/VC已落权威台账，不放宽超时、不盲重发。

- 第六轮uncertain已收14 PASS/exit0终态（native-uncertain-sixth-observed.log），同recipe下attempt-2026-12-07T18-57-30-773Z-5057d24b。独立`check-uncertain-artifacts.py <attempt> --strict-window`为UNCERTAIN_ARTIFACT_FACTS_PASS/exit0：60.707963s真实cutoff，同四ID、三PG检查点零Message/journal/lease/FIFO、provider不消费uncertain；main93748→70828→93660与原始审计一致，renderer56704实际crashed/exit2→49700；跨三进程accept/claim各1，二次UI查询GET同request。两张警告截图均已实际目视，三次graceful/无forced、bundle不变。五份guard audit与52项输入观测已读，第五轮导航未复现，第二/第五轮根因仍未诊断。窄窗口已具证，不外推执行中Sidecar crash/副作用exactly-once或全体验收。
- strict离线核验器反例RED1pass/5assertion fail→GREEN6pass，四个assertion-removal隔离变异各exit1、restored6pass、live checker未变、总exit0；证据uncertain-artifacts-strict-{red,green}.log、uncertain-checker-mutations.log、uncertain-sixth-artifact-check.log。只改tmp验证器/文档，无新生产修改、无追加commit/push。下一项原生stop隔离及A1/A2/多主实例/owner边界；全套四失败/后端full/最终fresh review均未关闭。详细SC/VC与命令在权威台账第六轮uncertain段。

- 已开始下一项原生停止隔离：fixture双真实HTTP取消审计干净RED1 assertion fail→全回归GREEN5pass/exit0；内存断连标记变异被同断言捕获exit1，restored5pass/exit0、live未变（native-stop-fixture-{red-clean,green,mutation}.log）。tmp驱动--stop-isolation双向点击生产停止按钮、检查同伴live/正常完成，SC/VC已记权威台账。原生命令后台be3jwctxk在途，日志native-stop-isolation-first.log，终态前不读；还不能计原生stop通过。当前主动devgate/四保护/diffcheck均exit0，无生产修改/commit/push。

- stop首轮be3jwctxk已终态exit1，不再在途：主方向fixture未见上游HTTP断连、原60s断言超时，反向未执行。原始Sidecar日志却证正确main/turn在点击后约74ms user_stop/cancelled、零输出回滚；截图主恢复发送/旁仍Thinking。缺after_stop recovery和peer正常完成，不能计stop通过。代理`proxy.py:725`在StreamingResponse建立前预读首块，此窗口未监听下游disconnect；正在用真实HTTP双请求反例验证，不删断连断言/不加超时。新SC/VC与开源依据已入权威台账；若改生产代理须新recipe。全部旧失败/产物保留，无追加commit/push。

- 代理首块窗口真实生产HTTP双socket反例已确认：target上游未断开，1 failed/exit1（proxy-disconnect-red.log）。最小生产proxy补Request接线和首块期间http.disconnect竞速/任务收拢；同目标1 passed/exit0，proxy/5xx/DB释放回归75 passed/exit0（保留2 anyio mark warning）。隔离副本仅去掉route接线同断言被捕获exit1，restored1 passed/exit0、live SHA不变；ruff排序首轮exit1后已重新检查exit0、四保护/devgate/diffcheck均exit0。原生停止仍未验收：新排除dotenv构建br00xmt0y在后台，日志proxy-disconnect-native-build.log；收到终态再读新recipe并跑原双向stop断言，不用旧bundle证明本修复。无追加commit/push，完整full/其余边界/唯一最终review仍待。

- 新隔离构建br00xmt0y已终态exit0（8.74s/59ms/56.97s），recipe=native-20261207T193451105772Z/recipe.json，snapshot=tmp/n193451。已用此新recipe后台启动双向stop bhlfsd1ws，日志native-stop-isolation-proxy-green.log；日志名不代表结果，收到终态前不读/poll。下一步核JSON/provider/原始审计与实际截图，不将单元75项通过冒充原生stop通过。

- 双向stop新recipe命令bhlfsd1ws已终态7 PASS / NATIVE_VALIDATION_EXIT_CODE=0 / COMMAND_EXIT_CODE=0（native-stop-isolation-proxy-green.log），不再在途。attempt-2026-12-07T19-37-07-470Z-bff1a5fe的JSON/provider/main审计/两次取消stderr/19项输入/三guard均已核；四张主旁peer-live/complete截图已实际目视。两方向仅目标上游aborted且finished=false，peer原turn继续live后正常完成，各持久user/assistant只一次匹配；无重试或peer误停。独立`python -I .../check-native-stop-artifacts.py <attempt>`为NATIVE_STOP_ARTIFACT_FACTS_PASS / exit0，可信点击→Sidecar取消分别62.556/70.769ms，不当上游断连延迟。main71904与launcher83380分开，四owned spawn/close成对，graceful无forced、bundle不变。MCP/bridge/edits各6次降级/拒绝及一次outbox重试后恢复原样入账，不称零警告；只支持adapter-backed窄停止窗口，real_model_e2e=false。首轮exit1保留，A1/A2、文件/diff、其余原生边界、桌面四失败、后端full和唯一最终review仍未关闭；无追加commit/push。

## 前期阶段记录（历史范围，不覆盖最新菜单检查点）

- Task 1–4 已有定向实施、回归、静态和隔离变异证据；**A1–C8/V0 仍未验收**。
- Task 5 的正常 cloud FIFO 与 Local/Sidecar dispatcher、稳定 request/user/assistant/trace、持久 owner、提交后设备唤醒、预览/确认 UI 已接入，仍在收口验证。
- 分页原失败：真实 PG 联合 `1 failed, 105 passed in 133.81s`、exit 1，tuple 游标 `uuid > character varying`。右侧显式转 UUID 后，定向真实 PG `1 passed in 11.62s`、exit 0；后端变异 baseline `52 passed in 261.01s`，但 8/9 项有效断言、1 项 initdb 90s 超时，restored 外围 600s 超时，总 exit 1，不能计通过。
- 最新扩大桌面回归（类型/格式后续调整之前）：30 suites、261 tests、65.16s、exit 0；仅自动测试，不是原生/真实模型 E2E。
- tsc 第四轮无诊断、exit 0；17 桌面文件只读 Biome 为 `Checked 17 files in 137ms. No fixes applied.`、exit 0；生成契约为 274 routes，REST 路径检查 exit 0。
- desktop 变异前两轮失败保留；第三轮 `delivery-desktop-mutations-third.log` 为 10/10 真实断言 kill、baseline/restored 各 31 tests 通过、live SHA 不变、总 exit 0。未放宽 5 秒时限。
- 普通生产 build：`desktop-build-final.log` 为三段 built in 1m 3s / 821ms / 4m 20s、exit 0；不是 desktop-local，不作为本地 API/PG 验证。配置仍会 loadEnv，隔离 HOME 不等于禁读包根 dotenv；后续原生构建只在排除 dotenv 的源副本中进行。
- 主动 dev gate：`dev-gate-selfcheck-task5.log` 有 `DEV_GATE_SELFCHECK_PASS`、exit 0。

## 当前检查点（2026-12-07）

- 第六轮 adapter-backed 原生投递：`native-deliveries-sixth.log` 与 attempt `native-20261207T094814001866Z/attempt-2026-12-07T12-04-23-367Z-5afbd6d3/` 已读取。真实输出两方向消费、busy 正常 Sidecar FIFO、稳定 request retry、Electron/API/PG 重启持久核对均 PASS，`NATIVE_VALIDATION_EXIT_CODE=0` / 外围 exit 0。两次 graceful=true/forced=false，bundle SHA 不变，截图已目视。仍非真实模型 E2E，lost_receipt / uncertain_crash / sidecar_restart 均 false，不宣称 A1–C8/V0 验收。
- 最新人工反馈“子会话输入框描述换行有 bug”：真实 Electron `--composer-layout` RED 为旁聊 editor bottom=939、placeholder 第二行 bottom=950（`composer-layout-native-red.log` exit 1，rect/空与多行截图已目视）。根因为原 stackBar/hideDefaultPlaceholder 只看整窗 isNarrow；最小产品改动仅 TurnComposer.tsx，ResizeObserver 按 shell 宽度<640 复用现有两行布局，宽变后重算草稿高度；无新依赖/发送链改动。组件 RED 1 failed/77 passed，GREEN 78/78（22.64s），31 套件扩大回归 303/303（93.86s），均真实输出 exit 0。首次 GREEN 因 jsdom 无 ResizeObserver 77 failed，沿现有组件兼容方式补 feature check 后通过，旧失败保留。
- `composer-mutation.log`：baseline 78/0、window-width-only 78/1（1 assertion）、restored 78/0，LIVE_SOURCE_UNCHANGED=True，总 exit 0。typecheck exit 0。新隔离 build `native-20261207T132452433169Z/recipe.json` exit 0；原生 GREEN b4450p9vh 已返回 exit 0（composer-layout-native-green.log；attempt-2026-12-07T13-40-00-240Z-ab056b97），旁聊 editor 365px、bottom=901，toolbar y=901；三行草稿 76px、文本完整，主栏 736px 不变；page_errors=[]、graceful=true、bundle不变。首组截图被正常完成 toast 遮住部分输入框，已仅等待 toast 自然消失后重跑补拍；最新 composer-layout-native-visual.log exit 0（attempt-2026-12-07T14-03-46-442Z-2de8363f），JSON 与无遮挡空/多行图片均已读取目视，尺寸相同、page_errors=[]、graceful=true/forced=false、bundle不变。原生 child/create/save/restart 也 exit 0，记录见下。最新桌面全量已返回 5 failed / 873 passed suites、6 failed / 6939 passed / 3 skipped tests，1551.36s，exit 1（desktop-full-after-composer.log），不称全仓通过。四保护/主动 devgate/diffcheck 当前均 exit 0，详 composer-protected.log/composer-devgate.log。没有追加提交/推送。

- 第四轮只增加 ARIA/DOM 观测，保留旧定位器：`native-deliveries-fourth-diagnostic.log` 返回 exit 1。真实项目行 ARIA 为 `button "本机传统 Surface fixture project"`，exact_role_matches=0 / text_role_matches=1；本轮稍后旧定位器仍进入 owner，说明纯项目名匹配不稳定，不把第三轮超时归因于产品缺按钮。
- 主/旁正常 UI seed 均收到真实 Sidecar→loopback fixture 回复（两条 PASS），没有真实模型 E2E。主→旁 preview/accept 已取得稳定四 ID，但驱动因 dialog 下两个同名“关闭”按钮 strict violation 停止；receipt 仅 accepted，未执行持久 completed/Message 校验，不能算投递消费通过。
- 证据：`native-20261207T094814001866Z/attempt-2026-12-07T11-19-05-265Z-f76b0391/` 的 native-project-aria.yaml、native-project-dom.html、delivery-evidence.json、native-result.json、native-failure.png（已目视）。graceful=true/forced=false、产品 SHA 不变。仅驱动改为包含准确项目文本的 role 按钮，以及具有准确可见“关闭”文本的 dialog 按钮；产品无改动、时限不变，后续 fresh 重跑。

- 第五轮 b3rrjm384 exit 1（native-deliveries-fifth.log；attempt-2026-12-07T11-33-10-439Z-ee689df8）：新项目定位已正常进入并完成主 seed，创建独立旁聊后刷新，隐藏的旁聊 composer 30s timeout。截图已目视：旁聊标签仍存在，激活的是工作区；services/sideChats.ts:71 的恢复契约是 activate=false/reveal=false。驱动补正常点击恢复的旁聊标签再发送，不改产品、不删恢复检查。无投递；graceful=true/forced=false、bundle SHA 不变。
- 本轮只读保护输出 preserved=true ×4 / PROTECTED_BYTES_UNCHANGED=True，主动 DEV_GATE_SELFCHECK_PASS，git diff --check，均 exit 0（native-locator-protected.log、native-locator-devgate.log）。不存在的 stores/sideChat.ts、stores/sidePanel.ts 和 layout/TabChip.tsx 已纠正为 services/sideChats.ts、stores/sidePanel/、components/ui/tab-chip.tsx；检索错误不作产品缺失结论。

- 最新 child 原生 attempt `native-20261207T132452433169Z/attempt-2026-12-07T14-06-21-227Z-014df727/` 已核对 JSON、审计和两张截图；创建独立空历史子会话、保存旁聊同 ID、真实 Electron/API/PG 重启持久关系三项 PASS、总 exit 0（native-child-sidechat-current.log）。进程 Electron 21128→26840、API 60920→18028、PG 60468→60656，均自有正常关闭，无 forced。重启图仅证明树仍在/侧面板隐藏，不证明自动激活旁聊或 Sidecar 重启。
- 最新 full 六失败已读详情：gitRepoStatus stage→commit、local-runtime 凭据持久化/缺身份两项、ModelSettings 首项均 5000ms timeout；packaging-native-deps actual=[embedded-postgres,node-pty]、expected=[node-pty]；SubscriptionSettings 用例的 2026-11-17 到期日已在当前日期之前，产品显示宽限而断言仍找“至”。没有修改这些产品/测试，不调时限、不凭观察归因为环境。`verify-final-desktop.py current-failures` 精确复验已返回 3 failed/2 passed suites、3 failed/71 passed tests、22.80s、exit 1；gitRepoStatus stage→commit 1549ms、ModelSettings 首项368ms通过；local-runtime 缺身份项仍5000ms timeout，另外两项断言仍失败。旧 full 仍失败。恢复首轮 bcvx2hi5t 已失败 exit 1（native-recovery-first.log；attempt-2026-12-07T15-33-49-869Z-49017d67）：关闭仅移视图/busy FIFO PASS；丢提交回执后重挂载的同 ID GET 返回 completed、fixture 一次，但旁聊仍 Thinking…，UI 90s timeout。旁聊仅 loadLatestWindow、未见其 recovery 日志；正在补采持久 Message/journal 与 IPC 快照，尚未产品修复。graceful=true/forced=false、bundle 不变。外层 Sidecar 真重启分支未到，uncertain crash 仍未验证。

## 旁聊恢复接续（2026-12-08）

- 固定真实回合在途的 `native-recovery-held-red.log` 再次 exit 1（attempt-2026-12-07T15-53-17-253Z-488693ee）：fixture 一次消费、持久 Message/ledger 已完成，旁聊 Thinking 90s 超时。截图已实际目视，正常自有关闭、bundle 不变。诊断轮曾 exit 0 只反映时序，不算修复。
- 新 useBesideHydrate 测试补正 mock 导出后干净 RED `2 failed/2 passed`、9.04s、exit 1。最小修改 ConversationSplitView.tsx：cold/warm 均复用 loadRecovery + runHydrateAttachSettle；不借主路由焦点 guard，不重复已有 local stream，卸载后不投影迟到恢复。不改发送/FIFO/IPC 协议。
- GREEN `pane-recovery-green.log` 为 4/4、10.85s、exit 0；11 套件主旁恢复/订阅扩大回归 `pane-recovery-regression.log` 为 122/122、47.84s、exit 0。typecheck exit 0；Biome `Checked 2 files in 39ms. Fixed 1 file.`、exit 0。生产 import/call 与 SideChatDock/split 两处消费已检索核实；静态接线不是原生 E2E。
- 三项隔离变异已核读 `mutations-20261207T161403650547Z/summary.json`：baseline/restored 各4项、exit 0；省略settle、warm跳恢复、卸载后迟到投影分别 exit 1，真实断言2/1/1项；LIVE_SOURCE_UNCHANGED=True，总 exit 0。排除 dotenv 的 desktop-local build `native-20261207T161408400276Z/recipe.json` 已 exit 0，三段29.30s/215ms/1m41s，snapshot=tmp/n161408。用新 recipe 的固定在途 `--recovery` boq4bncry 已返回 exit 0（pane-recovery-native-green.log；attempt-2026-12-07T16-20-43-994Z-a07120b3）。终态 JSON、provider 请求、main 审计及丢回执/重启截图已实际核读和目视：14 项检查；同 request 仅1 POST、7次同ID GET，目标 user/assistant 各1条、fixture消费1次，四ID保持一致；旁聊自身cid真实 live attach 后收到 complete 正文，main active_id 不变。Electron 33912→29840、API 93260→70564、PG 55844→37128、Sidecar 59432→90744；新 SURFACE_RESTART 请求含旧主/旁历史。page_errors=[]、两次graceful且无forced，产品bundle不变；独立解析断言 native-recovery-evidence-check.log 为 exit 0。2085个desktop源码SHA与新构建记录一致（pane-recovery-build-source-check.log，exit 0）。这是 adapter-backed integration，非真实模型 E2E，不覆盖 uncertain crash。恢复后正式 full `python -I tmp/session-surfaces-continuation-20261207/verify-pane-recovery.py full`（bkknjxxe9；pane-recovery-desktop-full.log）已返回exit 1：3 failed/876 passed suites、3 failed/6946 passed/3 skipped tests、1337.79s；完整失败名见下方菜单接续段，不把旧在途状态当当前状态。既有六失败和 uncertain crash/停止隔离/多主实例/A1–C8/V0 边界继续有效。主动 DEV_GATE_SELFCHECK_PASS、四保护preserved=true与git diff --check均exit 0（pane-recovery-devgate/protected.log）。没有追加 commit/push。

## 旁聊顶部菜单接续（2026-12-08）

- 用户要求截图同款菜单后继续原验收。SidePanel 的旁聊标签现用既有 Radix ContextMenu，顺序为 Rename side chat / 分离到顶层 / 分隔线 / 关闭侧边聊天；新增 SideChatTabMenu.tsx（未跟踪文件须保留）。重命名复用现有mutation；关闭仅移视图；分离用新owner-only `POST /{id}/detach-side-chat` 清parent/side-owner并saved=true，不克隆、不删历史或取消执行。sameID/birth project/root/config/FIFO不变，前端只patch关系字段；跨账号迟到rename失败/detach回执不污染新cache。
- 干净桌面RED为8新增失败/4原有通过，PG missing endpoint RED为1 failed/2 passed/16 deselected（exit 1；权限两例当时只因404通过）。GREEN关系文件19 passed/80.43s、SKIPS=0、exit 0；关联桌面10 suites/164 tests/47.88s、exit 0。首次GREEN的唯一夹具失败是模态框隐藏背景标签，改为取消后再查询，未改产品模态行为。桌面4/4、后端3/3隔离变异均真实断言捕获，baseline/restored为0，live SHA不变，详side-menu-*-mutations.log；不是超时kill。
- 新契约275 routes/templates，生成diff仅增加detach路径/类型，side-menu-contracts-clean.log为exit 0，fresh HOME/env白名单、禁dotenv/真实HTTP/下载。第一次POSIX env -i调用Windows解释器没有真实生成输出，外层0无效，日志保留；改用已有Python白名单方式后才有产物。新契约typecheck无诊断exit 0；只读Biome Checked 5 files in 28ms. No fixes applied.、exit 0。Ruff/node --check/diffcheck为0，主动DEV_GATE_SELFCHECK_PASS、四保护preserved=true×4为0，证据side-menu-dev-gate/protected.log。
- 新排除dotenv构建native-20261207T165925391758Z/recipe.json、snapshot tmp/n165925，build exit 0；2086个desktop文件以及crud/repository源码SHA与live一致。真实 `verify-native-surfaces.mjs <该recipe> --menu` 为10项PASS、exit 0（side-menu-native.log；attempt-2026-12-07T17-08-38-323Z-2bb7db9c）。已读JSON/进程审计、实际目视并发出菜单与分离截图；改名、close→reopen、sameID分离到左侧、main focus不变。Electron89904→26568、API11444→59548、PG6836→36448，均实际重启且两次graceful/无forced，page_errors=[]、bundle不变。重启截图仅能看见树与loading，持久关系由API断言证明，不当对话渲染完毕证明。场景为空历史UI/API，无Sidecar/模型调用，不声称真实模型或在途执行E2E。
- 上一恢复后的完整桌面bkknjxxe9已返回exit 1：3 failed/876 passed suites、3 failed/6946 passed/3 skipped tests、1337.79s。失败为local-runtime缺身份/partial profile原5000ms timeout、packaging-native-deps embedded-postgres预期不一致、SubscriptionSettings过期日期断言；该轮不含菜单，不改时限/断言掩盖，不能称全仓通过。上文旧“仍在途”属于历史状态，以本段为准。
- 菜单后正式full `python -I tmp/session-surfaces-continuation-20261207/verify-side-menu.py full`（ba0fouybo）已收终态：`3 failed | 876 passed (879)` suites、`4 failed | 6953 passed | 3 skipped (6960)` tests、1768.66s，VALIDATION_EXIT_CODE=1 / COMMAND_EXIT_CODE=1。底层命令 `pnpm --filter agentcore-desktop test --run --maxWorkers=2`；side-menu-desktop-full.log与verify-full-20261207T170951101857Z/output.log/result.json已核读。
- 本轮完整失败四项：①src/main/__tests__/local-runtime.test.ts > local runtime profile > generates independent random credentials, persists without reseeding；②同suite > does not regenerate missing identity or partial profile；二者原5000ms timeout，观测6377ms/7430ms。③src/main/__tests__/packaging-native-deps.test.ts > desktop production deps > only lists native modules that must exist on disk in the packaged app；actual=[embedded-postgres,node-pty]、expected=[node-pty]。④src/renderer/pages/more/__tests__/SubscriptionSettings.test.tsx > SubscriptionSettings > marks the matching published seat as 当前 and turns its CTA into 续费；找不到`/至 2026年11月17日/`。未改测试/时限掩盖，也没有完整干净HEAD对照，不能归为全与本次无关。
- 同一完整full中本轮三个相关套件真实通过：TurnComposer 78 tests/8984ms；SidePanel.sideChats 12 tests/5313ms；useBesideHydrate 4 tests/276ms。它们通过不抵消完整full四失败。交接收口再核manifest：HANDOFF_FILES=15、SOURCE_OR_BACKUP_MISMATCHES=[]、HANDOFF_RECHECK_EXIT_CODE=0（handoff-final-source-check.log）；四保护/主动devgate/diffcheck各exit 0，见handoff-final-protected/dev-gate.log。branch仍claude/infallible-snyder-4dc50f，HEAD仍ecf65ed94633116e868aec93ee071933473acf39，17个dirty路径保留（含两个未跟踪源码）。
- 按用户要求本轮后交接，新会话应接续原uncertain crash/原生stop隔离/多主实例、已有桌面四失败与后端full闭环，最后唯一fresh whole-change review；父会话此后冻结代码与文档写入，仅核对真实新会话启动/接管结果。A1–C8/V0未验收；ecf65ed后修改未追加commit/push。

## 新会话执行合同（2026-12-08，用户明确要求本轮后开启并执行）

### Success Criteria / Validation Criteria

- 交接成功不是总任务验收：新会话准确接续现有代码、验证与失败，不从master/ecf65ed裸快照重做，不丢15个未提交代码/契约文件；本会话停止产品写入后才由新会话单独写入。通过分支/工作目录/HEAD、逐文件SHA、两个未跟踪源码存在、四保护和新会话首条实作回报验证。
- 这一轮先收菜单后full真实终态；不把在途当通过。交接后仍沿原批准顺序，不重新审计或规划，不要求用户再次“继续”。禁止未授权commit/push/发布/替换安装版/清理证据。

### 权威入口与状态层次

1. 本文件负责当前接续索引；详细Success/Validation、Ruling、逐次真实命令/输出/失败只有 `docs/02-架构/session-surfaces-20261206.md` 一处权威台账，不另造第二份标准。
2. 已批准计划 `C:/Users/C/.claude/plans/nifty-moseying-toast.md`；任务1启动→任务2身份/停止→任务3组织子会话→任务4持久旁聊→任务5双向显式投递→联合验证→唯一fresh whole-change review。只核对当前剩余项，不重跑冷启动审计。
3. 当前代码 `verified-current`：本地分支claude/infallible-snyder-4dc50f，HEAD ecf65ed；287文件单次提交授权已履行。ecf65ed之后composer/恢复/菜单/契约尚未提交。
4. 运行态 `verified-current` 仅限隔离原生：菜单真实UI/API、双向/忙FIFO/丢回执/真Sidecar重启的adapter-backed integration；real_model_e2e=false。安装版/远端/部署 `out-of-scope`，不宣称已上线。
5. 文档 `changed-and-verified` 到已收终态的证据；原总验收 `pending`。规则/长期记忆不改（`out-of-scope`）；所有tmp证据/数据库/快照均保留，不做清理。

### 15个未提交代码/契约文件（另外还有本文件与台账）

- 输入框：`apps/desktop/src/renderer/components/chat/message-input/TurnComposer.tsx` 及 `__tests__/TurnComposer.test.tsx`。
- 恢复：`apps/desktop/src/renderer/components/chat/ConversationSplitView.tsx`；未跟踪 `apps/desktop/src/renderer/components/chat/__tests__/useBesideHydrate.test.tsx`。
- 菜单：`apps/desktop/src/renderer/components/layout/SidePanel.tsx`、`__tests__/SidePanel.sideChats.test.tsx`；未跟踪 `apps/desktop/src/renderer/components/layout/SideChatTabMenu.tsx`。
- 缓存/接口：`apps/desktop/src/renderer/hooks/useConversations.ts`、`apps/desktop/src/renderer/services/conversations.ts`。
- 后端：`apps/server/agentcore/api/routes/conversations/crud.py`、`apps/server/agentcore/db/repositories/conversations.py`、`apps/server/tests/integration/test_conversation_relationships.py`。
- 生成契约：`apps/server/openapi.json`、`packages/contract-rest-types/src/api.generated.ts`、`packages/contract-rest-types/src/paths.generated.ts`。

### 尚未验收的执行队列（依次接续，不新开并行写入者）

1. 本轮菜单后full已收终态（3 suites/4 tests失败、exit 1，完整名字见上），新会话不必为了收终态重复跑full；必要时原时限窄复验并保留失败。不要改测试/时限去“变绿”，没有干净HEAD对照不能说均是历史问题。
2. 真实 uncertain crash→needs-confirmation、不盲重放；这部分本会话只开始读现有代码，没有新增场景/改生产代码/启动进程。可直接接续的真实文件：`apps/server/agentcore/db/repositories/conversation_deliveries.py`、`apps/server/agentcore/conversation/deliveries.py`、`apps/server/agentcore/api/routes/conversations/deliveries.py`、`apps/desktop/src/renderer/services/localDeliveryConsumer.ts`、`conversationDeliveries.ts`。reconcile检查Message/journal/lease/normal FIFO，stale cutoff原60s；不要为测试放宽/改时钟伪装真实崩溃。错猜的message_deliveries.py/services/messageDelivery.ts不存在，不重搜错误名。
3. 原生停止隔离、A1/A2委派详情与任务workspace/run身份、多主/多实例、owner迁移/删除覆盖；按SC表逐条补证，局部通过不批量改A1–C8为已验收。
4. 后端full仍无闭环：旧外围3600s超时，只有到8%的日志/无pytest终态；旧runner错误exit0已修成超时124，不改写旧证据。保留两个已知后端失败：test_cancel_worker_keeps_escalations_and_member_usage；test_resolve_delegate_target_desk_and_memory。
5. 必要联合回归与最后唯一fresh whole-change review尚未运行；不得重复逐任务review。修复继续RED→GREEN→隔离变异，生产接线import/call至少两处。主动dev_gate_selfcheck而非引用SessionStart结果。

- A1/A2 委派第一切片已完成两次真实原生运行，各7项PASS、`NATIVE_VALIDATION_EXIT_CODE=0`；覆盖真实UI/API/PG/Sidecar→loopback fixture、两worker role/task/content、初次与reload后的A→B→A图节点选择、持久message/execution/run/task/body身份。`real_model_e2e=false`，不覆盖Sidecar重启后的委派恢复、文件/diff/repo/目录或委派停止。最新截图有可见“操作失败，请重试”，所以`page_errors=[]`不作无告警证明；provider五请求均received/finished且同conversation/trace。
- 委派验证器随后只做tmp最小收口：detail核message/conversation、completion核agent/execution；runner catch复位`passed=false`，重启PASS改名为`native_delegate_owned_main_restart_only`，不再声称run/journal经进程重启恢复。`native-delegate-message.test.mjs` 4/4 exit0；正文断言mutation与runner复位mutation均baseline0/mutant1/restored0，live source unchanged；runner terminal回归1/1 exit0。fresh recipe `native-20261207T223209748211Z/recipe.json` build exit0/source_modified=false/private_dotenv_copied=false；fixture 6/6、四保护、syntax、devgate exit0；git diff --check仅有既有CRLF warning。无新增生产源码修改、无commit/push。

### 原生验证与复现入口

- 全部在 `tmp/session-surfaces-continuation-20261207/`；不能重跑capture.py。`prepare-native.py`复制当前源码但排除.git/node_modules/.venv/out/dist/tmp/.env*/privateprofile，junction仅复用现装依赖，构建desktop-local；新生产改动需新recipe，不能用旧bundle证明新代码。
- `verify-native-surfaces.mjs <recipe> --menu` 为本轮菜单；`--recovery` 为双向/正常本机FIFO/丢回执/实际Electron/API/PG/Sidecar重启。`native-delivery-scenario.mjs`、`native-test-provider.mjs`、`native-python-guard.py`、`native-owned-close.mjs` 是已有验证链，优先扩展，不另造模拟UI框架。固定loopback 18474/18475/18476，同一时刻只跑一套native；收到完成通知后才读产物。
- 菜单recipe= `native-20261207T165925391758Z/recipe.json`；已验证恢复recipe= `native-20261207T161408400276Z/recipe.json`。恢复14 checks，同request1 POST/7 GET，目标user/assistant各1条、provider消费1次；Sidecar59432→90744。菜单10 checks，无模型/Sidecar。两者范围不可混称。
- 桌面：`python -I tmp/session-surfaces-continuation-20261207/verify-side-menu.py regression` / `typecheck` / `biome` / `full`；底层maxWorkers=2、原限时、fresh HOME/env白名单、Corepack禁网。
- 后端：只复用 `C:/Users/C/AgentCore-markdown-mainline-20261205/source/apps/server/.venv/Scripts/python.exe`，以 `-I tmp/session-surfaces-continuation-20261207/verify-relationships-pg.py -- <真实测试路径>` 跑真实隔离PG。解释器可来自原source，源码/数据库/HOME/输出不能来自原source。
- 当前补充路径检查：`python -I apps/server/scripts/validate_rest_paths.py` →272 literals/206 unique templates match OpenAPI (275 routes)，exit 0（side-menu-rest-paths.log，Windows原编码保留）。

### 不可放宽的边界

- 当前唯一可写工作区 `C:/Users/C/AgentCore-markdown-mainline-20261205/source/.claude/worktrees/infallible-snyder-4dc50f`。若宿主给新会话新worktree，先进入这个**已注册的现有worktree**，不要从新目录重实现、切原分支、提交未授权代码或覆盖已有内容；本会话交接后不再并行写。
- 四个取消恢复文件保持capture SHA：apps/server/agentcore/runtime/runs/executor/{terminal,shared}.py；apps/server/tests/{test_run_salvage.py,runs_executor/test_shared.py}。`verify-protected.py`只读核验，失败立即报告。
- 不读真实密钥/profile、不联系真实/付费/未知成本provider、不改共享供应商；模型测试只允许确定性loopback fixture并标明adapter-backed integration，不能称真实模型E2E。Python/Chromium guard不是OS/native sandbox。外网拦截失败属于失败报告，不得绕过。
- 投递必须target正常send/FIFO，不是draft/toast；Local/Sidecar必须所属设备正常local dispatcher，不能借cloud FIFO。稳定request/user/assistant/trace与journal对账，uncertain→needs-confirmation，不承诺外部副作用exactly-once或自动回复接力。
- 不按进程名批量强杀；只停自有Electron/API/Sidecar/PG。保留所有失败日志、DB、snapshot；不清场、不reset/stash、不得自动commit/push。

## 历史检查点与接续顺序

1. 后端变异第一轮失败已读：`relationship-mutations-20261207T012447994600Z/summary.json`，8 项有效断言，fresh-lease 项为 initdb 超时，不是 kill；restored 600s 超时。后续须保持 90s initdb / 原单测限制，不把超时当 kill；保留旧快照及日志。
2. desktop 第三轮变异已读并记录；最终 fresh review 仍未运行。`prepare-final-review.py` 只产生 141 文件范围和 SHA，不是审查。
3. 桌面正式全量 bz6gzla8z 返回 exit 1：11 failed / 867 passed suites，16 failed / 6928 passed / 3 skipped tests，3639.95s（desktop-full-final.log；verify-full-20261207T013140153171Z/）。包括新增 MessageDelivery.wiring 的主→旁入口测试，当前正在核实真实失败原因；完整失败名保留输出，不与旧计数相加。另有五项 cleanup EBUSY 及一个 unhandled worker onTaskUpdate timeout。隔离 HOME、清除 inherited provider env、禁止 Corepack 下载；不是全量通过。11 个失败套件原时限窄复验 b8j6ufnhn 返回 5 failed / 6 passed suites、9 failed / 65 passed tests、107.99s、exit 1（desktop-failures-recheck.log）。MessageDelivery.wiring 两项原断言在 1878ms 内通过（主→旁 1515ms、旁→主 355ms），UsageSettings 20 项通过；仍失败：gitRepoStatus 三项（其中 no .git 项是此次新 timeout）、gitRunTreeKill 一项、local-runtime 三项、packaging-native-deps 一项、SubscriptionSettings 一项，另有两 cleanup EBUSY。不改写 full 失败，不据此归因环境。
4. 完整后端 b1g15d4mm 已失败：`verify-final-backend.py` → `backend-full-final.log`，外围 3600s TimeoutExpired、最终 exit 1。`pg-20261207T020138770230Z/pytest.log` 仅到 8%，可见 F 和 s，但无完整 summary/失败名，不能给出完整计数；没有 pytest-result.json。commands.json 只有 initdb/start/stop 各 exit 0。result.json 的 exit_code=0 与中途 VALIDATION_EXIT_CODE=0 是验证器异常路径遗留值，绝非 pytest 成功；须测试先行修正超时记录，不改写本轮证据或放宽单测/启动限时。PG 自有实例 stop 成功不等于所有潜在测试子进程已回收。
5. 原生安全入口只读报告已回；旧 `verify-local-electron.mjs` 含真实 Magpie 刷新，不直接执行。排除 dotenv 的新副本 desktop-local build exit 0（native-20261207T015358707605Z/recipe.json），bundle 未改。原生首轮 bitn6975e 已失败：native-surfaces-first.log 为 protectDirectory `spawnSync powershell.exe ETIMEDOUT`（原 15s）随后 launch 150s 超时；checks=[]，没有页面/截图，不能验收。最小 PowerShell 15s 探针 b32ak1z72 返回 POWERSHELL_STARTUP_PROBE、1.73s、exit 0；进一步 exact ACL 脚本+隔离 HOME 探针 bsxoxq7j9 返回 timeout=false、11.4s、exit 0（native-acl-probe.log；原 15s 不变）。这是独立探针，不是 Electron 启动通过。不据简单启动推断 ACL 已正常，不绕过 ACL、不放宽时限。verify-native-surfaces.mjs/native-python-guard.py 语法 exit 0，不代表实际 guard 已加载。第二轮 beyu5490l 返回 exit 1：真实 Python guard 自检、Electron/API/PG bootstrap 与本地登录通过（ACL 5.758s/8.894s、原 15s），随后验证脚本将分页 {data:[],total:0} 误当数组而断言失败，未做 child/sidechat。截图 native-start-1.png 已目视是正常空白会话界面；审计 API PID 23176、PG PID 4080 均 exit 0，bundle SHA 不变。只修验证器读 data/total，不改产品；第三轮 bghwynz57 后被 harness 标记 stopped、无完成记录（native-surfaces-third.log）；实际 firstWindow 150s 超时且清理卡住，只有 guard check，没有窗口/截图。核实 PID 链后 pg_ctl 停自有 tmp/r7592cf50 cluster exit 0，精确 node PID 17512 进程树清理 exit 0（native-third-owned-cleanup.log），未碰其它进程。验证器现补立即落盘异常和有界 owned close，原产品预算不变。缺双向投递、Sidecar、截图目视及真实拥有进程重启。
6. 前轮漏跑的 lease mutant 窄复验已返回：baseline exit 0；mutant exit 1、assertions=1、errors=0；restored exit 0，三轮 skips=[]，LIVE_SOURCE_UNCHANGED=True，总 exit 0（b10q1rtp8；delivery-lease-mutation-recheck.log；relationship-mutations-20261207T021128723484Z/summary.json）。原时限不变，不替代旧 9 项 batch 的恢复失败。
7. 超时记录验证器已按 RED→GREEN 最小修正：TimeoutExpired 记 command/result exit 124、原预算不变。内存变异恢复误报 0 被真实 AssertionError 捕获（exit 1），恢复 exit 0。真实 PG 分页/lease 两项 `2 passed in 16.45s`、0 skips、exit 0（pg-runner-after-timeout-fix.log）；不改写旧正式全量失败。
8. 已新增确定性 loopback provider（native-test-provider.mjs），node:test RED 三项断言失败、GREEN 3/3 exit 0。沿现装 Playwright/Node http，无出站 client/真实 key/新依赖。native-delivery-scenario.mjs 最新语法及 3 项 fixture（5000ms 测试时限）已复验 exit 0（native-provider-resume-validation.log）。第三轮残留已核实清理、端口空闲预检 exit 0 后，--deliveries 首轮 baj33n186 已后台启动（native-deliveries-first.log），尚无结果，不能称双向/忙 FIFO 已测；不读半成品、不重复启动。新 native-owned-close 的真实 Node 进程契约 RED 2 断言→GREEN 2/2，内存误报变异 exit 1/恢复 0；这是验证器测试，不是产品正常重启。baj33n186 随后失败：真实 bootstrap 后项目默认折叠，owner locator 30s timeout，无 Sidecar spawn（API/PG close code 0、graceful）。只修驱动正常展开。截图出现非 fixture 目录，真实自有端口测试确认旧 guard 漏拦 Windows Proactor 三路径（禁止服务收到 3 连接），此前“未接触真实网关”不得沿用。补验证器 async 拦截后第二轮 GREEN/变异/恢复为 0/1/0，禁止服务连接 0，许可 1（native-async-guard-*-second.log）；首轮异常链断言失败也保留。新原生运行必须用修正 guard。第二轮 bh6zu3kxp 已失败 exit 1（native-deliveries-second.log；attempt-2026-12-07T08-52-14-476Z-dc4dd960）：fixture-only 目录断言通过，正常 UI 已发送 seed，真实 Sidecar 启动，但本地 inference proxy 返回 424 MAGPIE_UNAVAILABLE，90s 内没有 fixture 回复，未发生任何投递。截图已目视；API/PG close 0，graceful=true/forced=false，bundle SHA 不变。新 guard 拒绝 18888/3425，fixture 未收到 completion；正在追查 bare model 与 BYOK 来源身份传递，不放通真实网关绕过。当前没有 native 后台任务。
9. Native 模型身份根因已沿 token.py→inferenceToken.ts→Sidecar→proxy.py 确认：mint 返回裸 upstream model，local parser 误把 mention 当显式 Magpie。新增实际 cfg 三元身份回归 RED 为 4 failed/5 passed/19 deselected、39.18s、exit 1（native-model-identity-red-output.log；pg-20261207T093936037125Z/pytest.log）；之后保留最小修复 local mention 返回 None，继续目标 main/worker，准确 @ref 路径不变。四文件扩大回归 b3up9qzzx 已返回 `125 passed, 1 warning in 28.30s; PYTEST_EXIT_CODE=0; SKIPS=0`（native-model-identity-green.log；pg-20261207T094814008014Z/），warning 是已有 anyio mark 未注册。隔离变异 baseline 28 passed/57.06s，坏分支 exit 1、4 assertion failures、0 errors/skip，restored 28 passed/15.49s，live SHA 不变，总 exit 0（relationship-mutations-20261207T094928676169Z/summary.json）。新 snapshot build b99n9kr1j exit 0，三段 33.53s/638ms/3m38s；recipe 为 native-20261207T094814001866Z/recipe.json，snapshot tmp/n094814，private_dotenv_copied=false。proxy SHA 与 live 相同（c5ed526428ef54ed7d0aeacfff766b90d31237a0f90f8387ad3cbc7504795c2b）。旧 recipe 不包含这项修复，不再用于验证它。18888 是代码中的 SearXNG 默认端口，启动 healthz 探针会触及；不读取真实配置、也不放行端口。
10. 完成影响构建、必要回归后执行一次最终 fresh review；记录每条发现/修复或未验证项。更新本文件和权威台账；`ecf65ed` 后的新增修改没有自动追加提交或推送授权。
11. Native 第三轮 b12wzw942 已失败 exit 1（native-deliveries-third.log；attempt-2026-12-07T10-47-45-075Z-1bcb736a）：bootstrap/fixture-only 目录通过，但 exact-name 项目 role button 30s timeout。截图项目文字可见；尚未 seed，无 Sidecar spawn、推理或投递，不能原生验证模型身份修复。shutdown graceful=true/forced=false、API/PG close 0、产品 bundle SHA 不变。第 8 条“正在追查/无后台任务”属于该历史检查点；后续以新检查点为准。

## 已知失败，必须继续公开

- `test_cancel_worker_keeps_escalations_and_member_usage`
- `test_resolve_delegate_target_desk_and_memory`

此前只恢复两个取消函数的对照不是完整干净 HEAD。旧桌面全量为 4 failed / 862 passed suites、7 failed / 6848 passed / 3 skipped tests、exit 1；其中 local-runtime/opGrep 定向设置现装 rg 后通过，但 packaging-native-deps、SubscriptionSettings 仍失败，无完整 clean HEAD 对照。不得称全仓通过。

所有完整命令、真实输出、exit code、失败和变异快照保留在 `tmp/session-surfaces-continuation-20261207/`；台账描述的各次范围互不叠加。

## 2026-12-17 活动面板精简请求暂停快照

- 用户根据截图提出活动面板信息过量、重复展示、空白区域过大，并指出旁聊入口可能多余；用户随后批准继续，但因尚未给出具体架构/效果预览，不构成实现授权。用户之后发出“停”，本任务暂停。
- 根目录仍是当前 worktree，HEAD `ecf65ed`。暂停前 `git status --short` 为 2255 条：2216 条删除、34 条修改、5 条未跟踪；这些都是进入任务前已存在的工作树状态，本任务未还原、覆盖或整理它们。
- 本次尝试读取 `apps/desktop/src/renderer/components/layout/SidePanel.tsx`、`pages/TurnDetailPage.tsx` 与 `stores/execution/statusLabels.ts` 时均返回路径不存在；`apps/desktop/src/renderer` 当前磁盘目录亦不存在。HEAD 的 Git tree 则含上述 UI 文件。不要从 HEAD 检出或恢复文件来绕过既有删除状态，也不要将提交版本当作当前工作树运行入口。
- 没有实施 UI、添加依赖、启动服务或运行测试；没有形成经过现状代码核对的设计预览。因此不能宣称方案完成或效果验证通过。
- 下一步只在用户明确开始新一轮后进行：先由用户澄清是否恢复/取得 UI 源文件到独立安全 worktree，严禁碰当前大量既有删改；然后核实现存入口、给三方案/效果预览与 Success/Validation Criteria，等待针对具体预览的 R2 批准，再实施并实际渲染验收。
