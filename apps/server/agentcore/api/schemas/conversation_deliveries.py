"""Explicit user confirmation and its persistent receipt."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class DeliverySelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target_conversation_id: UUID
    source_message_ids: list[UUID] = Field(min_length=1, max_length=20)
    summary: str | None = Field(default=None, min_length=1, max_length=30000)


class SendDeliveryRequest(BaseModel):
    """One-call send: the client picks the target conversation and the message."""

    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    target_conversation_id: UUID
    source_message_ids: list[UUID] = Field(min_length=1, max_length=20)


class DeliveryTarget(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    title: str
    updated_at: datetime


class ConfirmDeliveryRequest(DeliverySelection):
    request_id: UUID
    preview_hash: str = Field(min_length=64, max_length=64, pattern="^[0-9a-f]{64}$")
    confirmed: Literal[True]


class ClaimLocalDeliveryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    payload_hash: str = Field(min_length=64, max_length=64, pattern="^[0-9a-f]{64}$")
    local_root_id: str = Field(min_length=1, max_length=200)
    local_subpath: str = Field(max_length=4000)


class DeliveryPreview(BaseModel):
    source_conversation_id: str
    target_conversation_id: str
    target_title: str
    source_message_ids: list[str]
    summary: str | None
    content: str
    payload_hash: str
    engine: Literal["cloud", "sidecar"]
    local_root_id: str | None
    local_subpath: str | None
    target_device_id: str | None


class DeliveryReceipt(DeliveryPreview):
    model_config = ConfigDict(from_attributes=True)
    request_id: str
    status: Literal["accepted", "queued", "processing", "completed", "failed", "needs-confirmation"]
    user_message_id: str
    message_id: str
    trace_id: str
    detail: str | None
