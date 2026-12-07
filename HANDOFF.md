# 会话表面开发交接

日期：2026-12-07。**进行中，不是完成或验收声明。**

## 工作位置与保护

- 仅在当前 worktree `.claude/worktrees/infallible-snyder-4dc50f`、分支 `claude/infallible-snyder-4dc50f` 继续；不得回写原 `source` / `dev/personal`。
- 批准方案：`C:/Users/C/.claude/plans/nifty-moseying-toast.md`。权威进度与失败记录：[session-surfaces-20261206.md](docs/02-架构/session-surfaces-20261206.md)。不重新审计/规划，不拆独立写入会话；最后只作一次 fresh whole-change review。
- 保留全部已有未提交改动；不 reset、stash、切分支、commit/push、发布、替换安装版或清理证据。**不可重跑 capture.py**。
- 另一个 fork 的取消恢复补丁必须逐字保留：`runtime/runs/executor/{terminal,shared}.py`、`tests/test_run_salvage.py`、`tests/runs_executor/test_shared.py`（均在 apps/server 下）。`verify-protected.py` 比对 capture-manifest；最近 `cancel-protected-task5.log` 为 preserved=true ×4、exit 0。
- 不读真实 key/profile、不调用付费或费用未知模型、不改共享供应商。仅用隔离 HOME/数据库/工作区；正常解释器可复用原 source 已安装 venv，但源码和输出必须在本 worktree。

## 当前阶段

- Task 1–4 已有定向实施、回归、静态和隔离变异证据；**A1–C8/V0 仍未验收**。
- Task 5 的正常 cloud FIFO 与 Local/Sidecar dispatcher、稳定 request/user/assistant/trace、持久 owner、提交后设备唤醒、预览/确认 UI 已接入，仍在收口验证。
- 分页原失败：真实 PG 联合 `1 failed, 105 passed in 133.81s`、exit 1，tuple 游标 `uuid > character varying`。右侧显式转 UUID 后，定向真实 PG `1 passed in 11.62s`、exit 0；后端变异 baseline `52 passed in 261.01s`，但 8/9 项有效断言、1 项 initdb 90s 超时，restored 外围 600s 超时，总 exit 1，不能计通过。
- 最新扩大桌面回归（类型/格式后续调整之前）：30 suites、261 tests、65.16s、exit 0；仅自动测试，不是原生/真实模型 E2E。
- tsc 第四轮无诊断、exit 0；17 桌面文件只读 Biome 为 `Checked 17 files in 137ms. No fixes applied.`、exit 0；生成契约为 274 routes，REST 路径检查 exit 0。
- desktop 变异前两轮失败保留；第三轮 `delivery-desktop-mutations-third.log` 为 10/10 真实断言 kill、baseline/restored 各 31 tests 通过、live SHA 不变、总 exit 0。未放宽 5 秒时限。
- 普通生产 build：`desktop-build-final.log` 为三段 built in 1m 3s / 821ms / 4m 20s、exit 0；不是 desktop-local，不作为本地 API/PG 验证。配置仍会 loadEnv，隔离 HOME 不等于禁读包根 dotenv；后续原生构建只在排除 dotenv 的源副本中进行。
- 主动 dev gate：`dev-gate-selfcheck-task5.log` 有 `DEV_GATE_SELFCHECK_PASS`、exit 0。

## 在途与接续顺序

1. 后端变异第一轮失败已读：`relationship-mutations-20261207T012447994600Z/summary.json`，8 项有效断言，fresh-lease 项为 initdb 超时，不是 kill；restored 600s 超时。后续须保持 90s initdb / 原单测限制，不把超时当 kill；保留旧快照及日志。
2. desktop 第三轮变异已读并记录；最终 fresh review 仍未运行。`prepare-final-review.py` 只产生 141 文件范围和 SHA，不是审查。
3. 桌面正式全量 bz6gzla8z 返回 exit 1：11 failed / 867 passed suites，16 failed / 6928 passed / 3 skipped tests，3639.95s（desktop-full-final.log；verify-full-20261207T013140153171Z/）。包括新增 MessageDelivery.wiring 的主→旁入口测试，当前正在核实真实失败原因；完整失败名保留输出，不与旧计数相加。另有五项 cleanup EBUSY 及一个 unhandled worker onTaskUpdate timeout。隔离 HOME、清除 inherited provider env、禁止 Corepack 下载；不是全量通过。11 个失败套件原时限窄复验 b8j6ufnhn 返回 5 failed / 6 passed suites、9 failed / 65 passed tests、107.99s、exit 1（desktop-failures-recheck.log）。MessageDelivery.wiring 两项原断言在 1878ms 内通过（主→旁 1515ms、旁→主 355ms），UsageSettings 20 项通过；仍失败：gitRepoStatus 三项（其中 no .git 项是此次新 timeout）、gitRunTreeKill 一项、local-runtime 三项、packaging-native-deps 一项、SubscriptionSettings 一项，另有两 cleanup EBUSY。不改写 full 失败，不据此归因环境。
4. 完整后端 b1g15d4mm 已失败：`verify-final-backend.py` → `backend-full-final.log`，外围 3600s TimeoutExpired、最终 exit 1。`pg-20261207T020138770230Z/pytest.log` 仅到 8%，可见 F 和 s，但无完整 summary/失败名，不能给出完整计数；没有 pytest-result.json。commands.json 只有 initdb/start/stop 各 exit 0。result.json 的 exit_code=0 与中途 VALIDATION_EXIT_CODE=0 是验证器异常路径遗留值，绝非 pytest 成功；须测试先行修正超时记录，不改写本轮证据或放宽单测/启动限时。PG 自有实例 stop 成功不等于所有潜在测试子进程已回收。
5. 原生安全入口只读报告已回；旧 `verify-local-electron.mjs` 含真实 Magpie 刷新，不直接执行。排除 dotenv 的新副本 desktop-local build exit 0（native-20261207T015358707605Z/recipe.json），bundle 未改。原生首轮 bitn6975e 已失败：native-surfaces-first.log 为 protectDirectory `spawnSync powershell.exe ETIMEDOUT`（原 15s）随后 launch 150s 超时；checks=[]，没有页面/截图，不能验收。最小 PowerShell 15s 探针 b32ak1z72 返回 POWERSHELL_STARTUP_PROBE、1.73s、exit 0；进一步 exact ACL 脚本+隔离 HOME 探针 bsxoxq7j9 返回 timeout=false、11.4s、exit 0（native-acl-probe.log；原 15s 不变）。这是独立探针，不是 Electron 启动通过。不据简单启动推断 ACL 已正常，不绕过 ACL、不放宽时限。verify-native-surfaces.mjs/native-python-guard.py 语法 exit 0，不代表实际 guard 已加载。第二轮 beyu5490l 返回 exit 1：真实 Python guard 自检、Electron/API/PG bootstrap 与本地登录通过（ACL 5.758s/8.894s、原 15s），随后验证脚本将分页 {data:[],total:0} 误当数组而断言失败，未做 child/sidechat。截图 native-start-1.png 已目视是正常空白会话界面；审计 API PID 23176、PG PID 4080 均 exit 0，bundle SHA 不变。只修验证器读 data/total，不改产品；第三轮 bghwynz57 后被 harness 标记 stopped、无完成记录（native-surfaces-third.log）；实际 firstWindow 150s 超时且清理卡住，只有 guard check，没有窗口/截图。核实 PID 链后 pg_ctl 停自有 tmp/r7592cf50 cluster exit 0，精确 node PID 17512 进程树清理 exit 0（native-third-owned-cleanup.log），未碰其它进程。验证器现补立即落盘异常和有界 owned close，原产品预算不变。缺双向投递、Sidecar、截图目视及真实拥有进程重启。
6. 前轮漏跑的 lease mutant 窄复验已返回：baseline exit 0；mutant exit 1、assertions=1、errors=0；restored exit 0，三轮 skips=[]，LIVE_SOURCE_UNCHANGED=True，总 exit 0（b10q1rtp8；delivery-lease-mutation-recheck.log；relationship-mutations-20261207T021128723484Z/summary.json）。原时限不变，不替代旧 9 项 batch 的恢复失败。
7. 超时记录验证器已按 RED→GREEN 最小修正：TimeoutExpired 记 command/result exit 124、原预算不变。内存变异恢复误报 0 被真实 AssertionError 捕获（exit 1），恢复 exit 0。真实 PG 分页/lease 两项 `2 passed in 16.45s`、0 skips、exit 0（pg-runner-after-timeout-fix.log）；不改写旧正式全量失败。
8. 已新增确定性 loopback provider（native-test-provider.mjs），node:test RED 三项断言失败、GREEN 3/3 exit 0。沿现装 Playwright/Node http，无出站 client/真实 key/新依赖。native-delivery-scenario.mjs 最新语法及 3 项 fixture（5000ms 测试时限）已复验 exit 0（native-provider-resume-validation.log）。第三轮残留已核实清理、端口空闲预检 exit 0 后，--deliveries 首轮 baj33n186 已后台启动（native-deliveries-first.log），尚无结果，不能称双向/忙 FIFO 已测；不读半成品、不重复启动。新 native-owned-close 的真实 Node 进程契约 RED 2 断言→GREEN 2/2，内存误报变异 exit 1/恢复 0；这是验证器测试，不是产品正常重启。baj33n186 随后失败：真实 bootstrap 后项目默认折叠，owner locator 30s timeout，无 Sidecar spawn（API/PG close code 0、graceful）。只修驱动正常展开。截图出现非 fixture 目录，真实自有端口测试确认旧 guard 漏拦 Windows Proactor 三路径（禁止服务收到 3 连接），此前“未接触真实网关”不得沿用。补验证器 async 拦截后第二轮 GREEN/变异/恢复为 0/1/0，禁止服务连接 0，许可 1（native-async-guard-*-second.log）；首轮异常链断言失败也保留。新原生运行必须用修正 guard。第二轮 bh6zu3kxp 已失败 exit 1（native-deliveries-second.log；attempt-2026-12-07T08-52-14-476Z-dc4dd960）：fixture-only 目录断言通过，正常 UI 已发送 seed，真实 Sidecar 启动，但本地 inference proxy 返回 424 MAGPIE_UNAVAILABLE，90s 内没有 fixture 回复，未发生任何投递。截图已目视；API/PG close 0，graceful=true/forced=false，bundle SHA 不变。新 guard 拒绝 18888/3425，fixture 未收到 completion；正在追查 bare model 与 BYOK 来源身份传递，不放通真实网关绕过。当前没有 native 后台任务。
9. Native 模型身份根因已沿 token.py→inferenceToken.ts→Sidecar→proxy.py 确认：mint 返回裸 upstream model，local parser 误把 mention 当显式 Magpie。新增实际 cfg 三元身份回归 RED 为 4 failed/5 passed/19 deselected、39.18s、exit 1（native-model-identity-red-output.log；pg-20261207T093936037125Z/pytest.log）；之后保留最小修复 local mention 返回 None，继续目标 main/worker，准确 @ref 路径不变。四文件扩大回归及隔离快照变异 b3up9qzzx（native-model-identity-green.log、native-model-identity-mutation.log）在途，新 snapshot build b99n9kr1j（native-identity-build.log）在途；不读半成品、不预测结果。必须用新 recipe 做 native，旧 recipe 不包含这项修复。18888 是代码中的 SearXNG 默认端口，启动 healthz 探针会触及；不读取真实配置、也不放行端口。
10. 完成影响构建、必要回归后执行一次最终 fresh review；记录每条发现/修复或未验证项。最后更新本文件和权威台账，不提交。

## 已知失败，必须继续公开

- `test_cancel_worker_keeps_escalations_and_member_usage`
- `test_resolve_delegate_target_desk_and_memory`

此前只恢复两个取消函数的对照不是完整干净 HEAD。旧桌面全量为 4 failed / 862 passed suites、7 failed / 6848 passed / 3 skipped tests、exit 1；其中 local-runtime/opGrep 定向设置现装 rg 后通过，但 packaging-native-deps、SubscriptionSettings 仍失败，无完整 clean HEAD 对照。不得称全仓通过。

所有完整命令、真实输出、exit code、失败和变异快照保留在 `tmp/session-surfaces-continuation-20261207/`；台账描述的各次范围互不叠加。
