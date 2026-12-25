"""Turn helpers that still live under the ``memory`` package name.

User-rule injection / mutate, write-side always quota, and conversation titles.
Turns read the account library plus the current folder. Ancestors are not a
scope. AI-maintained preference / profile / topic notes are not injected.
"""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.memory.account_prepare_cache import (
        AccountPrepareSnapshot,
        account_rules_memory_ttl_remaining,
        clear_account_rules_memory_cache,
        get_account_rules_memory_snapshot,
        prepare_account_folder_id,
        prepare_reads_cache_only,
        seed_account_rules_memory_cache,
        warm_account_rules_memory,
    )
    from agentcore.memory.always_quota import MemoryUpdateItem
    from agentcore.memory.conversation_title import (
        TITLE_MAX_CHARS,
        ChatMessage,
        LLMTitleGenerator,
        TitleGenerator,
        TitleInput,
        TitleResult,
    )
    from agentcore.memory.document_store import DocumentMemoryStore
    from agentcore.memory.followups import select_motion_card_from_journal
    from agentcore.memory.rules_injection import (
        OnDemandUserRule,
        RuleFragment,
        UserRuleMutationResult,
        assemble_injected_rules,
        assemble_turn_rules,
        compose_injected_rules,
        load_on_demand_user_rules,
        load_turn_rule_view,
        mutate_user_rule,
        normalize_rule_filename,
        rule_consult_name,
        strip_entry_frontmatter,
    )
    from agentcore.memory.scope_chain import (
        ancestor_scopes,
        cloud_scope_chain,
        db_scope_chain,
        own_scope_chain,
        resolve_scope_chain,
        snapshot_scope_chain,
    )
    from agentcore.memory.store import (
        ALWAYS_MEMORY_FILES,
        CORE_MEMORY_FILE,
        EPISODIC_DIR,
        NAVIGATION_MEMORY_FILE,
        PREFERENCES_MEMORY_FILE,
        TOPIC_DIR,
        FileMemoryStore,
        MemoryFileMeta,
        MemoryScope,
        MemoryStore,
        default_file_memory_store,
        default_memory_store,
        episodic_path,
        is_episodic_path,
        is_topic_path,
        memory_version,
        topic_path,
        topic_slug,
    )

_EXPORTS: dict[str, str] = {
    "ALWAYS_MEMORY_FILES": ".store",
    "AccountPrepareSnapshot": ".account_prepare_cache",
    "CORE_MEMORY_FILE": ".store",
    "ChatMessage": ".conversation_title",
    "DocumentMemoryStore": ".document_store",
    "EPISODIC_DIR": ".store",
    "FileMemoryStore": ".store",
    "LLMTitleGenerator": ".conversation_title",
    "MemoryFileMeta": ".store",
    "MemoryScope": ".store",
    "MemoryStore": ".store",
    "MemoryUpdateItem": ".always_quota",
    "NAVIGATION_MEMORY_FILE": ".store",
    "OnDemandUserRule": ".rules_injection",
    "PREFERENCES_MEMORY_FILE": ".store",
    "RuleFragment": ".rules_injection",
    "TITLE_MAX_CHARS": ".conversation_title",
    "TOPIC_DIR": ".store",
    "TitleGenerator": ".conversation_title",
    "TitleInput": ".conversation_title",
    "TitleResult": ".conversation_title",
    "UserRuleMutationResult": ".rules_injection",
    "account_rules_memory_ttl_remaining": ".account_prepare_cache",
    "ancestor_scopes": ".scope_chain",
    "assemble_injected_rules": ".rules_injection",
    "assemble_turn_rules": ".rules_injection",
    "clear_account_rules_memory_cache": ".account_prepare_cache",
    "cloud_scope_chain": ".scope_chain",
    "compose_injected_rules": ".rules_injection",
    "db_scope_chain": ".scope_chain",
    "default_file_memory_store": ".store",
    "default_memory_store": ".store",
    "episodic_path": ".store",
    "get_account_rules_memory_snapshot": ".account_prepare_cache",
    "is_episodic_path": ".store",
    "is_topic_path": ".store",
    "load_on_demand_user_rules": ".rules_injection",
    "load_turn_rule_view": ".rules_injection",
    "memory_version": ".store",
    "mutate_user_rule": ".rules_injection",
    "normalize_rule_filename": ".rules_injection",
    "own_scope_chain": ".scope_chain",
    "prepare_account_folder_id": ".account_prepare_cache",
    "prepare_reads_cache_only": ".account_prepare_cache",
    "resolve_scope_chain": ".scope_chain",
    "rule_consult_name": ".rules_injection",
    "seed_account_rules_memory_cache": ".account_prepare_cache",
    "select_motion_card_from_journal": ".followups",
    "snapshot_scope_chain": ".scope_chain",
    "strip_entry_frontmatter": ".rules_injection",
    "topic_path": ".store",
    "topic_slug": ".store",
    "warm_account_rules_memory": ".account_prepare_cache",
}

__all__ = [
    "ChatMessage",
    "TitleInput",
    "TitleResult",
    "TitleGenerator",
    "LLMTitleGenerator",
    "TITLE_MAX_CHARS",
    "select_motion_card_from_journal",
    "MemoryStore",
    "MemoryScope",
    "MemoryFileMeta",
    "FileMemoryStore",
    "DocumentMemoryStore",
    "default_file_memory_store",
    "CORE_MEMORY_FILE",
    "PREFERENCES_MEMORY_FILE",
    "NAVIGATION_MEMORY_FILE",
    "ALWAYS_MEMORY_FILES",
    "TOPIC_DIR",
    "EPISODIC_DIR",
    "topic_path",
    "topic_slug",
    "is_topic_path",
    "episodic_path",
    "is_episodic_path",
    "default_memory_store",
    "memory_version",
    "MemoryUpdateItem",
    "AccountPrepareSnapshot",
    "account_rules_memory_ttl_remaining",
    "clear_account_rules_memory_cache",
    "get_account_rules_memory_snapshot",
    "prepare_account_folder_id",
    "prepare_reads_cache_only",
    "seed_account_rules_memory_cache",
    "warm_account_rules_memory",
    "RuleFragment",
    "OnDemandUserRule",
    "ancestor_scopes",
    "cloud_scope_chain",
    "db_scope_chain",
    "own_scope_chain",
    "resolve_scope_chain",
    "snapshot_scope_chain",
    "assemble_injected_rules",
    "assemble_turn_rules",
    "load_turn_rule_view",
    "compose_injected_rules",
    "strip_entry_frontmatter",
    "load_on_demand_user_rules",
    "rule_consult_name",
    "UserRuleMutationResult",
    "mutate_user_rule",
    "normalize_rule_filename",
]


def __getattr__(name: str) -> Any:
    module_name = _EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module = import_module(module_name, __name__)
    value = getattr(module, name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
