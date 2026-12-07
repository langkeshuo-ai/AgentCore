"""Decrypt a stored search API key. Plaintext never leaves this module's callers."""

from agentcore.config import settings
from agentcore.core.logging import get_logger
from agentcore.security.keys import KeyEncryptor

logger = get_logger(__name__)


def search_encryptor() -> KeyEncryptor | None:
    if not settings.encryption_key:
        return None
    try:
        return KeyEncryptor(settings.encryption_key)
    except ValueError:
        logger.error("search.key_malformed")
        return None
