"""Raster image extensions / MIME — conversation attachments and ``read``.

Single set so workspace files and uploads agree on what is a pixel image
(not SVG markup, not Office).
"""

from __future__ import annotations

from agentcore.workspace.attachment_parse import extension_of

IMAGE_EXTENSIONS = frozenset({
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".bmp",
    ".avif",
    ".heic",
    ".heif",
})

IMAGE_MIMES = frozenset({
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/gif",
    "image/webp",
    "image/bmp",
    "image/avif",
    "image/x-ms-bmp",
    "image/heic",
    "image/heif",
})

IMAGE_MIME_EXCLUDE = frozenset({
    "image/svg+xml",
})


def is_raster_image_path(path: str) -> bool:
    """True when ``path`` is a known raster / camera image by extension."""
    return extension_of(path) in IMAGE_EXTENSIONS
