"""Lightweight constants shared by conversation log export and its API schemas."""

MAX_CHUNK_CHARS = 100_000

FOCUS_DIALOGUE = "dialogue"
FOCUS_PROCESS = "process"
FOCUS_VALUES = frozenset({FOCUS_DIALOGUE, FOCUS_PROCESS})
DEFAULT_FOCUS = FOCUS_DIALOGUE
