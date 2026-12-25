"""Composer model override snapshot schema (shared by conversations and catalog)."""

from __future__ import annotations

from pydantic import BaseModel, Field

from agentcore.api.schemas.llm_model_profiles import ModelProfileSlot


class ConversationModelOverride(BaseModel):
    """A complete composer snapshot: this conversation, or the account last-used.

    Null on the conversation row = this chat never pinned a brain (follow the
    assembly). Null ``reasoning_effort`` / ``context_budget`` / ``worker`` inside
    a snapshot = vendor default / model window / follow main — not assembly.
    """

    main: ModelProfileSlot
    worker: ModelProfileSlot | None = None
    reasoning_effort: str | None = None
    context_budget: int | None = Field(
        default=None,
        description=(
            "Shorter context ceiling in tokens (128000 / 256000 / 512000). "
            "Null = the main model's own window."
        ),
    )


