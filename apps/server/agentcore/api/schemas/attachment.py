"""Stored attachment display metadata schema."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class StoredAttachment(BaseModel):
    """Persisted attachment display metadata (no extracted text).

    ``workspace_path`` is set when the attachment was written into the durable
    project space (附件驻留 / 引用即驻留): a workspace-relative path under
    ``attachments/`` that the file-download API can serve. ``None`` for directory /
    conversation / document chips (nothing is written as a workspace file).
    """

    name: str
    path: str
    truncated: bool = False
    kind: Literal["file", "dir", "conversation", "document"] = "file"
    workspace_path: str | None = None
    # Live file on another registered Folder (this-turn cite). None for copies
    # under ``attachments/`` and same-desk citations.
    source_folder_id: str | None = None
    # Set only for kind="conversation": the referenced conversation's id, so the
    # stored chip can label it and (later) jump back to that conversation.
    conversation_id: str | None = None
    # Set only for kind="document": the pinned setting/note id (chip replay).
    document_id: str | None = None
    # Byte size of the stored file, surfaced for IM file chips (Stage 4 富消息).
    # None for directory / conversation chips (no single stored blob).
    size_bytes: int | None = None
    # Workspace-relative path to a generated WebP thumbnail for an image
    # attachment (Stage 4 富消息); the bubble inlines this instead of the full
    # original. None when no thumbnail was generated.
    thumb_path: str | None = None
    # True when the resident file is a binary blob. Text-like binaries may still
    # have been pre-parsed into a sibling ``*.md`` in the workspace (not stored here).
    binary: bool = False
    # Ingest unpack of a container archive. Chip opens ``archive_dir`` (folder).
    archive_status: str | None = None
    archive_dir: str | None = None

