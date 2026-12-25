# Conversation 自动传递切面

## 入口与数据流

- `midflight_persist.py` 持久化用户输入，并触发资料事件。
- `store/cloud.py` 在正常云端、本机终态写回后触发结论事件。
- `store/cloud.py::append_journal` 从已落库聚合进度触发里程碑。
- `local_turn.py::begin_local_turn` 在本机回合登记时触发输入事件。
- 本机 journal 上传复用同一 `CloudStore.append_journal`。
- `auto_delivery.py` 解析唯一直接主旁关系、方向、时间边界和来源身份。
- `deliveries.py` 共用持久回执与 FIFO 写入；手动受理保留显式确认。
- 自动 FIFO 的领取写入目标用户资料消息，返回“不启动回合”。
- 资料消息的 `usage.side_chat_delivery` 保存回执及来源消息身份。
- 既有投递生成的输入与回复由持久消息身份识别，不依赖引用文案。

## 资料范围

`task` 对应新持久用户输入，不是模型推断的任务分类。
`progress` 对应同一 host 的 `run_progress(completed,total)`。
每个 host 最多持久投递四个进度分位。
`conclusion` 对应正常 `end_turn` 的 assistant 正文。
正文、资料事件与工具 journal、思考内容分离。

自动资料不会启动模型或工具。
主聊存在多个直接旁聊时，缺少结构化目标的内容留在主聊。
旁聊到主聊的资料仍带独立来源身份。

## 持久状态与界面

- Conversation 保存开关、方向、启用时间边界与失败提示。
- ConversationDelivery 保存 `automatic_event`，沿用原回执主键去重。
- 迁移 `a8d6c4e2f0b9` 将现有会话时间边界设为迁移时刻。
- 暂停或改变方向会推进时间边界；队列领取重查状态和权限。
- 已入 FIFO 的资料沿用已有队列恢复；原事件重试沿用同一回执。
- 生产者持久化与资料受理之间有失败窗口；原输入/终态重试可恢复受理。
- 进度生产者在 journal 写入后受理；原上传重试使用同一事件身份。
- 启用时间之前创建的输入或回合不参与自动资料传递。
- 接受资料后沿用目标空闲 FIFO，不自动插话。
- 桌面开关位于旁聊菜单。
- 桌面每五秒读取至多两个可见目标的资料版本。
- 版本变化复用 `loadLatestWindow(softRefresh=true)`。
- 正在生成、非驻留或翻页保护状态由现有读取边界判定。

## 验证入口

在 `apps/server`：

```text
uv run pytest tests/test_side_chat_auto_delivery_unit.py tests/test_side_chat_auto_delivery_migration.py tests/test_local_turn.py -q
uv run pytest tests/integration/test_side_chat_auto_delivery.py tests/integration/test_conversation_deliveries.py -q
```

单测以伪存储执行真实生产输入、EventSink、settle、投递受理与队列领取。
PG 测试覆盖真实事务；缺少 PG 时的 skipped 不代表通过。
单测不能证明 PostgreSQL 锁、多进程竞争或迁移可执行性。
SQL DELETE 的伪存储同步移除队列，并返回实际命中行数。
真实取消路径继续使用 `TurnQueueRepository.delete`。
迁移降级先查询自动资料回执；存在回执时拒绝删除来源标记。
降级测试使用假连接执行真实迁移函数，不修改数据库。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
