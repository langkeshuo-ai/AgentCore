"""Admin action audit log response schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel


class AdminAuditLogLine(BaseModel):
    """One privileged operator action, newest-first in the audit feed."""

    id: str
    actor_id: str
    actor_username: str
    action: str
    target_type: str
    target_id: str | None
    detail: dict[str, Any] | None
    created_at: datetime


class AdminAuditLogListResponse(BaseModel):
    data: list[AdminAuditLogLine]
    total: int
    page: int
    page_size: int


