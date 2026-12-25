"""Authenticated, non-secret status of the local gateway dependency."""

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from agentcore.api.dependencies import AuthUser

router = APIRouter(prefix="/users/me", tags=["models"])


class MagpieStatusResponse(BaseModel):
    backend: Literal["magpie", "configured"]
    state: Literal[
        "ready",
        "unavailable",
        "incompatible",
        "auth_required",
        "empty_catalog",
        "policy_blocked",
        "disabled",
    ]
    version: str | None
    model_count: int
    network_policy: Literal["magpie_managed", "strict_local"]
    message: str


@router.get("/magpie", response_model=MagpieStatusResponse)
async def get_magpie_status(user: AuthUser):
    """Gateway faults are dependency state, not expired product authentication."""
    from agentcore.llm.magpie import magpie_connection

    return await magpie_connection.status()
