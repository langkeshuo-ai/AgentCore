"""A stdin-owned uvicorn child: EOF/shutdown permits lifespan teardown on Windows."""

from __future__ import annotations

import sys
import threading


def main() -> None:
    from agentcore.config.local import is_local_mode

    if not is_local_mode():
        raise RuntimeError("Desktop local launcher requires AGENTCORE_ENV=local")

    import uvicorn

    from agentcore.config import settings
    from agentcore.startup_port import ensure_port_available

    if settings.host != "127.0.0.1":
        raise RuntimeError("Local API must bind IPv4 loopback")
    ensure_port_available(settings.host, settings.port)
    server = uvicorn.Server(
        uvicorn.Config(
            "agentcore.main:app",
            host=settings.host,
            port=settings.port,
            workers=1,
            reload=False,
            access_log=False,
            timeout_graceful_shutdown=settings.uvicorn_graceful_shutdown_seconds,
        )
    )

    def control() -> None:
        # Only our Electron parent's anonymous pipe can reach this channel.
        for line in sys.stdin:
            if line.strip() == "shutdown":
                break
        server.should_exit = True

    threading.Thread(target=control, daemon=True, name="local-api-owner").start()
    server.run()
    if not server.started:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
