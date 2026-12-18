# Project Rules

- fresh local profile 的 Magpie catalog 与当前 default assembly 是两个独立状态：当 catalog 有至少一个 available chat model 且默认 assembly 没有 main 时，服务端派生解析（不写数据库、不覆盖用户已有选择、有效 BYOK 默认优先）必须给出稳定可重复的第一项 available Magpie chat 模型作为默认 main；没有可推导模型的自定义 BYOK provider 不得阻断该 Magpie 派生默认，显式 BYOK slot 仍须明确模型；Magpie unavailable / empty / require_model 失败时保持空状态并返回现有引导；严禁伪造模型 id、绑定 disabled 模型或复制 Magpie 密钥。
