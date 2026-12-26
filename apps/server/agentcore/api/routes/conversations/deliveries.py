"""Narrow explicit-delivery API. Never accepts a role, credentials or model override."""

from uuid import UUID

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from agentcore.api.dependencies import AuthUser, get_db
from agentcore.api.schemas.conversation_deliveries import (
    ClaimLocalDeliveryRequest,
    ConfirmDeliveryRequest,
    DeliveryPreview,
    DeliveryReceipt,
    DeliverySelection,
    DeliveryTarget,
    SendDeliveryRequest,
)
from agentcore.conversation.auto_delivery import DEFAULT_POLICY
from agentcore.conversation.deliveries import (
    accept_delivery,
    arm_cloud_delivery,
    claim_local_delivery,
    delivery_targets,
    get_delivery,
    preview_delivery,
    send_delivery,
)
from agentcore.db.models import Conversation
from agentcore.db.models.conversation_deliveries import ConversationDelivery

router = APIRouter(prefix="/conversations", tags=["conversations"])


@router.get("/{source_id}/automatic-material-revision")
async def automatic_material_revision(
    source_id: UUID, user: AuthUser, session: AsyncSession = Depends(get_db),
):
    """A bounded visible-pane refresh hint, never conversation content/history."""
    from agentcore.core.errors import NotFoundError

    conversation = await session.get(Conversation, str(source_id))
    if (conversation is None or conversation.user_id != user.user_id
            or conversation.deleted_at is not None):
        raise NotFoundError("对话不存在")
    row = (await session.execute(
        select(ConversationDelivery).where(
            ConversationDelivery.user_id == user.user_id,
            ConversationDelivery.target_conversation_id == str(source_id),
            ConversationDelivery.automatic_event.is_not(None),
            ConversationDelivery.status == "completed",
        ).order_by(ConversationDelivery.updated_at.desc(), ConversationDelivery.request_id.desc())
        .limit(1)
    )).scalar_one_or_none()
    return {"revision": row.request_id if row else None,
            "user_message_id": row.user_message_id if row else None}


@router.get("/{source_id}/automatic-delivery")
async def automatic_delivery_state(
    source_id: UUID, user: AuthUser, session: AsyncSession = Depends(get_db),
):
    from agentcore.core.errors import NotFoundError

    side = await session.get(Conversation, str(source_id))
    if (side is None or side.user_id != user.user_id or side.deleted_at is not None
            or not side.side_chat_owner_id):
        raise NotFoundError("已关联旁聊不存在")
    owner = await session.get(Conversation, side.side_chat_owner_id)
    if owner is None or owner.user_id != user.user_id or owner.deleted_at is not None:
        raise NotFoundError("主会话不存在")
    policy = side.side_chat_auto_delivery or DEFAULT_POLICY
    latest = (await session.execute(
        select(ConversationDelivery).where(
            ConversationDelivery.user_id == user.user_id,
            ConversationDelivery.automatic_event.is_not(None),
            ConversationDelivery.source_conversation_id.in_([side.id, owner.id]),
            ConversationDelivery.target_conversation_id.in_([side.id, owner.id]),
        ).order_by(ConversationDelivery.created_at.desc()).limit(1)
    )).scalar_one_or_none()
    return {
        **policy, "started_at": side.side_chat_auto_delivery_started_at,
        "error": side.side_chat_auto_delivery_error or owner.side_chat_auto_delivery_error,
        "latest_status": latest.status if latest else None,
        "latest_detail": latest.detail if latest else None,
    }


@router.get("/deliveries/pending", response_model=list[DeliveryReceipt])
async def pending_deliveries(
    user: AuthUser,
    session: AsyncSession = Depends(get_db),
    x_client_device: str | None = Header(default=None, max_length=64),
    after: UUID | None = None,
):
    if not x_client_device:
        return []
    query = select(ConversationDelivery).where(
        ConversationDelivery.user_id == user.user_id,
        ConversationDelivery.engine == "sidecar",
        ConversationDelivery.target_device_id == x_client_device,
        ConversationDelivery.status == "accepted",
    )
    if after is not None:
        cursor = await session.get(ConversationDelivery, str(after))
        # A claimed cursor still orders the remaining accepted rows. Never use
        # another account/device's record to select or disclose its inbox.
        if (
            cursor is None
            or cursor.user_id != user.user_id
            or cursor.engine != "sidecar"
            or cursor.target_device_id != x_client_device
        ):
            return []
        query = query.where(
            tuple_(ConversationDelivery.created_at, ConversationDelivery.request_id)
            > tuple_(cursor.created_at, UUID(cursor.request_id))
        )
    return (
        (
            await session.execute(
                query.order_by(
                    ConversationDelivery.created_at,
                    ConversationDelivery.request_id,
                ).limit(100)
            )
        )
        .scalars()
        .all()
    )


@router.get("/{source_id}/delivery-targets", response_model=list[DeliveryTarget])
async def targets(
    source_id: UUID,
    user: AuthUser,
    session: AsyncSession = Depends(get_db),
):
    """Main conversations in the source's workspace; cross-workspace stays manual copy."""
    return await delivery_targets(session, user.user_id, str(source_id))


@router.post("/{source_id}/deliveries/preview", response_model=DeliveryPreview)
async def preview(
    source_id: UUID,
    body: DeliverySelection,
    user: AuthUser,
    session: AsyncSession = Depends(get_db),
):
    return await preview_delivery(session, user.user_id, str(source_id), body)


async def _after_accept(session: AsyncSession, row) -> DeliveryReceipt:
    await arm_cloud_delivery(session, row)
    if row.engine == "sidecar" and row.status == "accepted" and row.target_device_id:
        from agentcore.fulfill.hub import default_fulfiller_hub

        # Acceptance was committed above. Presence is only a wake-up hint, not
        # execution permission; an offline owner re-reads on fulfill reconnect.
        hub = default_fulfiller_hub()
        owner = hub.get_session(row.user_id, row.target_device_id)
        if owner is not None:
            hub.deliver(owner, {"type": "conversation_delivery_pending"})
    return row


@router.post("/{source_id}/deliveries", response_model=DeliveryReceipt, status_code=202)
async def accept(
    source_id: UUID,
    body: ConfirmDeliveryRequest,
    user: AuthUser,
    session: AsyncSession = Depends(get_db),
    x_client_device: str | None = Header(default=None, max_length=64),
):
    row = await accept_delivery(session, user, str(source_id), body, x_client_device)
    return await _after_accept(session, row)


@router.post("/{source_id}/deliveries/send", response_model=DeliveryReceipt, status_code=202)
async def send(
    source_id: UUID,
    body: SendDeliveryRequest,
    user: AuthUser,
    session: AsyncSession = Depends(get_db),
    x_client_device: str | None = Header(default=None, max_length=64),
):
    """One-call send to another main conversation in the same workspace."""
    row = await send_delivery(session, user, str(source_id), body, x_client_device)
    return await _after_accept(session, row)


@router.post("/{source_id}/deliveries/{request_id}/claim", response_model=DeliveryReceipt)
async def claim(
    source_id: UUID,
    request_id: UUID,
    body: ClaimLocalDeliveryRequest,
    user: AuthUser,
    session: AsyncSession = Depends(get_db),
    x_client_device: str | None = Header(default=None, max_length=64),
):
    return await claim_local_delivery(
        session, user.user_id, str(source_id), str(request_id), body, x_client_device
    )


@router.get("/{source_id}/deliveries/{request_id}", response_model=DeliveryReceipt)
async def receipt(
    source_id: UUID, request_id: UUID, user: AuthUser, session: AsyncSession = Depends(get_db)
):
    return await get_delivery(session, user.user_id, str(source_id), str(request_id))
