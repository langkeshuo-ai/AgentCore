"""Data access layer (Repository pattern), split by domain.

Each repository handles CRUD for a single model:
- Only data access, no business logic
- Uses select() builder pattern
- Pagination returns (data, total_count)
- Default sort: created_at desc

Transaction boundary (who commits)
----------------------------------
Canonical: **caller owns the unit-of-work**. Write methods default to
``commit=True`` (single-op CRUD / thin routers). Multi-step composites MUST
pass ``commit=False`` on each step and ``session.commit()`` once — see
``_base.commit_or_flush`` and [后端架构 §事务边界](/docs/02-架构/后端架构.md).
Do not mix a mid-composite ``commit=True`` with other writes on the same session.

This package was split out of a single ``repositories.py`` along domain seams.
This ``__init__`` re-exports the full public surface so the
historical import path — ``from agentcore.db.repositories import XRepository`` —
keeps working unchanged across the codebase. ``_ilike_pattern`` is re-exported
because the global-search tests import it directly.

``TurnLeaseRepository`` lives under ``agentcore.runtime.leases`` (swappable
backend seam) — import it from there, not from this package."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from ._base import _UNSET, _ilike_pattern
    from .admin_audit import AdminAuditRepository
    from .admin_mfa import AdminMfaRepository
    from .agent_audit import AgentAuditEventRepository
    from .auth import (
        CredentialsRepository,
        RefreshTokenRepository,
        UserLlmProviderRepository,
    )
    from .billing import CostEventRepository
    from .chat import ChatRepository
    from .conversation_shares import ConversationShareRepository
    from .conversations import ConversationRepository
    from .devices import PushDeviceRepository
    from .documents import DocumentRepository
    from .email_auth import EmailChallengeRepository, PendingRegistrationRepository
    from .external_grants import ExternalGrantRepository
    from .folder_members import FolderMemberRepository
    from .folders import FolderRepository
    from .friends import FriendRepository
    from .llm_profiles import LlmModelProfileRepository
    from .mcp_servers import UserMcpOauthPendingRepository, UserMcpServerRepository
    from .memory_updates import MemoryUpdateRepository
    from .messages import MessageRepository
    from .notices import ProductNoticeRepository
    from .platform_credentials import PlatformCredentialRepository
    from .redemption_codes import RedemptionCodeRepository
    from .runs import (
        HandoffJobRepository,
        PausedTurnRepository,
        RunSessionRepository,
        TurnJournalRepository,
        TurnMetricsRepository,
    )
    from .skill_store import SkillStoreRepository
    from .stream_state import TurnStreamStateRepository
    from .turn_archives import TurnArchiveRepository
    from .users import (
        UserBlockRepository,
        UserDirectoryRepository,
        UserRepository,
    )

_EXPORTS: dict[str, str] = {
    "AdminAuditRepository": ".admin_audit",
    "AdminMfaRepository": ".admin_mfa",
    "AgentAuditEventRepository": ".agent_audit",
    "ChatRepository": ".chat",
    "ConversationRepository": ".conversations",
    "ConversationShareRepository": ".conversation_shares",
    "CostEventRepository": ".billing",
    "CredentialsRepository": ".auth",
    "DocumentRepository": ".documents",
    "EmailChallengeRepository": ".email_auth",
    "ExternalGrantRepository": ".external_grants",
    "FolderMemberRepository": ".folder_members",
    "FolderRepository": ".folders",
    "FriendRepository": ".friends",
    "HandoffJobRepository": ".runs",
    "LlmModelProfileRepository": ".llm_profiles",
    "MemoryUpdateRepository": ".memory_updates",
    "MessageRepository": ".messages",
    "PausedTurnRepository": ".runs",
    "PendingRegistrationRepository": ".email_auth",
    "PlatformCredentialRepository": ".platform_credentials",
    "ProductNoticeRepository": ".notices",
    "PushDeviceRepository": ".devices",
    "RedemptionCodeRepository": ".redemption_codes",
    "RefreshTokenRepository": ".auth",
    "RunSessionRepository": ".runs",
    "SkillStoreRepository": ".skill_store",
    "TurnJournalRepository": ".runs",
    "TurnMetricsRepository": ".runs",
    "TurnStreamStateRepository": ".stream_state",
    "TurnArchiveRepository": ".turn_archives",
    "UserBlockRepository": ".users",
    "UserDirectoryRepository": ".users",
    "UserLlmProviderRepository": ".auth",
    "UserMcpOauthPendingRepository": ".mcp_servers",
    "UserMcpServerRepository": ".mcp_servers",
    "UserRepository": ".users",
    "_UNSET": "._base",
    "_ilike_pattern": "._base",
}

__all__ = [
    "_UNSET",
    "_ilike_pattern",
    "AdminAuditRepository",
    "AgentAuditEventRepository",
    "AdminMfaRepository",
    "ChatRepository",
    "ConversationRepository",
    "ConversationShareRepository",
    "CostEventRepository",
    "DocumentRepository",
    "EmailChallengeRepository",
    "CredentialsRepository",
    "ExternalGrantRepository",
    "FolderMemberRepository",
    "FolderRepository",
    "HandoffJobRepository",
    "LlmModelProfileRepository",
    "MemoryUpdateRepository",
    "MessageRepository",
    "PausedTurnRepository",
    "PendingRegistrationRepository",
    "PlatformCredentialRepository",
    "ProductNoticeRepository",
    "PushDeviceRepository",
    "RedemptionCodeRepository",
    "RefreshTokenRepository",
    "RunSessionRepository",
    "SkillStoreRepository",
    "TurnArchiveRepository",
    "TurnJournalRepository",
    "TurnMetricsRepository",
    "TurnStreamStateRepository",
    "UserBlockRepository",
    "UserDirectoryRepository",
    "FriendRepository",
    "UserLlmProviderRepository",
    "UserMcpOauthPendingRepository",
    "UserMcpServerRepository",
    "UserRepository",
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
