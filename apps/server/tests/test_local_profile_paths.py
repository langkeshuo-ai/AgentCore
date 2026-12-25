"""The local profile never falls back to a hosted dotenv."""

import pytest

from agentcore.config.local import is_local_mode, local_network_policy
from agentcore.config.paths import resolve_env_file


def test_missing_local_profile_fails_even_with_hosted_dotenv(tmp_path, monkeypatch):
    (tmp_path / ".env").write_text("HOST=example.invalid\n", encoding="utf-8")
    monkeypatch.delenv("AGENTCORE_LOCAL_ENV_FILE", raising=False)
    with pytest.raises(RuntimeError, match="fallback is forbidden"):
        resolve_env_file("local", server_dir=tmp_path)


@pytest.mark.parametrize("name", ["relative.env", "missing.env"])
def test_explicit_invalid_local_file_never_falls_back(name, tmp_path, monkeypatch):
    value = name if name == "relative.env" else str(tmp_path / name)
    monkeypatch.setenv("AGENTCORE_LOCAL_ENV_FILE", value)
    with pytest.raises(RuntimeError, match="existing absolute file"):
        resolve_env_file("local", server_dir=tmp_path)


def test_only_explicit_local_profile_and_hosted_selection_unchanged(tmp_path, monkeypatch):
    local = tmp_path / "local.env"
    local.write_text("HOST=127.0.0.1\n", encoding="utf-8")
    monkeypatch.setenv("AGENTCORE_LOCAL_ENV_FILE", str(local))
    assert resolve_env_file("local", server_dir=tmp_path) == local
    assert resolve_env_file("production", server_dir=tmp_path) == tmp_path / ".env"
    production = tmp_path / ".env.production"
    production.touch()
    assert resolve_env_file("production", server_dir=tmp_path) == production


def test_local_mode_and_unknown_policy_fail_closed(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "invalid")
    assert is_local_mode()
    assert local_network_policy() == "strict_local"
    monkeypatch.setenv("AGENTCORE_ENV", "development")
    assert not is_local_mode()
