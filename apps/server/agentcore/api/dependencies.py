"""FastAPI dependencies (DB session, repositories, current user)."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import TYPE_CHECKING, Annotated, Any

from fastapi import Cookie, Depends, Header, Request

from agentcore.config import settings
from agentcore.core.errors import (
    AdminProductForbiddenError,
    AuthenticationError,
    AuthorizationError,
    MfaRequiredError,
    MfaSetupRequiredError,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from agentcore.admin.service import AdminService
    from agentcore.auth.email_service import EmailAuthService
    from agentcore.auth.mfa import AdminMfaService
    from agentcore.auth.service import AuthService
    from agentcore.db.models import User
    from agentcore.db.repositories import (
        AdminAuditRepository,
        AdminMfaRepository,
        AgentAuditEventRepository,
        ConversationRepository,
        ConversationShareRepository,
        CostEventRepository,
        CredentialsRepository,
        DocumentRepository,
        FolderRepository,
        HandoffJobRepository,
        MemoryUpdateRepository,
        MessageRepository,
        ProductNoticeRepository,
        PushDeviceRepository,
        TurnJournalRepository,
        TurnMetricsRepository,
        UserLlmProviderRepository,
        UserRepository,
    )
    from agentcore.folders.service import FolderDeskService
    from agentcore.memory import DocumentMemoryStore
    from agentcore.messaging import MessagingService
    from agentcore.security.tokens import TokenAudience
    from agentcore.storage.assets import AssetStorage

# Cookie name carrying the access JWT (set by the auth routes).
ACCESS_TOKEN_COOKIE = "access_token"

_AUTH_PREFIX = "/v1/auth"
_ADMIN_PREFIX = "/v1/admin"


def _bearer_token(authorization: str | None) -> str | None:
    """Extract the JWT from an ``Authorization: Bearer <token>`` header.

    The bearer path serves non-cookie clients (mobile web / Capacitor shell, M2):
    their origin can't rely on SameSite cookies, so they send the access token as a
    Bearer header instead. Returns None when the header is absent or not the Bearer
    scheme, so the caller falls back to the cookie (desktop) or to a 401.
    """
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer":
        return None
    token = token.strip()
    return token or None


def _is_auth_path(path: str) -> bool:
    return path.startswith(_AUTH_PREFIX)


def _is_admin_path(path: str) -> bool:
    return path.startswith(_ADMIN_PREFIX)


def session_audience(request: Request) -> TokenAudience:
    """The audience of the caller's current access token.

    Reads the claim ``get_current_user`` stashed on ``request.state`` (already
    validated to be one of the two audiences). Routes that re-mint a token pair for
    the *same* session must carry this over rather than defaulting, or the successor
    session fails ``_enforce_audience_bounds`` on the next ``/v1/admin/*`` call.
    """
    return "admin" if getattr(request.state, "token_aud", None) == "admin" else "product"


def session_mfa_verified(request: Request) -> bool:
    """Whether the caller's access token carries the admin-MFA proof (claim ``mfa``)."""
    return getattr(request.state, "mfa_verified", False) is True


def _enforce_audience_bounds(request: Request, user: User, aud: str) -> None:
    """Block admin/product session crossover at the dependency layer."""
    path = request.url.path

    if _is_admin_path(path):
        if aud != "admin":
            raise AuthorizationError("请使用管理后台登录")
        return

    if _is_auth_path(path):
        return

    if user.role == "admin" or aud == "admin":
        raise AdminProductForbiddenError()


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Yield an async database session."""
    from agentcore.db.base import get_session

    async for session in get_session():
        yield session


def get_user_repo(session: AsyncSession = Depends(get_db)) -> UserRepository:
    from agentcore.db.repositories import UserRepository

    return UserRepository(session)


def get_admin_mfa_repo(session: AsyncSession = Depends(get_db)) -> AdminMfaRepository:
    from agentcore.db.repositories import AdminMfaRepository

    return AdminMfaRepository(session)


def get_admin_mfa_service(
    mfa_repo: AdminMfaRepository = Depends(get_admin_mfa_repo),
) -> AdminMfaService:
    from agentcore.auth.mfa import AdminMfaService

    return AdminMfaService(mfa_repo=mfa_repo)


def get_admin_service(session: AsyncSession = Depends(get_db)) -> AdminService:
    """Build the admin account-management service (用户管理) on the request session."""
    from agentcore.admin.service import AdminService
    from agentcore.db.repositories import UserRepository

    return AdminService(users=UserRepository(session))


def get_admin_audit_repo(session: AsyncSession = Depends(get_db)) -> AdminAuditRepository:
    from agentcore.db.repositories import AdminAuditRepository

    return AdminAuditRepository(session)


def get_conversation_repo(session: AsyncSession = Depends(get_db)) -> ConversationRepository:
    from agentcore.db.repositories import ConversationRepository

    return ConversationRepository(session)


def get_conversation_share_repo(
    session: AsyncSession = Depends(get_db),
) -> ConversationShareRepository:
    from agentcore.db.repositories import ConversationShareRepository

    return ConversationShareRepository(session)


def get_user_llm_provider_repo(
    session: AsyncSession = Depends(get_db),
) -> UserLlmProviderRepository:
    from agentcore.db.repositories import UserLlmProviderRepository

    return UserLlmProviderRepository(session)


def get_asset_storage() -> AssetStorage:
    """The process-wide asset store (头像等小对象); filesystem in dev, S3 in prod."""
    from agentcore.storage.assets import build_asset_storage

    return build_asset_storage()


def get_folder_repo(session: AsyncSession = Depends(get_db)) -> FolderRepository:
    from agentcore.db.repositories import FolderRepository

    return FolderRepository(session)


def get_document_repo(session: AsyncSession = Depends(get_db)) -> DocumentRepository:
    from agentcore.db.repositories import DocumentRepository

    return DocumentRepository(session)


def get_memory_store(session: AsyncSession = Depends(get_db)) -> DocumentMemoryStore:
    """A memory store bound to the REQUEST session (Agent记忆与知识系统 §5.7 换底).

    Route handlers use this rather than ``default_memory_store()`` so the editor's
    read-compare-write runs inside the request transaction — and, in the integration suite,
    the per-test schema the ``get_db`` override points at. Background callers (consolidation,
    turn tools) keep using ``default_memory_store()`` (self-opening sessions).
    """
    from agentcore.memory import DocumentMemoryStore

    return DocumentMemoryStore(session=session)


def get_message_repo(session: AsyncSession = Depends(get_db)) -> MessageRepository:
    from agentcore.db.repositories import MessageRepository

    return MessageRepository(session)


def get_agent_audit_repo(
    session: AsyncSession = Depends(get_db),
) -> AgentAuditEventRepository:
    from agentcore.db.repositories import AgentAuditEventRepository

    return AgentAuditEventRepository(session)


def get_memory_update_repo(session: AsyncSession = Depends(get_db)) -> MemoryUpdateRepository:
    from agentcore.db.repositories import MemoryUpdateRepository

    return MemoryUpdateRepository(session)


def get_cost_event_repo(session: AsyncSession = Depends(get_db)) -> CostEventRepository:
    from agentcore.db.repositories import CostEventRepository

    return CostEventRepository(session)


def get_turn_metrics_repo(
    session: AsyncSession = Depends(get_db),
) -> TurnMetricsRepository:
    from agentcore.db.repositories import TurnMetricsRepository

    return TurnMetricsRepository(session)


def get_turn_journal_repo(
    session: AsyncSession = Depends(get_db),
) -> TurnJournalRepository:
    from agentcore.db.repositories import TurnJournalRepository

    return TurnJournalRepository(session)


def get_handoff_job_repo(session: AsyncSession = Depends(get_db)) -> HandoffJobRepository:
    from agentcore.db.repositories import HandoffJobRepository

    return HandoffJobRepository(session)


def get_push_device_repo(
    session: AsyncSession = Depends(get_db),
) -> PushDeviceRepository:
    from agentcore.db.repositories import PushDeviceRepository

    return PushDeviceRepository(session)


def get_notice_repo(session: AsyncSession = Depends(get_db)) -> ProductNoticeRepository:
    from agentcore.db.repositories import ProductNoticeRepository

    return ProductNoticeRepository(session)


def get_messaging_service(
    session: AsyncSession = Depends(get_db),
) -> MessagingService:
    """Build MessagingService (消息页 找人 IM) with its repos on one session.

    The realtime publisher fans a persisted message out to recipients' SSE
    firehoses through the process-wide in-process hub (消息IM.md §四); swap it
    for a Redis / NATS publisher behind the ``ChatEventPublisher`` seam to scale
    past one worker.
    """
    from agentcore.db.repositories import (
        ChatRepository,
        FolderMemberRepository,
        FriendRepository,
        UserBlockRepository,
        UserDirectoryRepository,
        UserRepository,
    )
    from agentcore.messaging import MessagingService
    from agentcore.messaging.hub import HubChatEventPublisher, default_chat_hub

    return MessagingService(
        users=UserRepository(session),
        chats=ChatRepository(session),
        blocks=UserBlockRepository(session),
        directory=UserDirectoryRepository(session),
        friends=FriendRepository(session),
        events=HubChatEventPublisher(default_chat_hub()),
        folder_members=FolderMemberRepository(session),
    )


def get_folder_desk_service(
    session: AsyncSession = Depends(get_db),
) -> FolderDeskService:
    """Cloud-folder collaboration desk (邀请/成员) on the request session."""
    from agentcore.db.repositories import (
        FolderMemberRepository,
        FolderRepository,
        UserBlockRepository,
        UserDirectoryRepository,
        UserRepository,
    )
    from agentcore.folders.service import FolderDeskService
    from agentcore.messaging.hub import HubChatEventPublisher, default_chat_hub

    return FolderDeskService(
        folders=FolderRepository(session),
        members=FolderMemberRepository(session),
        users=UserRepository(session),
        blocks=UserBlockRepository(session),
        directory=UserDirectoryRepository(session),
        events=HubChatEventPublisher(default_chat_hub()),
    )


def get_auth_service(
    session: AsyncSession = Depends(get_db),
    mfa: AdminMfaService = Depends(get_admin_mfa_service),
) -> AuthService:
    """Build AuthService with all repos bound to one request session."""
    from agentcore.auth.service import AuthService
    from agentcore.db.repositories import (
        CredentialsRepository,
        RefreshTokenRepository,
        UserRepository,
    )

    return AuthService(
        users=UserRepository(session),
        credentials=CredentialsRepository(session),
        refresh_tokens=RefreshTokenRepository(session),
        mfa=mfa,
        session=session,
    )


def get_email_sender():
    from agentcore.mail import build_email_sender

    return build_email_sender()


def get_email_auth_service(
    session: AsyncSession = Depends(get_db),
    mailer=Depends(get_email_sender),
) -> EmailAuthService:
    from agentcore.auth.email_service import EmailAuthService
    from agentcore.db.repositories import (
        CredentialsRepository,
        EmailChallengeRepository,
        PendingRegistrationRepository,
        RefreshTokenRepository,
        UserRepository,
    )

    return EmailAuthService(
        users=UserRepository(session),
        credentials=CredentialsRepository(session),
        refresh_tokens=RefreshTokenRepository(session),
        pending=PendingRegistrationRepository(session),
        challenges=EmailChallengeRepository(session),
        mailer=mailer,
        session=session,
    )


def get_credentials_repo(
    session: AsyncSession = Depends(get_db),
) -> CredentialsRepository:
    from agentcore.db.repositories import CredentialsRepository

    return CredentialsRepository(session)


async def get_current_user(
    request: Request,
    access_token: Annotated[str | None, Cookie(alias=ACCESS_TOKEN_COOKIE)] = None,
    authorization: Annotated[str | None, Header()] = None,
    user_repo: UserRepository = Depends(get_user_repo),
) -> User:
    """Resolve the authenticated user from the access-token cookie (desktop) or an
    ``Authorization: Bearer`` header (mobile/web bearer clients); 401 if absent/invalid."""
    from agentcore.security.tokens import (
        decode_access_token_claims,
        decode_access_token_family,
        decode_access_token_mfa_verified,
    )

    token = access_token or _bearer_token(authorization)
    if not token:
        raise AuthenticationError("Not authenticated")
    user_id, aud = decode_access_token_claims(token)
    user = await user_repo.get_by_id(user_id)
    if user is None or user.status != "active":
        raise AuthenticationError("User not found or inactive")
    request.state.token_aud = aud
    request.state.token_family = decode_access_token_family(token)
    request.state.mfa_verified = decode_access_token_mfa_verified(token)
    _enforce_audience_bounds(request, user, aud)
    return user


async def get_optional_user(
    request: Request,
    access_token: Annotated[str | None, Cookie(alias=ACCESS_TOKEN_COOKIE)] = None,
    authorization: Annotated[str | None, Header()] = None,
    user_repo: UserRepository = Depends(get_user_repo),
) -> User | None:
    """Like get_current_user but returns None instead of raising when unauthenticated."""
    from agentcore.security.tokens import (
        decode_access_token_claims,
        decode_access_token_family,
        decode_access_token_mfa_verified,
    )

    token = access_token or _bearer_token(authorization)
    if not token:
        return None
    try:
        user_id, aud = decode_access_token_claims(token)
    except AuthenticationError:
        return None
    user = await user_repo.get_by_id(user_id)
    if user is None or user.status != "active":
        return None
    request.state.token_aud = aud
    try:
        request.state.token_family = decode_access_token_family(token)
    except AuthenticationError:
        request.state.token_family = None
    try:
        request.state.mfa_verified = decode_access_token_mfa_verified(token)
    except AuthenticationError:
        request.state.mfa_verified = False
    try:
        _enforce_audience_bounds(request, user, aud)
    except (AdminProductForbiddenError, AuthorizationError):
        return None
    return user


async def get_folders_api_user(
    request: Request,
    access_token: Annotated[str | None, Cookie(alias=ACCESS_TOKEN_COOKIE)] = None,
    authorization: Annotated[str | None, Header()] = None,
    user_repo: UserRepository = Depends(get_user_repo),
) -> User:
    """Resolve the user for account folders read/write (list/create/get-by-id/soft-delete).

    Accepts either a normal product access session (cookie or Bearer access JWT)
    **or** a folders narrow ticket (``Authorization: Bearer`` with ``type=folders``).
    Inference tokens are refused (wrong type on both decoders). Sidecar must never
    receive an access token — it uses the folders ticket only.

    Soft-delete is in scope so sidecar and the sidebar share one REST path.
    The irreversible ``DELETE /{id}/permanent`` deliberately stays
    on ``AuthUser`` — never reachable with a folders ticket.
    """
    from agentcore.security.tokens import decode_folders_token

    bearer = _bearer_token(authorization)
    if bearer:
        try:
            user_id = decode_folders_token(bearer)
        except AuthenticationError:
            user_id = None
        if user_id is not None:
            user = await user_repo.get_by_id(user_id)
            if user is None or user.status != "active":
                raise AuthenticationError("User not found or inactive")
            return user
    return await get_current_user(
        request,
        access_token=access_token,
        authorization=authorization,
        user_repo=user_repo,
    )


async def get_account_api_user(
    request: Request,
    access_token: Annotated[str | None, Cookie(alias=ACCESS_TOKEN_COOKIE)] = None,
    authorization: Annotated[str | None, Header()] = None,
    user_repo: UserRepository = Depends(get_user_repo),
) -> User:
    """Resolve the user for account engine surface (R3a/R3b).

    Accepts either a normal product access session (cookie or Bearer access JWT)
    **or** an account narrow ticket (``Authorization: Bearer`` with ``type=account``).
    Folders / inference tokens are refused. Sidecar must never receive an access
    token — it uses the account ticket only. UI conversation / documents /
    memory-editor CRUD stays access-session only (not opened to this dependency).
    """
    from agentcore.security.tokens import decode_account_token

    bearer = _bearer_token(authorization)
    if bearer:
        try:
            user_id = decode_account_token(bearer)
        except AuthenticationError:
            user_id = None
        if user_id is not None:
            user = await user_repo.get_by_id(user_id)
            if user is None or user.status != "active":
                raise AuthenticationError("User not found or inactive")
            return user
    return await get_current_user(
        request,
        access_token=access_token,
        authorization=authorization,
        user_repo=user_repo,
    )


async def get_workspaces_api_user(
    request: Request,
    access_token: Annotated[str | None, Cookie(alias=ACCESS_TOKEN_COOKIE)] = None,
    authorization: Annotated[str | None, Header()] = None,
    user_repo: UserRepository = Depends(get_user_repo),
) -> User:
    """Resolve the user for cloud workspace file REST (sidecar remote desk).

    Accepts either a normal product access session (cookie or Bearer access JWT)
    **or** a workspaces narrow ticket (``Authorization: Bearer`` with
    ``type=workspaces``). Folders / account / inference tokens are refused.
    Sidecar must never receive an access token — it uses the workspaces ticket
    only. Snapshots / clone / trash restore stay access-session only.
    """
    from agentcore.security.tokens import decode_workspaces_token

    bearer = _bearer_token(authorization)
    if bearer:
        try:
            user_id = decode_workspaces_token(bearer)
        except AuthenticationError:
            user_id = None
        if user_id is not None:
            user = await user_repo.get_by_id(user_id)
            if user is None or user.status != "active":
                raise AuthenticationError("User not found or inactive")
            return user
    return await get_current_user(
        request,
        access_token=access_token,
        authorization=authorization,
        user_repo=user_repo,
    )


AuthUser = Annotated[Any, Depends(get_current_user)]
FoldersApiUser = Annotated[Any, Depends(get_folders_api_user)]
AccountApiUser = Annotated[Any, Depends(get_account_api_user)]
WorkspacesApiUser = Annotated[Any, Depends(get_workspaces_api_user)]
OptionalUser = Annotated[Any, Depends(get_optional_user)]


async def get_current_admin(
    request: Request,
    user: AuthUser,
    mfa_repo: AdminMfaRepository = Depends(get_admin_mfa_repo),
) -> User:
    """Resolve the current user and require the admin role (403 otherwise).

    When ``admin_mfa_required`` is on and the admin has enrolled MFA, the access
    token must carry ``mfa: true`` (issued only after ``/auth/login/mfa``).
    Unenrolled admins still get ``MfaSetupRequiredError`` so they can finish
    binding via ``AdminSessionUser`` routes; password-only sessions after
    enrollment are rejected until MFA login.
    """
    if user.role != "admin":
        raise AuthorizationError("Admin privileges required")
    if settings.admin_mfa_required:
        row = await mfa_repo.get_by_user_id(user.user_id)
        if row is None or row.enabled_at is None:
            raise MfaSetupRequiredError("请先完成双因素认证绑定")
        if not getattr(request.state, "mfa_verified", False):
            raise MfaRequiredError("请完成双因素认证后再访问管理接口")
    return user


AdminUser = Annotated[Any, Depends(get_current_admin)]


async def get_admin_session_user(user: AuthUser) -> User:
    """Admin-role session without MFA enrollment (MFA setup routes only)."""
    if user.role != "admin":
        raise AuthorizationError("Admin privileges required")
    return user


AdminSessionUser = Annotated[Any, Depends(get_admin_session_user)]
