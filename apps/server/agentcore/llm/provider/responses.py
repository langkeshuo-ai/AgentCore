"""OpenAI Responses API leaf — ``POST /responses``.

Used for ``vendor_id=openai`` chat turns (any ``base_url``) and OpenCode Zen/Go
``gpt-`` / ``grok-`` / ``muse-*`` ids. Same credentials as the chat/completions
sibling. Sidecar still speaks Completions to the inference proxy; this leaf
runs on the cloud hop after ``LLMRequest`` is rebuilt.
"""

from __future__ import annotations

import json

from agentcore.core.errors import LLMError
from agentcore.core.logging import get_logger
from agentcore.llm.errors import body_preview, magpie_inference_error
from agentcore.llm.provider.native_leaf import NativeLeafBase
from agentcore.llm.provider.openai_responses import (
    RESPONSES_PATH,
    ParsedUnaryResponse,
    ResponsesSseAssembler,
    build_responses_payload,
    parse_unary_response,
    usage_from_responses,
)
from agentcore.llm.provider.protocol import LLMRequest, TokenUsage

logger = get_logger(__name__)


class OpenAIResponsesProvider(NativeLeafBase):
    """``POST /responses`` leaf. Same credentials as the chat/completions sibling."""

    _logger = logger
    path = RESPONSES_PATH
    sse_assembler = ResponsesSseAssembler
    _allow_local_magpie = True

    def _check_vendor_status(self, status_code: int, body: bytes | None) -> None:
        if self._name == "magpie" and status_code >= 300:
            raise magpie_inference_error(status=status_code, body=body)

    def _build_payload(self, request: LLMRequest, *, stream: bool) -> dict:
        return build_responses_payload(
            request,
            stream=stream,
            base_url=self._base_url,
            vendor_id=self._vendor_id,
            gateway_owned=self._gateway_owned,
        )

    def _parse_unary(self, data: dict) -> ParsedUnaryResponse:
        return parse_unary_response(data)

    def _usage_from(self, usage_raw: dict | None) -> TokenUsage:
        return usage_from_responses(usage_raw)

    def _check_error_payload(self, data: dict) -> None:
        if not data.get("error"):
            return
        raw = json.dumps(data, ensure_ascii=False)
        if self._name == "magpie":
            raise magpie_inference_error(error=data["error"], body=raw)
        detail = data["error"]
        if isinstance(detail, dict):
            detail = detail.get("message") or json.dumps(detail, ensure_ascii=False)
        raise LLMError(
            f"{self._display_name}: {str(detail)[:300]}",
            upstream_status=502,
            upstream_body_preview=body_preview(raw),
        )

    def _raise_for_stream_failure(self, assembler: ResponsesSseAssembler) -> None:
        if not assembler.failed_message:
            return
        if self._name == "magpie":
            raise magpie_inference_error(
                error=assembler.failed_error or {"message": assembler.failed_message}
            )
        raise LLMError(assembler.failed_message)

    def _probe_payload(self, model: str) -> dict:
        return {
            "model": model,
            "input": "ping",
            "max_output_tokens": 16,
            "store": False,
            "stream": False,
        }

    def _probe_tools_payload(self, model: str) -> dict:
        return {
            "model": model,
            "input": "ping",
            "max_output_tokens": 256,
            "store": False,
            "stream": False,
            "tools": [
                {
                    "type": "function",
                    "name": "noop",
                    "description": "probe",
                    "parameters": {"type": "object", "properties": {}},
                    "strict": False,
                }
            ],
        }
