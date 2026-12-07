"""Kill gateway and local-startup regressions in a disposable source snapshot."""

from __future__ import annotations

import difflib
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "apps" / "server"
OUT = ROOT.parent / "magpie-validation-20261206"
CASES = [
    (
        "strict-policy",
        "agentcore/llm/magpie.py",
        'if local_network_policy() != "magpie_managed":',
        "if False:  # MUTATION: ignore strict policy",
        "tests/test_magpie_connection.py",
        "test_strict_local_blocks_before_any_request",
    ),
    (
        "opaque-model",
        "agentcore/llm/magpie.py",
        "default_model=selected,",
        'default_model=selected.rsplit("/", 1)[-1],',
        "tests/test_magpie_connection.py",
        "test_identity_then_catalog_and_opaque_credentials",
    ),
    (
        "chat-catalog-scope",
        "agentcore/llm/magpie.py",
        'data = await self._json(origin, "/v1/models")',
        'data = await self._json(origin, "/v1/models?kind=all")',
        "tests/test_magpie_connection.py",
        "test_chat_catalog_does_not_request_unrelated_model_kinds",
    ),
    (
        "chat-kind-marker",
        "agentcore/llm/magpie.py",
        'kind = row.get("kind", "chat")',
        'kind = row.get("kind", row.get("type", "chat"))',
        "tests/test_magpie_connection.py",
        "test_identity_then_catalog_and_opaque_credentials",
    ),
    (
        "vendor-fallback",
        "agentcore/llm/factory.py",
        "return ProviderRouter(default=default, providers={})",
        "return ProviderRouter(default=default, providers=_vendor_extras())",
        "tests/test_magpie_egress.py",
        "test_factory_sends_opaque_id_only_to_magpie_chat_wire",
    ),
    (
        "local-hop-contract",
        "agentcore/llm/provider/openai_compatible.py",
        'self._gateway_owned = name == "magpie" or is_local_mode()',
        'self._gateway_owned = name == "magpie"',
        "tests/test_magpie_protocol_boundary.py",
        "test_opaque_gateway_ids_do_not_select_vendor_payloads",
    ),
    (
        "local-hop-replay",
        "agentcore/llm/provider/openai_compatible.py",
        "if self._gateway_owned:\n            return False",
        'if self._name == "magpie":\n            return False',
        "tests/test_magpie_streaming.py",
        "test_unknown_transport_outcome_is_not_replayed",
    ),
    (
        "temperature-replay",
        "agentcore/llm/provider/openai_compatible.py",
        'if self._gateway_owned or status_code != 400 or "temperature" not in payload:',
        'if status_code != 400 or "temperature" not in payload:',
        "tests/test_magpie_streaming.py",
        "test_temperature_rejection_is_not_replayed",
    ),
    (
        "anthropic-egress",
        "agentcore/llm/provider/anthropic.py",
        "if is_local_mode():",
        "if False:  # MUTATION: bypass local native protocol guard",
        "tests/test_magpie_protocol_boundary.py",
        "test_native_protocol_constructors_fail_before_http_client",
    ),
    (
        "responses-egress",
        "agentcore/llm/provider/responses.py",
        "if is_local_mode():",
        "if False:  # MUTATION: bypass local native protocol guard",
        "tests/test_magpie_protocol_boundary.py",
        "test_native_protocol_constructors_fail_before_http_client",
    ),
    (
        "startup-logger",
        "agentcore/main.py",
        "logger = get_logger(__name__)",
        'logger = __import__("logging").getLogger(__name__)',
        "tests/test_local_startup_logging.py",
        "test_non_debug_loopback_warnings_use_real_structured_logger",
    ),
    (
        "model-id-length",
        "agentcore/api/schemas/llm_model_profiles.py",
        "model: str = Field(max_length=2048)",
        "model: str = Field(max_length=200)",
        "tests/test_magpie_model_id_length.py",
        "test_full_magpie_id_fits_profile_api_and_both_database_slots",
    ),
]


def main() -> int:
    OUT.mkdir(exist_ok=True)
    snapshot = (
        Path(tempfile.mkdtemp(prefix="agentcore_magpie_mutations_")) / "source" / "apps" / "server"
    )
    snapshot.mkdir(parents=True)
    shutil.copytree(
        SERVER / "agentcore",
        snapshot / "agentcore",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".env*"),
    )
    shutil.copy2(SERVER / "pyproject.toml", snapshot / "pyproject.toml")
    (snapshot / "tests").mkdir()
    for name in {"conftest.py", *(Path(case[4]).name for case in CASES)}:
        shutil.copy2(SERVER / "tests" / name, snapshot / "tests" / name)
    environment = {
        **os.environ,
        "PYTHONPATH": str(snapshot),
        "PYTHONDONTWRITEBYTECODE": "1",
        "AGENTCORE_ENV": "development",
    }

    def run(label, selected):
        command = [sys.executable, "-m", "pytest", *selected, "-q", "--tb=short"]
        completed = subprocess.run(
            command,
            cwd=snapshot,
            env=environment,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
        output = completed.stdout + completed.stderr
        (OUT / f"mutation-{label}.log").write_text(
            output + f"\nEXIT_CODE={completed.returncode}\n", encoding="utf-8"
        )
        return completed.returncode, output, command

    tests = sorted({case[4] for case in CASES})
    code, _, _ = run("baseline", tests)
    print(f"isolated baseline: pytest exit={code}", flush=True)
    if code != 0:
        return code
    results = []
    for name, relative, old, new, test_file, test_name in CASES:
        target = snapshot / relative
        original = target.read_bytes()
        before = old.encode()
        assert original.count(before) == 1, f"Ambiguous mutation: {name}"
        mutated = original.replace(before, new.encode(), 1)
        diff = "".join(
            difflib.unified_diff(
                original.decode().splitlines(True),
                mutated.decode().splitlines(True),
                fromfile=relative,
                tofile=relative + ".mutant",
            )
        )
        (OUT / f"mutation-{name}.diff").write_text(diff, encoding="utf-8")
        target.write_bytes(mutated)
        assert target.read_bytes() == mutated
        try:
            code, output, command = run(name, [test_file, "-k", test_name])
            killed = (
                code == 1
                and " failed" in output
                and test_name in output
                and "ERROR collecting" not in output
            )
            results.append(
                {
                    "case": name,
                    "killed": killed,
                    "exit_code": code,
                    "command": command,
                    "test": test_name,
                    "original_sha256": hashlib.sha256(original).hexdigest(),
                    "mutant_sha256": hashlib.sha256(mutated).hexdigest(),
                }
            )
            print(f"{name}: {'KILLED' if killed else 'NOT_KILLED'}; pytest exit={code}", flush=True)
        finally:
            target.write_bytes(original)
            assert target.read_bytes() == original
        if not killed:
            break
    restored, _, _ = run("restored", tests)
    success = (
        restored == 0 and len(results) == len(CASES) and all(item["killed"] for item in results)
    )
    report = {
        "isolated_snapshot": str(snapshot),
        "live_tree_mutated": False,
        "cases": results,
        "restored_exit_code": restored,
        "passed": success,
    }
    (OUT / "mutations.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(
        f"MAGPIE_MUTATIONS={'PASS' if success else 'FAIL'} "
        f"({sum(item['killed'] for item in results)}/{len(CASES)}); restored exit={restored}"
    )
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())
