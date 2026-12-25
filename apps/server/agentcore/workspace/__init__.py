"""Workspace backends — the file + execution seam for tools.

``WorkspaceBackend`` is the abstraction every filesystem / code-execution tool
talks to. Two implementations plug into the same seam without touching the engine
or tools: ``ServerWorkspace`` (cloud mode, files + execution on the server) and
``LocalWorkspace`` (local mode, every op routed over a ``WorkspaceChannel`` to the
user's desktop). The channel is the generalized form of the approval mechanism.
"""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.workspace.channel import WorkspaceChannel, WorkspaceOp
    from agentcore.workspace.local import LocalWorkspace
    from agentcore.workspace.protocol import (
        AmbiguousMatch,
        DirEntry,
        GrepHit,
        GrepQuery,
        GrepResult,
        NoMatch,
        NotADirectory,
        NotAFile,
        NotUTF8,
        OutsideWorkspace,
        PathNotFound,
        ReplaceOutcome,
        WorkspaceBackend,
        WorkspaceError,
        WorkspaceIOError,
        WorkspaceLivenessTimeout,
        WorkspacePresenceDisconnected,
        WorkspaceReconnect,
    )
    from agentcore.workspace.server import ServerWorkspace

_EXPORTS: dict[str, str] = {
    "WorkspaceChannel": ".channel",
    "WorkspaceOp": ".channel",
    "LocalWorkspace": ".local",
    "AmbiguousMatch": ".protocol",
    "DirEntry": ".protocol",
    "GrepHit": ".protocol",
    "GrepQuery": ".protocol",
    "GrepResult": ".protocol",
    "NoMatch": ".protocol",
    "NotADirectory": ".protocol",
    "NotAFile": ".protocol",
    "NotUTF8": ".protocol",
    "OutsideWorkspace": ".protocol",
    "PathNotFound": ".protocol",
    "ReplaceOutcome": ".protocol",
    "WorkspaceBackend": ".protocol",
    "WorkspaceError": ".protocol",
    "WorkspaceIOError": ".protocol",
    "WorkspaceLivenessTimeout": ".protocol",
    "WorkspacePresenceDisconnected": ".protocol",
    "WorkspaceReconnect": ".protocol",
    "ServerWorkspace": ".server",
}

__all__ = [
    "WorkspaceBackend",
    "ServerWorkspace",
    "LocalWorkspace",
    "WorkspaceChannel",
    "WorkspaceOp",
    "WorkspaceError",
    "OutsideWorkspace",
    "PathNotFound",
    "NotAFile",
    "NotADirectory",
    "NotUTF8",
    "NoMatch",
    "AmbiguousMatch",
    "WorkspaceIOError",
    "WorkspaceLivenessTimeout",
    "WorkspacePresenceDisconnected",
    "WorkspaceReconnect",
    "DirEntry",
    "GrepHit",
    "GrepQuery",
    "GrepResult",
    "ReplaceOutcome",
]


def __getattr__(name: str) -> Any:
    module_name = _EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module = import_module(module_name, __name__)
    value = getattr(module, name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
