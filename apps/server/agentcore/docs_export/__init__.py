"""Deterministic document exporters (Markdown → Office / PDF, etc.).

Shared by built-in tools and workspace HTTP surfaces — never LLM/code_execute.
"""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentcore.docs_export.layout import (
        DOC_LAYOUTS,
        LAYOUT_OFFICIAL,
        LAYOUT_STANDARD,
        DocLayout,
        parse_layout,
    )
    from agentcore.docs_export.md_to_docx import (
        MdToDocxResult,
        collect_image_srcs,
        convert_markdown_to_docx,
        docx_path_for_markdown,
    )
    from agentcore.docs_export.md_to_pdf import (
        MdToPdfResult,
        convert_markdown_to_pdf,
        pdf_path_for_markdown,
    )
    from agentcore.docs_export.workspace_export import (
        ExportMarkdownResult,
        export_markdown_path,
        export_markdown_to_pdf_path,
    )

_EXPORTS: dict[str, str] = {
    "DOC_LAYOUTS": ".layout",
    "LAYOUT_OFFICIAL": ".layout",
    "LAYOUT_STANDARD": ".layout",
    "DocLayout": ".layout",
    "parse_layout": ".layout",
    "MdToDocxResult": ".md_to_docx",
    "collect_image_srcs": ".md_to_docx",
    "convert_markdown_to_docx": ".md_to_docx",
    "docx_path_for_markdown": ".md_to_docx",
    "MdToPdfResult": ".md_to_pdf",
    "convert_markdown_to_pdf": ".md_to_pdf",
    "pdf_path_for_markdown": ".md_to_pdf",
    "ExportMarkdownResult": ".workspace_export",
    "export_markdown_path": ".workspace_export",
    "export_markdown_to_pdf_path": ".workspace_export",
}

__all__ = [
    "DOC_LAYOUTS",
    "LAYOUT_OFFICIAL",
    "LAYOUT_STANDARD",
    "DocLayout",
    "ExportMarkdownResult",
    "MdToDocxResult",
    "MdToPdfResult",
    "collect_image_srcs",
    "convert_markdown_to_docx",
    "convert_markdown_to_pdf",
    "docx_path_for_markdown",
    "export_markdown_path",
    "export_markdown_to_pdf_path",
    "parse_layout",
    "pdf_path_for_markdown",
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
