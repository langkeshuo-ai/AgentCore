# 启动超时与三类会话：实施和验证记录

日期：2026-12-06。仓库：当前 AgentCore；分支 dev/personal。状态：调查中，尚未通过验收。本记录不是完成声明。

## 目标与边界

目标：先根治启动日志回归中的后端超时，再沿既有生产架构打通子代理、独立子会话与旁聊。

非目标：不套用 Proma 的 Bun/Jotai/Pi-only 结构，不引入第二套会话运行时或新数据库；不把执行委派批量改成组织子会话；不复制完整聊天历史伪造身份连续；不自动广播/接力；不提交、推送、发布或替换安装版；不读取真实 Key，不作付费或费用未知的模型调用。

保护：保留已有供应商、本地运行时和 UI 未提交改动；不 reset/stash/切分支/清理；只用隔离资料验证。旧数据归属无法确认时保留并标明，不猜测最后活动父级。删除、级联和外部状态动作遵守现有审批。

## Success Criteria ↔ Validation Criteria

| 编号 | Success Criteria | Validation Criteria | 当前状态 |
|---|---|---|---|
| T0 | 启动安全检查不再因无关导入超时；安全语义不变 | 保留原 test_local_startup_logging.py 的 45 秒限时与真实 logger 断言；先测现状、单变量探针、针对性回归、隔离变异和恢复；最后重跑原组合命令 | 未验证；原组合基线 478 passed / 1 timeout，exit 1 |
| A1 | 真实委派在活动面板显示轨迹，能进入对应任务 | 从生产委派入口到活动、详情、消息、工具与结果；UI/状态/后台测试及隔离原生交互 | 未验证 |
| A2 | 子任务消息、文件、diff、仓库、目录与停止目标一致 | 两任务快速切换、返回、旧异步响应、失败与停止隔离；确认工作台和执行调用目标 | 未验证 |
| B1 | 左侧标题菜单/右键创建独立子会话，不自动派任务 | 创建与命名后消息/队列/runner 无新执行；独立身份正确嵌套 | 未验证 |
| B2 | 子会话独立输入、重开，父停止不误停 | 覆盖实际支持的父类型与聊天能力；按对象停止的 UI 和后端验证 | 未验证 |
| B3 | 组织树持久，迁移/归档/删除不丢历史且无环 | 非法父引用、循环、旧数据及旧委派兼容；真正进程重启后的树归属；删除有明确含义及确认 | 未验证 |
| C1 | 空白多开旁聊，重开复用身份，不串主会话 | 两个主会话、多旁聊、新建另一个/重开已有；不自动发开场白或复制历史 | 未验证 |
| C2 | 旁聊切模式独立于主会话，消息和在途请求不丢 | 实际支持的模式切换、未完成提交和快速切换；身份连续，不重放 | 未验证 |
| C3 | 主→旁、旁→主均有生产入口并真实消费 | 选择消息/确认摘要并显示目标；空闲/忙时排队/失败重试；进入既有正常执行链，不能只填 draft 或 toast | 未验证 |
| C4 | 同一请求不重复消费、不形成转发循环 | 连点、事件重放、丢/重复回执、重挂载；重试先查询原 ID；不确定执行标待确认，不盲投 | 未验证 |
| C5 | 所有权与权限不扩大，停止指定对象 | 不存在、跨 owner、归属不符目标拒绝；保留审批和代理/聊天执行准入；停止隔离 | 未验证 |
| C6 | 保存到左侧保持逻辑身份，幂等且无双执行 | 两入口继续读写同一聊天/可靠映射；重复保存不克隆，不复制历史 | 未验证 |
| C7 | 关闭只关视图，重开与真正重启恢复 | 重启 renderer、Electron、API/Sidecar 后恢复归属、标签、模式、映射和已发送消息；仅刷新不计进程恢复 | 未验证 |
| C8 | 多主、多实例、owner迁移/删除边界不串台 | 隔离实例与测试身份，验证切换竞态、归属失效、停止与迁移保留策略 | 未验证 |
| V0 | 静态、构建、接线与回归证据完整 | 受影响测试、tsc/Ruff、构建、生产调用双方、变异→红→恢复绿、原生截图目视、diff check、DEV_GATE_SELFCHECK_PASS | 未验证 |

## 最小架构与结果预览（预期，非实测）

```text
[用户入口]
 左侧标题创建 → 独立 conversation + 组织父关系 → 既有消息和执行链
 右侧活动查看 → delegation/run 标识 → 子任务专属消息/工作台/停止
 右侧旁聊创建 → 独立 conversation + 主会话/项目归属 + 视图元数据
                         ↓ 显式选择目标与内容
                 [既有认证/所有权/执行准入]
                         ↓ 请求身份与来源，按目标防重
                 [目标既有正常输入/执行队列]
                         ↓ 接收/排队/处理/完成/失败
                 [既有持久化 + 重启恢复]
                         ↓
                 A1–C8 的隔离测试和真实客户端验证
```

预期界面：左侧「主会话 ▸ 自命名子会话」不混入委派；右侧「活动」进入执行任务详情；右侧「旁聊」提供空白新建、重开、发送到主会话和保存到左侧；主会话有明确发送到指定旁聊的入口。聊天、执行任务和视图身份分开，保存/关闭视图不克隆或终止聊天。

该图仅表达产品语义。具体字段/接口/队列/存储沿真实源码复用；调查后补充生产入口与 file:line，不预先把物理主键或数据库实现当作用户需求。

## 调查基线与假设

- 工作树仍为 dev/personal，已有大量供应商、本地运行时、契约与测试修改，全部保留。
- 后端 Python/FastAPI/SQLAlchemy/PostgreSQL；桌面 Electron/React/Zustand/React Query，pnpm 10.28.1。不是 Proma。
- 启动日志测试 subprocess.run(timeout=45)；此前组合三次有 1 个超时，单文件曾通过。独立 main import 42.156 秒，1882 模块；不能断言为磁盘、杀毒或并行争用。
- main.py 在安全检查可调用前，顶层导入所有路由、retention 和工作区/执行链。后续用有界探针区分导入闭包、CPU/文件读取以及真正的阻塞；未确认前不作修复。

## 开源检索与复用

2026-12-06，查询仅含公开技术名：

- GitHub：`python importtime fastapi lazy import module __getattr__ site:github.com/python/cpython`。命中 CPython Doc/using/cmdline.rst 与 Lib/importlib/util.py，使用当前 Python 已支持的 importtime 和项目既有延迟导入模式；不使用 Python 3.15 新语法，也不加启动优化 SDK。
- PyPI：`structlog fastapi pypi license structured logging`。命中 https://pypi.org/project/structlog/ 与 https://github.com/hynek/structlog/blob/main/pyproject.toml；继续复用已安装 structlog，不增加 wrapper，不替换真实日志。
- npm：`@tanstack/react-query zustand npm repository license`。命中 https://www.npmjs.com/package/%40tanstack/react-query 与 https://github.com/tanstack/query/；复用现有前端状态和服务层，不新增状态库。本次查询未核实 Zustand 元数据，不作新的许可或版本结论。

来源用于实现机制选择，不把开源项目存在当成本项目已接线。许可证和版权保持原样，具体新依赖默认为零。

## 验证方式与回退

- 后端先按原组合命令作对照，不调整 45 秒/60 秒限制，不删断言。诊断预算：每个探针不超过 120 秒、单变量对照，结果无区分力就停止并记录，不重复盲跑。
- 缺陷修复先建立抓原症状的回归，再作限定可恢复变异；所有变异在快照中进行，保留 live tree SHA。
- 测试替身仅证明契约；付费模型不运行，不能宣称真实模型 E2E。
- 后续每次验证追加真实命令、输出摘要、exit code、截图路径和未测范围。任何失败保持失败，不能与前轮结果加总。
- 回退只定位本次自己编辑的准确片段。先核对差异及后续写入，不自动覆盖文件，不对已有脏树作整体还原；涉及数据/删除先取得明确授权。

## 实施台账（2026-12-07）

- 宿主 ExitPlanMode 已明确返回 User has approved your plan，允许按 nifty-moseying-toast.md 在当前工作区内实施。A1–C8/T0 尚未验收，不把批准当通过。
- Task 1: in progress — 冷进程回归在原 main.py:9 误载 FastAPI 处 RED：1 failed in 8.86s，exit 1。main.py 已延迟应用装配，原日志测试和新边界通过；首轮定向组合 74 passed / 1 failed in 15.10s，exit 1。唯一失败是新增测试错误地要求 lifespan 对象身份不变；定向 Ruff exit 0。
- Ruling: 将新增 lifespan 身份断言改成真实启动拒绝不安全 JWT 的行为测试 — 实测未改动的 FastAPI 在 include_router 前身份 True、后 False，说明框架会合并包装而非产品接线丢失 — 代价是须额外运行真实启动安全失败路径与原生验证，不能用仅存在/callable 断言替代。原有任何安全/限时断言不变。
- Ruling: 沿当前 dev/personal 工作区和本文件记录进度，不另建 worktree/提交式台账 — 用户明确要求当前分支、保护 dirty 且禁止 commit — 代价是审查必须用精确文件差异而非新提交范围，隔离变异另用快照。
- Pre-flight: A/B/C 共用 Conversation 身份、契约和正常发送链；组织关系必须先于侧栏和旁聊投递，投递不能把本地引擎偷偷换成 cloud；按依赖顺序在本会话实施，不派独立写入会话。
- 诊断：同安全函数内存对照 wall=7.722s、cpu=1.031s、386 modules，真实两条 warning；无采样原路径 timeout=45，父进程回收总耗时50.196s，exit 1。带采样原路径 exit=3221225477，不算超时复现。证据 startup-investigation/，保留失败。
- 审查代理两次 API 失败，未产生有效设计审查，不计审查通过；主线程完成具体调用边界核对。

## 当前结果

T0 定向验证通过：main.py 按需组装，原安全函数与 45 秒限时保留。组合后端 544 passed in 85.30s，exit 0；定向 Ruff All checks passed，exit 0。隔离主模块覆盖层执行原测试，baseline 三项 exit 0、提前 FastAPI 导入与漏报警告两项变异 exit 1、restored 三项 exit 0；STARTUP_MUTATIONS_KILLED=2/2 LIVE_TREE_UNCHANGED=true，exit 0。三个文件前后 SHA 一致。证据 startup-investigation/combined-after-fix.log、scoped-ruff3.log、mutations-run2.log 与 mutations-20261206T180628860678Z/results.json。旧失败保留：focused-green 74/1、focused-green2 测试76通过但Ruff SIM117、变异首轮被 E501 阻止实际未运行。此结论不证明完整 API 冷启动提速或客户端验收。

Task 1: complete（上述定向范围，无 commit）。Task 2: in progress — 显式任务/会话作用域与停止隔离，测试先行。A1–C8 仍未通过验收。上一轮本地供应商结果不充作本轮会话功能证据。
