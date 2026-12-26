"""Migrate an app-owned database and create its ordinary identity exactly once."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from sqlalchemy import func, select, text

from agentcore.config.local import is_local_mode


def _bootstrap_paths() -> tuple[Path, Path]:
    env = Path(os.environ.get("AGENTCORE_LOCAL_ENV_FILE", ""))
    source = Path(os.environ.get("AGENTCORE_LOCAL_BOOTSTRAP_FILE", ""))
    if (
        not env.is_absolute()
        or not env.is_file()
        or not source.is_absolute()
        or not source.is_file()
        or source.is_symlink()
        or source.parent.resolve() != env.parent.resolve()
        or source.name != "bootstrap.json"
        or source.stat().st_size > 8192
    ):
        raise RuntimeError("Local runtime requires its protected bootstrap file")
    return source, source.parent / "identity.json"


async def bootstrap_local_database() -> None:
    """Called before normal API lifespan services; no registration/auth bypass."""
    if not is_local_mode():
        raise RuntimeError("Local bootstrap is unavailable in hosted mode")
    source, marker = _bootstrap_paths()
    try:
        request = json.loads(source.read_text(encoding="utf-8"))
        if request.get("version") != 1:
            raise ValueError
        identity = json.loads(marker.read_text(encoding="utf-8")) if marker.exists() else None
        if identity is not None and not isinstance(identity.get("user_id"), str):
            raise ValueError
        if identity is None and (
            not re.fullmatch(r"user_[0-9a-f]{8}", request.get("username", ""))
            or not isinstance(request.get("password"), str)
            or len(request["password"]) < 32
            or request.get("established") is not False
        ):
            raise ValueError
    except (ValueError, TypeError, AttributeError):
        raise RuntimeError("Local bootstrap state is invalid; data was preserved") from None

    from agentcore.db.base import async_session_factory
    from agentcore.db.migration_check import upgrade_local_schema
    from agentcore.db.models import User
    from agentcore.db.repositories import CredentialsRepository, UserRepository
    from agentcore.security.passwords import hash_password

    await upgrade_local_schema()
    async with async_session_factory() as session:
        # A second bootstrap process must not allocate another account after a crash.
        await session.execute(text("SELECT pg_advisory_xact_lock(671249018474)"))
        users = UserRepository(session)
        if identity is not None:
            user = await users.get_by_id(identity["user_id"])
            if user is None or user.role != "user" or user.status != "active":
                raise RuntimeError("Local account is unavailable; it will not be recreated")
            return
        user = await users.get_by_username(request["username"])
        if user is None:
            count = await session.scalar(select(func.count()).select_from(User))
            if count:
                raise RuntimeError("Refusing to seed an existing local database")
            user = await users.create(
                username=request["username"],
                display_name=request["username"],
                role="user",
                commit=False,
            )
            await CredentialsRepository(session).create(
                user_id=user.user_id,
                password_hash=hash_password(request["password"]),
                commit=False,
            )
        if user.role != "user" or user.status != "active":
            raise RuntimeError("Local bootstrap account is not an ordinary active user")
        await session.commit()
        # An existing account's password is deliberately never rewritten.
        with marker.open("x", encoding="utf-8") as output:
            os.chmod(marker, 0o600)
            json.dump({"version": 1, "user_id": str(user.user_id)}, output)
            output.flush()
            os.fsync(output.fileno())
