"""Keep security preflight independent from full HTTP application assembly."""

import os
import subprocess
import sys

import pytest


def test_security_preflight_does_not_import_application_dependencies():
    # A cold process matters: the parent's autouse fixtures load the turn runtime.
    # Reintroducing any eager app import in main must fail at the import boundary,
    # not merely when this machine happens to exceed a wall-clock budget.
    code = """
import importlib.abc
import sys

class PreflightBoundary(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        roots = ('fastapi', 'agentcore.api.routes', 'agentcore.runtime', 'agentcore.db')
        if any(fullname == root or fullname.startswith(root + '.') for root in roots):
            raise AssertionError('security preflight loaded application dependency: ' + fullname)
        return None

sys.meta_path.insert(0, PreflightBoundary())
from agentcore import main
assert callable(main._validate_production_security)
assert callable(main._validate_single_process_assumptions)
assert 'app' not in vars(main), 'preflight constructed the HTTP application'
print('PREFLIGHT_IMPORT_BOUNDARY_OK')
"""
    env = {**os.environ, "AGENTCORE_ENV": "development"}
    result = subprocess.run(
        [sys.executable, "-c", code],
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=45,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "PREFLIGHT_IMPORT_BOUNDARY_OK" in result.stdout


def test_app_entry_point_keeps_identity_routes_middleware_and_schema():
    from agentcore import main
    from agentcore.core.errors import AgentCoreError
    from agentcore.main import app

    assert main.app is app
    assert main.app is app  # Repeat access must not construct a second app.
    # Router inclusion wraps lifespan; the behavior is exercised below.
    assert app.exception_handlers[AgentCoreError] is main.agentcore_error_handler
    middleware = [item.cls.__name__ for item in app.user_middleware]
    assert middleware == [
        "CORSMiddleware",
        "JSONErrorMiddleware",
        "ClientMinVersionMiddleware",
        "AuthRateLimitMiddleware",
        "CsrfMiddleware",
        "OriginDeviceMiddleware",
        "RequestAttributionMiddleware",
    ]
    paths = {route.path for route in app.routes if hasattr(route, "path")}
    assert {"/livez", "/readyz", "/version", "/v1/conversations", "/v1/users/me/magpie"} <= paths
    schema = app.openapi()
    assert schema["info"]["title"] == "AgentCore"
    assert "/v1/conversations" in schema["paths"]


def test_app_lifespan_still_refuses_unsafe_security_configuration(monkeypatch):
    from fastapi.testclient import TestClient

    from agentcore import main

    monkeypatch.setattr(main.settings, "debug", False)
    monkeypatch.setattr(main.settings, "jwt_secret_key", "dev-secret-change-in-production")
    monkeypatch.setattr(main.settings, "allow_insecure_jwt_secret", False)
    # This must fail at real ASGI startup, before database/background services.
    with (
        pytest.raises(RuntimeError, match="JWT_SECRET_KEY"),
        TestClient(main.app),
    ):
        pytest.fail("The app accepted an insecure startup configuration")
