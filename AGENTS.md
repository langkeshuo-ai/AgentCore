# Project Rules

- fresh local profile 的 Magpie catalog 与当前 default assembly 是两个独立状态：当 catalog 有至少一个 available chat model 且默认 assembly 没有 main 时，服务端派生解析（不写数据库、不覆盖用户已有选择、有效 BYOK 默认优先）必须给出稳定可重复的第一项 available Magpie chat 模型作为默认 main；没有可推导模型的自定义 BYOK provider 不得阻断该 Magpie 派生默认，显式 BYOK slot 仍须明确模型；Magpie unavailable / empty / require_model 失败时保持空状态并返回现有引导；严禁伪造模型 id、绑定 disabled 模型或复制 Magpie 密钥。
- BYOK provider 的 `vendor_id` 不是 endpoint 身份：官方 DeepSeek preset（`deepseek-flash`）只适用于官方 `api.deepseek.com` 地址；同一 vendor 指向 tokenrouter/其他 relay 时必须以该 endpoint 的 `GET /models` 为准，不能把官方 seed 混入目录或发送。旧的官方 seed 槽位遇到 relay 时，发送前可临时采用真实目录首项，但不得改写用户数据库或伪造模型 ID。
- `POST /v1/account/conversations/chat-context` 是历史读取，`assemble_owned_chat_context` 不得等待 LLM 摘要/压缩；可选压缩只属于回合执行（云发送的 `compact_before_turn` 与回合后后台调度），摘要超时不能阻断已有历史或触发前端二次拉取。桌面 `streamConversationViaSidecar` 必须原样显示明确的 `ApiError.serverMessage`，模型窗口类 413 立即失败，不再由 sidecar 重复等待同一不可重试错误。
- 旁聊通知（OS 通知与 toast 的「查看/去处理」）点击必须回到其主对话并打开右坞旁聊页签，保持「主对话 + 旁聊」视图；仅当旁聊已脱离（`sideChatOwnerId` 为空）或主对话不在会话列表时才按普通对话直达。右坞开着且激活页签就是该旁聊（挂在当前路由主对话上）时视为在场，不再弹完成提示。回归：`apps/desktop/src/renderer/services/__tests__/nativeNotificationRouting.sideChat.test.ts`、`teamActivityNotifications.test.ts`。
- 旁聊通讯默认走后台（参考 Claude Code side chat）：`load_chat_context` 为旁聊拼装「主对话只读窗口 + 旁聊自身窗口」，旁聊回答不自动写回主对话；`usage.side_chat_delivery` 自动同步资料行不进聊天窗口（`_fold_history_messages` 跳过），桌面聊天流按 `origin=side_chat_delivery` 隐藏；自动同步默认关闭（`auto_delivery.DEFAULT_POLICY` 是唯一默认值，`_policy` 与 API 状态共用，缺省 `enabled=False`、`direction=side-to-main`），只有用户在旁聊菜单显式开启才投递；用户自己在旁聊里发的任务消息仍是可见真实回合。回归：`apps/server/tests/test_side_chat_context.py`、`test_side_chat_auto_delivery_unit.py`、`apps/desktop/src/renderer/lib/__tests__/sideChatMaterial.test.ts`。
- 桌面活动统计视图（`apps/desktop/src/renderer/components/activity/ActivityPanel.tsx`、`ActivityStatsView.tsx`）：Run 状态图只按已投影 Run 计数并同时显示文字计数；统计图只在输入 token 为正且 `cache_hit + cache_miss === input` 时显示比例，缺少或不匹配的遥测不推算。

## 工程原则（长期规则）

- 编写代码前，先分析业务约束、输入契约和边界条件；说明每项防御性逻辑的必要性，不要自行扩大需求范围。
- 遵循 KISS 和 YAGNI：采用满足当前需求的最简实现；禁止不必要的抽象、封装、重复校验和冗余兜底，保留必要的安全检查与异常处理。
- 审查当前代码时，删除能够确认是冗余的判断、重复校验和不必要的异常处理；不要吞掉异常，不要用默认值掩盖错误，确保精简前后行为一致，并通过测试验证。
- 记住：消除的是过度防御，而不是必要防御；用合理的复杂度解决实际问题。
- 流程顺序：先分析 → 再写最简版 → 最后审查精简。
