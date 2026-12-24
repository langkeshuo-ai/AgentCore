# LLM 入口与 Magpie 边界

父级地图：`../../../../AGENTS.md`。

## 调用方向

- `model_selection.py`：场景选模策略入口，连接 profile 展开与凭据解析。
- `model_profiles.py`：组合展开；本地空系统主模型可从 Magpie 聊天目录推导默认项。
- `resolve.py`：按选定来源解析凭据；本地 Magpie 分支进入 `magpie_connection.credentials()`。
- `catalog.py`：模型目录投影；Magpie 故障时目录保持可读。
- `magpie.py`：本机端口发现、身份检查、目录缓存、聊天模型准入与依赖状态。
- `factory.py`：根据凭据来源构造 provider；Magpie 使用 `MagpieProtocolDispatchProvider`。
- `provider/magpie_dispatch.py`：按 Magpie 目录声明的 `native_endpoints` 分流 `/v1/responses` 与 `/v1/chat/completions`。
- `../api/routes/magpie.py`：已认证账户的 Magpie 状态入口。

## Magpie 当前行为

- 配置发现读取 `$XDG_CONFIG_HOME/magpie/settings.json`；未设置时读取 `~/.config/magpie/settings.json`。
- 发现端口与默认端口 3425 去重；每个候选先校验 `/api/hello`，再读 `/v1/models`。
- 成功目录缓存 60 秒；失败缓存 3 秒；锁合并同一连接对象的并发刷新。
- `models()` 返回深拷贝；`require_model()` 校验显式选择，不替换已失效选择。
- `default_chat_model()` 按目录顺序选择首个聊天模型，仅服务允许推导的默认路径。
- HTTP 408、429、5xx 与连接故障映射 `unavailable`；401/403 映射 `auth_required` 并终止端口回退。
- 目录行 `native_endpoints` 仅接受字符串列表，只保留 `/v1/chat/completions`、`/v1/responses`、`/v1/messages`；缺失或畸形返回 `()`。
- `MagpieConnection.cached_native_endpoints()` 只读 `_rows` 缓存，不发起 I/O；未命中返回 `()`。
- 推理按 `request.model` 的缓存端点分流：仅声明 `/v1/responses` 的模型走 `/v1/responses`；其余（含 chat-only、两者皆有、缺失）走 `/v1/chat/completions`。
- 推理 401/403 映射 `auth_required`，408/429/5xx 映射 `unavailable`，其余 3xx/4xx 映射 `incompatible`；`MagpieError.details["upstream_status"]` 记录上游状态码。Magpie 状态错误与传输错误均不自动重试。
- Responses 叶对 Magpie 传输错误（超时/连接失败）映射 `MagpieError("unavailable")`，gateway-owned 请求只发送一次。
- Magpie 的 Responses payload 使用 `WireDialect()` 干净形态，不按 opaque 模型 ID 推断方言（保留 temperature、不注入 reasoning）。
- 状态查询和凭据解析共用缓存；发现链只发 GET，不发送推理请求。

## 隔离验证

从 `apps/server` 执行：

```sh
uv run pytest tests/test_magpie_protocol_dispatch.py -q
uv run pytest tests/test_magpie_availability.py tests/test_magpie_connection.py tests/test_magpie_egress.py tests/test_local_magpie_fresh_default.py tests/test_magpie_selection.py -q
```

`test_magpie_protocol_dispatch.py` 使用 MockTransport 覆盖 `native_endpoints` 解析、factory 协议分流、推理状态映射、传输错误不重试、probe/stream 路由、close 两叶与本地 Responses 构造守卫。
`test_magpie_availability.py` 使用 MockTransport、独立时钟和临时配置目录。
覆盖目录变化、负缓存恢复、并发刷新、取消、端口回退和凭据准入。
`test_local_magpie_fresh_default.py` 通过 ASGI 路由验证空默认组合与目录降级，持久化操作使用 mock。
