"""The gateway dependency never bypasses product JWT, audience or CSRF rules."""

import secrets
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from agentcore.api.dependencies import AuthUser, get_user_repo
from agentcore.api.routes import magpie
from agentcore.config import settings
from agentcore.core.errors import AgentCoreError
from agentcore.llm import magpie as magpie_llm
from agentcore.middleware.csrf import CsrfMiddleware
from agentcore.security.csrf import sign_csrf_token
from agentcore.security.tokens import create_access_token


@pytest.fixture
def app(monkeypatch):
    monkeypatch.setattr(settings, "jwt_secret_key", secrets.token_urlsafe(48))
    monkeypatch.setattr(settings, "csrf_enabled", True)
    api = FastAPI()
    api.include_router(magpie.router, prefix="/v1")
    api.add_middleware(CsrfMiddleware)
    user = SimpleNamespace(user_id="fixture-user", status="active", role="user")
    api.dependency_overrides[get_user_repo] = lambda: SimpleNamespace(get_by_id=AsyncMock(return_value=user))
    status = {"backend": "magpie", "state": "unavailable", "version": None,
              "model_count": 0, "network_policy": "magpie_managed", "message": "dependency unavailable"}
    monkeypatch.setattr(magpie_llm, "magpie_connection", SimpleNamespace(status=AsyncMock(return_value=status)))

    @api.exception_handler(AgentCoreError)
    async def error_handler(_request, error):
        return JSONResponse(status_code=error.status_code, content={"error": {"code": error.code}})

    @api.post("/v1/check-write")
    async def write(user: AuthUser):
        return {"user": user.user_id}

    return api


async def test_missing_and_invalid_product_tokens_are_still_401(app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:18474") as client:
        assert (await client.get("/v1/users/me/magpie")).status_code == 401
        assert (await client.get("/v1/users/me/magpie", headers={"Authorization": "Bearer invalid"})).status_code == 401
        magpie_llm.magpie_connection.status.assert_not_awaited()


async def test_admin_audience_cannot_access_product_gateway_status(app):
    token = create_access_token("fixture-user", audience="admin")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:18474") as client:
        response = await client.get("/v1/users/me/magpie", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 403
        magpie_llm.magpie_connection.status.assert_not_awaited()


async def test_gateway_outage_is_200_dependency_state_not_logout(app):
    token = create_access_token("fixture-user", audience="product")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:18474") as client:
        response = await client.get("/v1/users/me/magpie", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 200
        assert response.json()["state"] == "unavailable"
        assert "set-cookie" not in response.headers
        assert "www-authenticate" not in response.headers


async def test_cookie_write_still_requires_real_csrf(app):
    token = create_access_token("fixture-user", audience="product")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:18474",
                                 cookies={"access_token": token}) as client:
        assert (await client.post("/v1/check-write")).status_code == 403
        response = await client.post("/v1/check-write", headers={"X-CSRF-Token": sign_csrf_token("fixture-user")})
        assert response.status_code == 200
