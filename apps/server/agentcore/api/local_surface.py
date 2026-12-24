"""Local-only HTTP boundaries; hosted deployments retain their existing surface."""

from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI
from starlette.datastructures import Headers
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import PlainTextResponse
from starlette.staticfiles import StaticFiles

from agentcore.config import settings
from agentcore.config.local import is_local_mode


class _LocalOriginMiddleware:
    def __init__(self, app, *, allowed_origins: frozenset[str]):
        self.app = app
        self.allowed_origins = allowed_origins

    async def __call__(self, scope, receive, send):
        if scope["type"] in {"http", "websocket"}:
            origin = Headers(scope=scope).get("origin")
            if origin is not None and origin not in self.allowed_origins:
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                else:
                    await PlainTextResponse("Untrusted local origin", status_code=403)(
                        scope, receive, send
                    )
                return
        await self.app(scope, receive, send)


def install_local_surface(app: FastAPI) -> None:
    """Call after API routes so the optional build mount cannot shadow them."""
    if not is_local_mode():
        return
    origins = {f"http://127.0.0.1:{settings.port}"}
    for origin in settings.cors_origins:
        try:
            parsed = urlsplit(origin)
            port = parsed.port
        except ValueError:
            continue
        if (
            parsed.scheme == "http"
            and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
            and port
            and parsed.username is None
            and parsed.password is None
            and not parsed.path
            and not parsed.query
            and not parsed.fragment
        ):
            origins.add(origin)
    app.add_middleware(_LocalOriginMiddleware, allowed_origins=frozenset(origins))
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"], www_redirect=False)

    configured = os.environ.get("AGENTCORE_LOCAL_RENDERER_DIR")
    if configured is None:
        return  # A development renderer is served separately, with the same auth.
    root = Path(configured)
    if not root.is_absolute() or not root.is_dir() or not (root / "index.html").is_file():
        raise RuntimeError("Local renderer must name an existing absolute build directory")
    root = root.resolve()
    profile_file = os.environ.get("AGENTCORE_LOCAL_ENV_FILE", "")
    if not profile_file or not Path(profile_file).is_absolute():
        raise RuntimeError("Local renderer requires an explicit local profile")
    profile = Path(profile_file).resolve().parent
    if root.is_relative_to(profile) or profile.is_relative_to(root):
        raise RuntimeError("Local renderer must not expose the profile or its data")
    app.mount(
        "/", StaticFiles(directory=root, html=True, follow_symlink=False), name="local-renderer"
    )
