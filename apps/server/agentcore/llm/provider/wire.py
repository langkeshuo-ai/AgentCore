"""OpenAI-compatible wire payload building and wire-level payload transforms."""

from __future__ import annotations

from dataclasses import dataclass

from agentcore.core.logging import get_logger
from agentcore.llm.errors import body_preview, is_temperature_deprecated
from agentcore.llm.provider.protocol import (
    LLMRequest,
    TokenUsage,
    normalize_thinking_blocks,
)
from agentcore.llm.provider.wire_dialect import (
    WireDialect,
    effective_reasoning_effort,
    resolve_wire_dialect,
)
from agentcore.llm.tool_arguments import coerce_openai_tool_arguments

logger = get_logger(__name__)

# Thinking models (e.g. DeepSeek V4) burn tokens on reasoning before any tool_calls;
# keep a floor so the probe is not starved by a tiny completion budget.
_PROBE_TOOLS_MAX_TOKENS = 256
_PROBE_TOOLS_RETRY = "retry_without_required"


@dataclass(frozen=True)
class WireContext:
    """Per-request provider facts the payload builder needs."""

    gateway_owned: bool
    base_url: str
    is_inference_hop: bool


def _usage_from(usage_data: dict) -> TokenUsage:
    """Wire-usage parse — both DeepSeek and OpenAI prompt-cache dialects (protocol.py)."""
    return TokenUsage.from_openai_wire(usage_data)


def _reasoning_text(obj: dict | None) -> str | None:
    """DeepSeek ``reasoning_content`` plus OpenAI-compatible aliases.

    Some relays (OpenCode Go) stream CoT on ``reasoning`` / ``reasoning_text``
    and leave ``reasoning_content`` empty. First non-empty string wins.
    """
    if not obj:
        return None
    for key in ("reasoning_content", "reasoning", "reasoning_text"):
        val = obj.get(key)
        if isinstance(val, str) and val:
            return val
    return None


class WirePayloadBuilder:
    """Build chat/completions payloads and apply wire-level payload transforms."""

    def build(
        self,
        request: LLMRequest,
        *,
        stream: bool,
        ctx: WireContext,
    ) -> dict:
        # Default wire shape is clean OpenAI Chat Completions. Dialect flags
        # (reasoning_content echo / thinking.type / omit temperature) come from
        # ``wire_dialect`` — broadcasting DeepSeek/Hy3 fields to other relays
        # triggers invalid_request on multi-turn tool loops.
        # Magpie owns translation; its opaque route IDs are not supplier names.
        dialect = (
            WireDialect()
            if ctx.gateway_owned
            else resolve_wire_dialect(request.model, base_url=ctx.base_url)
        )
        messages = []
        for msg in request.messages:
            m: dict = {"role": msg.role}
            if msg.content is not None:
                m["content"] = msg.content
            elif msg.role == "assistant" and msg.tool_calls:
                # OpenAI-compatible tool turns always carry content (possibly empty).
                m["content"] = ""
            if msg.tool_calls:
                m["tool_calls"] = [
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.function.name,
                            "arguments": coerce_openai_tool_arguments(tc.function.arguments),
                        },
                    }
                    for tc in msg.tool_calls
                ]
            if msg.tool_call_id:
                m["tool_call_id"] = msg.tool_call_id
            if dialect.echo_reasoning_content:
                if msg.reasoning_content is not None:
                    m["reasoning_content"] = msg.reasoning_content
                elif msg.role == "assistant" and msg.tool_calls:
                    # Thinking mode: assistant tool-call turns must echo
                    # reasoning_content (empty string when the model omitted it).
                    m["reasoning_content"] = ""
            if ctx.is_inference_hop:
                # Sidecar → cloud proxy: forward Anthropic echo fields the vendor
                # dialect would otherwise drop (Claude ids are not echo_reasoning).
                if msg.reasoning_content is not None:
                    m["reasoning_content"] = msg.reasoning_content
                if msg.thinking_blocks:
                    blocks = normalize_thinking_blocks(msg.thinking_blocks)
                    if blocks:
                        m["thinking_blocks"] = blocks
            messages.append(m)

        payload: dict = {
            "model": request.model,
            "messages": messages,
            "stream": stream,
        }
        # Restricted Anthropic leaves reject temperature → omit (not default).
        if not dialect.omit_temperature:
            payload["temperature"] = request.temperature
        dialect.apply_token_limit(payload, request.max_tokens)
        if request.tools:
            # Completions never stamps vendor ``defer_loading`` — the opening
            # table is byte-stable (DeepSeek prefix cache; OpenCode unconfirmed).
            payload["tools"] = request.tools
            payload["tool_choice"] = request.tool_choice
        if stream:
            payload["stream_options"] = {"include_usage": True}
        # thinking_type_switch models: send the switch explicitly. Official
        # DeepSeek treats omit as on; OpenCode Go / some relays treat omit as
        # off (no reasoning_content, reasoning_tokens=0). None and True both
        # mean on. Background one-shots (title / memory / …) must send
        # disabled or a tight max_tokens budget is eaten by reasoning and
        # the JSON body comes back empty → fallback_title = raw user input.
        if dialect.thinking_type_switch:
            if request.thinking is False:
                payload["thinking"] = {"type": "disabled"}
            else:
                payload["thinking"] = {"type": "enabled"}
                # Official V4 default effort is high. Some relays honor
                # reasoning_effort but ignore thinking.type — without it the
                # stream has no CoT (OpenCode Go dogfood 2026-08-19).
                effort = effective_reasoning_effort(
                    request.model,
                    thinking=request.thinking,
                    stored=request.reasoning_effort,
                    base_url=ctx.base_url,
                )
                if effort:
                    payload["reasoning_effort"] = effort
        return payload

    def enforce_declared_tool_surface(
        self,
        payload: dict,
        *,
        uses_platform_pool: bool,
        api_key: str,
        base_url: str,
    ) -> None:
        """Fail locally when this pool member declared a cap the assembled tools exceed."""
        tools = payload.get("tools")
        if not isinstance(tools, list) or not tools:
            return
        if not uses_platform_pool:
            return
        from agentcore.llm.tool_surface import enforce_platform_member_tool_surface

        enforce_platform_member_tool_surface(tools, api_key=api_key, base_url=base_url)

    def try_omit_temperature_once(
        self,
        payload: dict,
        status_code: int,
        body: bytes | None,
        *,
        gateway_owned: bool,
        provider_name: str,
        stream: bool,
        log: object | None = None,
    ) -> bool:
        """Strip ``temperature`` and signal one retry when upstream rejects it.

        Only fires for HTTP 400 bodies already classified by
        :func:`is_temperature_deprecated`, and only while the payload still
        carries ``temperature`` — so at most one extra request. Other 4xx stay
        on the normal raise path.
        """
        if gateway_owned or status_code != 400 or "temperature" not in payload:
            return False
        if not is_temperature_deprecated(body):
            return False
        del payload["temperature"]
        (log or logger).info(  # type: ignore[union-attr]
            "llm.temperature_omitted_retry",
            provider=provider_name,
            model=payload.get("model"),
            stream=stream,
            body_preview=body_preview(body),
        )
        return True
