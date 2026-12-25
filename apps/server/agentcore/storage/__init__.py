"""Workspace snapshot storage (axis-3 persistence).

``StorageProvider`` snapshots a workspace to object storage for backup, kept
versions, cross-device handoff, and download — separate from ``WorkspaceBackend``
(live files + execution). ``build_storage_provider`` returns the configured impl
(filesystem default, S3-compatible for Aliyun OSS / MinIO)."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.storage.factory import build_storage_provider
    from agentcore.storage.filesystem import FilesystemStorageProvider
    from agentcore.storage.protocol import (
        SnapshotNotFound,
        SnapshotRef,
        StorageError,
        StorageProvider,
    )

_EXPORTS: dict[str, str] = {
    "FilesystemStorageProvider": ".filesystem",
    "SnapshotNotFound": ".protocol",
    "SnapshotRef": ".protocol",
    "StorageError": ".protocol",
    "StorageProvider": ".protocol",
    "build_storage_provider": ".factory",
}

__all__ = [
    "StorageProvider",
    "StorageError",
    "SnapshotNotFound",
    "SnapshotRef",
    "FilesystemStorageProvider",
    "build_storage_provider",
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
