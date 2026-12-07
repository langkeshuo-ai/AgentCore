"""Exercise the exact HTTP surface installed by the production local API."""

from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

from agentcore.api import local_surface
from agentcore.api.local_surface import install_local_surface


@pytest.fixture
def local_profile(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    profile = tmp_path / "profile"
    profile.mkdir()
    monkeypatch.setenv("AGENTCORE_LOCAL_ENV_FILE", str(profile / "local.env"))
    monkeypatch.delenv("AGENTCORE_LOCAL_RENDERER_DIR", raising=False)
    monkeypatch.setattr(
        local_surface,
        "settings",
        SimpleNamespace(port=18474, cors_origins=["http://localhost:5173"]),
    )
    return profile


def make_app():
    app = FastAPI()

    @app.get("/v1/check")
    async def check():
        return {"api": True}

    install_local_surface(app)
    return app


async def test_local_host_and_origin_are_enforced_before_routes(local_profile):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=make_app()), base_url="http://127.0.0.1:18474"
    ) as client:
        assert (await client.get("/v1/check")).status_code == 200
        assert (
            await client.get("/v1/check", headers={"host": "rebind.invalid:18474"})
        ).status_code == 400
        for origin in ("https://hostile.invalid", "null", "http://127.0.0.1:18475"):
            assert (await client.get("/v1/check", headers={"origin": origin})).status_code == 403
        for origin in ("http://127.0.0.1:18474", "http://localhost:5173"):
            assert (await client.get("/v1/check", headers={"origin": origin})).status_code == 200


async def test_static_files_never_shadow_api_or_escape_build(local_profile, tmp_path, monkeypatch):
    renderer = tmp_path / "renderer"
    renderer.mkdir()
    (renderer / "index.html").write_text("<h1>Local build</h1>", encoding="utf-8")
    (local_profile / "private.txt").write_text("not public", encoding="utf-8")
    monkeypatch.setenv("AGENTCORE_LOCAL_RENDERER_DIR", str(renderer))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=make_app()), base_url="http://127.0.0.1:18474"
    ) as client:
        assert "Local build" in (await client.get("/index.html")).text
        assert (await client.get("/v1/check")).json() == {"api": True}
        response = await client.get("/%2e%2e/profile/private.txt")
        assert response.status_code == 404
        assert "not public" not in response.text


@pytest.mark.parametrize(
    "which", ["relative", "missing", "no_index", "profile", "parent", "profile_child"]
)
def test_invalid_or_private_static_roots_fail_closed(local_profile, tmp_path, monkeypatch, which):
    no_index = tmp_path / "no-index"
    no_index.mkdir()
    child = local_profile / "renderer"
    child.mkdir()
    (local_profile / "index.html").write_text("private", encoding="utf-8")
    (child / "index.html").write_text("private", encoding="utf-8")
    (tmp_path / "index.html").write_text("parent", encoding="utf-8")
    paths = {
        "relative": Path("renderer"),
        "missing": tmp_path / "absent",
        "no_index": no_index,
        "profile": local_profile,
        "parent": tmp_path,
        "profile_child": child,
    }
    monkeypatch.setenv("AGENTCORE_LOCAL_RENDERER_DIR", str(paths[which]))
    with pytest.raises(RuntimeError, match="renderer"):
        make_app()


async def test_hosted_surface_unchanged(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "production")
    monkeypatch.setenv("AGENTCORE_LOCAL_RENDERER_DIR", "invalid-relative-path")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=make_app()), base_url="https://hosted.example"
    ) as client:
        assert (
            await client.get("/v1/check", headers={"origin": "https://app.example"})
        ).status_code == 200
        assert (await client.get("/index.html")).status_code == 404
