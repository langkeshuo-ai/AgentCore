"""Mutation checks for direct suppliers and local UI; never mutate the live tree.

Run with apps/server/.venv/Scripts/python.exe scripts/validate_local_direct_mutations.py.
Every mutant must fail its named regression by assertion, not collection error.
Snapshots and failing logs are retained for reproduction. No live inference is used.
"""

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
SERVER = ROOT / "apps/server"
DESKTOP = ROOT / "apps/desktop"
OUT = ROOT.parent / "magpie-validation-20261206/direct-mutations"
BACKEND = [
    (
        "direct-strict-policy",
        "agentcore/llm/magpie.py",
        'if local_network_policy() != "magpie_managed":\n                raise',
        "if False:\n                raise",
        "tests/test_local_direct_runtime.py",
        "test_strict_or_unknown_policy_blocks_direct_even_loopback",
    ),
    (
        "native-provider-identity",
        "agentcore/llm/provider/dispatch.py",
        '"provider_id": self._provider_id,',
        '"provider_id": None,',
        "tests/test_local_direct_runtime.py",
        "test_direct_vendor_dispatch_and_clone_keep_provider_id",
    ),
    (
        "opaque-uuid-routing",
        "agentcore/llm/provider/router.py",
        "            # A bare model, including UUID/... and vendor-like prefixes, is opaque.\n"
        "            return self._default, model",
        '            prefix, _, rest = model.partition("/")\n'
        "            return self._providers.get(prefix, self._default), rest or model",
        "tests/test_local_direct_routes.py",
        "test_opaque_magpie_id_cannot_be_interpreted_as_registered_supplier",
    ),
    (
        "missing-explicit-origin",
        "agentcore/llm/provider/router.py",
        '                    raise ValidationError("所选模型来源未就绪，禁止切换到默认服务商。")',
        "                    return self._default, parsed.model",
        "tests/test_local_direct_debate.py",
        "test_deleted_explicit_debate_provider_never_uses_default",
    ),
    (
        "debate-origin-dispatch",
        "agentcore/runtime/debate/models.py",
        "creds = await resolve_selection_credentials(session, user_id, selection)",
        "creds = await resolve_selection_credentials(session, user_id, "
        'ModelSelection(ident.model, "magpie"))',
        "tests/test_local_direct_debate.py",
        "test_delegate_and_debate_extras_route_exact_origin",
    ),
    (
        "fallback-main-identity",
        "agentcore/llm/model_selection.py",
        "main_origin=origin,",
        "main_origin=None,",
        "tests/test_local_direct_identity.py",
        "test_credential_fallback_keeps_explicit_main_identity",
    ),
    (
        "same-name-profile-knobs",
        "agentcore/api/routes/inference/proxy.py",
        "if selected_origin is not None and (",
        "if False and (",
        "tests/test_local_direct_identity.py",
        "test_proxy_profile_knobs_require_exact_model_identity",
    ),
]
FRONTEND = [
    (
        "local-composer-switch",
        "src/renderer/components/chat/message-input/TurnComposer.tsx",
        "const delegateChip = local ? null : (",
        "const delegateChip = (",
        "src/renderer/components/chat/message-input/__tests__/TurnComposer.test.tsx",
        "local composer removes orchestration",
    ),
    (
        "local-im-startup",
        "src/renderer/components/layout/AppShell.tsx",
        "if (!local) startRealtime();",
        "startRealtime();",
        "src/renderer/components/layout/__tests__/AppShell.narrow.test.tsx",
        "does not start IM in a local build",
    ),
    (
        "automatic-paid-probe",
        "src/renderer/pages/more/ProviderSettings.tsx",
        "if (!local) void runTest(view.id);",
        "void runTest(view.id);",
        "src/renderer/pages/more/__tests__/MagpieSettings.test.tsx",
        "saves a local supplier without automatically running a paid probe",
    ),
]


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    snapshot = Path(tempfile.mkdtemp(prefix="agentcore-direct-mutations-"))
    backend = snapshot / "server"
    backend.mkdir()
    shutil.copytree(
        SERVER / "agentcore",
        backend / "agentcore",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".env*"),
    )
    shutil.copy2(SERVER / "pyproject.toml", backend / "pyproject.toml")
    (backend / "tests").mkdir()
    for name in {"conftest.py", *(Path(c[4]).name for c in BACKEND)}:
        shutil.copy2(SERVER / "tests" / name, backend / "tests" / name)
    desktop = snapshot / "desktop"
    desktop.mkdir()
    shutil.copytree(DESKTOP / "src", desktop / "src")
    shutil.copy2(DESKTOP / "tsconfig.json", desktop / "tsconfig.json")
    shutil.copy2(DESKTOP / "package.json", desktop / "package.json")
    config = (DESKTOP / "vitest.config.ts").read_text(encoding="utf-8")
    config = config.replace(
        '"../server/agentcore/llm/byok_provider_presets.json"',
        json.dumps(str(SERVER / "agentcore/llm/byok_provider_presets.json")),
    )
    (desktop / "vitest.config.ts").write_text(config, encoding="utf-8")
    subprocess.run(
        [
            "node",
            "-e",
            "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
            str(DESKTOP / "node_modules"),
            str(desktop / "node_modules"),
        ],
        check=True,
    )
    environment = {
        **os.environ,
        "PYTHONPATH": str(backend),
        "PYTHONDONTWRITEBYTECODE": "1",
        "AGENTCORE_ENV": "development",
    }
    # Match pytest's snapshot cwd, not the live checkout's editable-install path.
    import_probe = "\n".join(
        [
            "import importlib, pathlib",
            "root = pathlib.Path.cwd().resolve()",
            "names = "
            + repr(
                [
                    "agentcore.llm.magpie",
                    "agentcore.llm.provider.dispatch",
                    "agentcore.llm.provider.router",
                    "agentcore.runtime.debate.models",
                    "agentcore.llm.model_selection",
                    "agentcore.api.routes.inference.proxy",
                ]
            ),
            "paths = [pathlib.Path(importlib.import_module(n).__file__).resolve() for n in names]",
            "assert all(p.is_relative_to(root) for p in paths), paths",
            "print('SNAPSHOT_IMPORTS_OK modules=' + str(len(paths)))",
        ]
    )
    probe = subprocess.run(
        [sys.executable, "-c", import_probe],
        cwd=backend,
        env=environment,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=60,
    )
    (OUT / "import-isolation.log").write_text(
        probe.stdout + probe.stderr + f"\nEXIT_CODE={probe.returncode}\n",
        encoding="utf-8",
    )
    if probe.returncode:
        return probe.returncode
    print(probe.stdout.strip(), flush=True)
    results = []

    def run(label, kind, selected):
        command = (
            [sys.executable, "-m", "pytest", *selected, "-q", "--tb=short"]
            if kind == "backend"
            else [
                "node",
                str(DESKTOP / "node_modules/vitest/vitest.mjs"),
                "run",
                *selected,
                "--reporter=verbose",
            ]
        )
        completed = subprocess.run(
            command,
            cwd=backend if kind == "backend" else desktop,
            env=environment,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
        )
        output = completed.stdout + completed.stderr
        (OUT / f"{label}.log").write_text(
            output + f"\nEXIT_CODE={completed.returncode}\n", encoding="utf-8"
        )
        return completed.returncode, output, command

    for kind, cases, root in [("backend", BACKEND, backend), ("frontend", FRONTEND, desktop)]:
        files = sorted({c[4] for c in cases})
        code, _, _ = run(f"{kind}-baseline", kind, files)
        print(f"{kind} baseline exit={code}", flush=True)
        if code:
            return code
        for name, relative, old, new, file, test in cases:
            target = root / relative
            live = (SERVER if kind == "backend" else DESKTOP) / relative
            original = target.read_bytes()
            live_hash = digest(live.read_bytes())
            if original.count(old.encode()) != 1:
                raise AssertionError(f"Ambiguous mutation: {name}")
            mutated = original.replace(old.encode(), new.encode(), 1)
            (OUT / f"{name}.diff").write_text(
                "".join(
                    difflib.unified_diff(
                        original.decode().splitlines(True),
                        mutated.decode().splitlines(True),
                        fromfile=relative,
                        tofile=relative + ".mutant",
                    )
                ),
                encoding="utf-8",
            )
            try:
                target.write_bytes(mutated)
                assert target.read_bytes() == mutated
                code, output, command = run(
                    name, kind, [file, "-k" if kind == "backend" else "-t", test]
                )
                killed = (
                    code == 1
                    and test in output
                    and " failed" in output
                    and "ERROR collecting" not in output
                )
                results.append(
                    {
                        "case": name,
                        "killed": killed,
                        "exit_code": code,
                        "command": command,
                        "original_sha256": digest(original),
                        "mutant_sha256": digest(mutated),
                    }
                )
                print(f"{name}: {'KILLED' if killed else 'NOT_KILLED'} exit={code}", flush=True)
            finally:
                target.write_bytes(original)
                assert digest(live.read_bytes()) == live_hash, (
                    "Live source changed during isolated mutation"
                )
            if not killed:
                return 1
        code, _, _ = run(f"{kind}-restored", kind, files)
        print(f"{kind} restored exit={code}", flush=True)
        if code:
            return code
    report = {
        "passed": len(results) == len(BACKEND) + len(FRONTEND),
        "live_tree_mutated": False,
        "snapshot": str(snapshot),
        "cases": results,
    }
    (OUT / "results.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"DIRECT_MUTATIONS_KILLED={sum(r['killed'] for r in results)}/{len(results)}", flush=True)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
