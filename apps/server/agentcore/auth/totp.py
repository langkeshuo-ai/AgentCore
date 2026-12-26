"""RFC 6238 TOTP (HMAC-SHA1, 30s step, 6 digits) — stdlib replacement for pyotp.

Only the surface used by admin MFA is implemented: base32 secret generation,
code generation / verification with a ±1 step window, and otpauth provisioning
URIs. Verification compares codes in constant time.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from urllib.parse import quote, urlencode

_BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
DIGITS = 6
INTERVAL = 30


def random_base32(length: int = 32) -> str:
    """Generate a base32 TOTP secret (160+ bits, no padding)."""
    if length < 32:
        raise ValueError("Secrets should be at least 160 bits")
    return "".join(secrets.choice(_BASE32_ALPHABET) for _ in range(length))


def _decode_secret(secret: str) -> bytes:
    missing_padding = len(secret) % 8
    if missing_padding:
        secret += "=" * (8 - missing_padding)
    return base64.b32decode(secret, casefold=True)


def hotp(secret: str, counter: int, *, digits: int = DIGITS) -> str:
    """RFC 4226 HOTP value for ``counter`` (HMAC-SHA1, dynamic truncation)."""
    if counter < 0:
        raise ValueError("counter must be non-negative")
    digest = hmac.new(_decode_secret(secret), counter.to_bytes(8, "big"), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = int.from_bytes(digest[offset : offset + 4], "big") & 0x7FFFFFFF
    return str(code % (10**digits)).zfill(digits)


def _timecode(for_time: float | None = None, interval: int = INTERVAL) -> int:
    return int((time.time() if for_time is None else for_time) // interval)


def generate_code(
    secret: str,
    *,
    for_time: float | None = None,
    counter_offset: int = 0,
    digits: int = DIGITS,
) -> str:
    """Current TOTP code for ``secret`` (optionally at ``for_time`` epoch seconds)."""
    return hotp(secret, _timecode(for_time) + counter_offset, digits=digits)


def verify_code(
    secret: str,
    code: str,
    *,
    for_time: float | None = None,
    valid_window: int = 1,
) -> bool:
    """Check ``code`` against the current step ± ``valid_window`` steps."""
    candidate = str(code)
    if len(candidate) != DIGITS or not candidate.isascii() or not candidate.isdigit():
        return False
    base = _timecode(for_time)
    for offset in range(-valid_window, valid_window + 1):
        expected = hotp(secret, base + offset)
        if hmac.compare_digest(candidate.encode("ascii"), expected.encode("ascii")):
            return True
    return False


def provisioning_uri(secret: str, *, name: str, issuer: str | None = None) -> str:
    """Build the ``otpauth://totp/...`` URI consumed by authenticator apps."""
    label = quote(name)
    params: dict[str, str] = {"secret": secret}
    if issuer is not None:
        label = quote(issuer) + ":" + label
        params["issuer"] = issuer
    return f"otpauth://totp/{label}?{urlencode(params).replace('+', '%20')}"
