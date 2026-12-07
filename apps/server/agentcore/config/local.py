"""Local-edition mode; deliberately independent of globally constructed settings."""

from __future__ import annotations

import os


def is_local_mode() -> bool:
    return os.environ.get("AGENTCORE_ENV", "").strip() == "local"


def local_network_policy() -> str:
    """Unknown policies fail closed instead of silently allowing cloud routes."""
    value = os.environ.get("LOCAL_NETWORK_POLICY")
    if value is None:
        from agentcore.config import settings

        value = settings.local_network_policy
    value = value.strip()
    return value if value in {"magpie_managed", "strict_local"} else "strict_local"
