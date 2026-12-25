"""Sidecar-visible search route view (no API key or direct URL)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class SearchRouteView(BaseModel):
    """Sidecar-visible route. Never includes an API key or a direct URL."""

    kind: Literal["platform", "provider"]
    protocol: Literal["searxng", "deepseek"]
    provider_id: str | None = None
