"""Exercise startup warnings with the real logger, not the LogSpy test double."""

import os
import subprocess
import sys

import pytest


@pytest.mark.parametrize("csrf_enabled", [True, False])
def test_non_debug_loopback_warnings_use_real_structured_logger(csrf_enabled):
    code = f"""
from agentcore import main
from agentcore.core.logging import setup_logging
s = main.settings
s.debug = False
s.jwt_secret_key = "fixture-startup-jwt-" * 4
s.allow_insecure_jwt_secret = False
s.encryption_key = "a" * 64
s.registration_open = False
s.cookie_secure = False
s.cookie_samesite = "lax"
s.csrf_enabled = {csrf_enabled!r}
s.cors_allow_origins = "http://127.0.0.1:18474"
s.code_execute_cloud_enabled = False
setup_logging(file_sink=False)
main._validate_production_security()
print("STARTUP_SECURITY_VALIDATED")
"""
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in {"WEB_CONCURRENCY", "UVICORN_WORKERS", "AGENTCORE_API_WORKERS"}
    }
    result = subprocess.run(
        [sys.executable, "-c", code],
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=45,
    )
    assert result.returncode == 0, result.stderr
    assert "security.cookie_insecure" in result.stdout
    assert ("security.csrf_disabled" in result.stdout) is (not csrf_enabled)
    assert "STARTUP_SECURITY_VALIDATED" in result.stdout
