# 会话表面开发交接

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
