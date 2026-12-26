"""RFC 6238 TOTP stdlib implementation — vectors, window, padding, URI."""

from __future__ import annotations

import base64
import hmac

import pytest

from agentcore.auth import totp

# RFC 6238 Appendix B (SHA1) secret: ASCII "12345678901234567890".
_RFC_SECRET = base64.b32encode(b"12345678901234567890").decode("ascii").rstrip("=")


@pytest.mark.parametrize(
    ("timestamp", "expected"),
    [
        (59, "94287082"),
        (1111111109, "07081804"),
        (1111111111, "14050471"),
        (1234567890, "89005924"),
        (2000000000, "69279037"),
        (20000000000, "65353130"),
    ],
)
def test_rfc6238_sha1_vectors(timestamp: int, expected: str) -> None:
    assert totp.hotp(_RFC_SECRET, timestamp // 30, digits=8) == expected
    assert totp.generate_code(_RFC_SECRET, for_time=timestamp, digits=8) == expected


def test_generate_code_matches_rfc_hotp_for_six_digits() -> None:
    assert totp.generate_code(_RFC_SECRET, for_time=59) == "287082"
    assert totp.generate_code(_RFC_SECRET, for_time=59) == totp.hotp(_RFC_SECRET, 1)


def test_verify_accepts_current_and_adjacent_steps_only() -> None:
    now = 1_700_000_000.0
    secret = totp.random_base32()
    current = totp.generate_code(secret, for_time=now)
    assert totp.verify_code(secret, current, for_time=now) is True
    assert (
        totp.verify_code(secret, totp.generate_code(secret, for_time=now - 30), for_time=now)
        is True
    )
    assert (
        totp.verify_code(secret, totp.generate_code(secret, for_time=now + 30), for_time=now)
        is True
    )
    assert (
        totp.verify_code(secret, totp.generate_code(secret, for_time=now - 60), for_time=now)
        is False
    )
    assert (
        totp.verify_code(secret, totp.generate_code(secret, for_time=now + 60), for_time=now)
        is False
    )
    assert totp.verify_code(secret, current, for_time=now, valid_window=0) is True
    assert (
        totp.verify_code(
            secret,
            totp.generate_code(secret, for_time=now + 30),
            for_time=now,
            valid_window=0,
        )
        is False
    )


def test_verify_rejects_malformed_codes() -> None:
    secret = totp.random_base32()
    now = 1_700_000_000.0
    assert totp.verify_code(secret, "abcdef", for_time=now) is False
    assert totp.verify_code(secret, "12345", for_time=now) is False
    assert totp.verify_code(secret, "1234567", for_time=now) is False
    assert totp.verify_code(secret, "", for_time=now) is False
    assert totp.verify_code(secret, "١٢٣٤٥٦", for_time=now) is False


def test_base32_secret_without_padding_decodes() -> None:
    # 10-char secret (50 bits) is not a multiple of 8 → padding is added internally.
    secret = "MFRGGZDFMY"
    code = totp.generate_code(secret, for_time=1_700_000_000.0)
    assert len(code) == 6 and code.isdigit()
    assert totp.verify_code(secret, code, for_time=1_700_000_000.0) is True
    # Lowercase secrets are accepted (casefold), matching authenticator apps.
    assert totp.verify_code(secret.lower(), code, for_time=1_700_000_000.0) is True


def test_random_base32_shape_and_entropy() -> None:
    secret = totp.random_base32()
    assert len(secret) == 32
    assert set(secret) <= set("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    assert totp.random_base32() != secret
    with pytest.raises(ValueError):
        totp.random_base32(16)


def test_provisioning_uri_matches_otpauth_format() -> None:
    uri = totp.provisioning_uri("JBSWY3DPEHPK3PXP", name="admin user", issuer="AgentCore")
    assert uri == (
        "otpauth://totp/AgentCore:admin%20user?secret=JBSWY3DPEHPK3PXP&issuer=AgentCore"
    )
    assert totp.provisioning_uri("JBSWY3DPEHPK3PXP", name="admin") == (
        "otpauth://totp/admin?secret=JBSWY3DPEHPK3PXP"
    )


def test_verify_uses_constant_time_compare(monkeypatch) -> None:
    calls: list[tuple[bytes, bytes]] = []
    real = hmac.compare_digest

    def spy(a: bytes, b: bytes) -> bool:
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(totp.hmac, "compare_digest", spy)
    secret = totp.random_base32()
    code = totp.generate_code(secret, for_time=1_700_000_000.0)
    assert totp.verify_code(secret, code, for_time=1_700_000_000.0) is True
    assert calls
