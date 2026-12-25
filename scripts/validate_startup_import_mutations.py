"""Validate startup fixes without modifying the working tree.
Run: apps/server/.venv/Scripts/python.exe scripts/validate_startup_import_mutations.py
Requires the existing server environment; uses only owned temporary main overlays.
"""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "apps/server"
MAIN = SERVER / "agentcore/main.py"
TESTS = SERVER / "tests"
EVIDENCE = ROOT.parent / "magpie-validation-20261206/startup-investigation"


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    source = MAIN.read_text(encoding="utf-8")
    watched = [
        MAIN,
        TESTS / "test_local_startup_logging.py",
        TESTS / "test_startup_import_boundary.py",
    ]
    before = {str(p): digest(p) for p in watched}
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    output = EVIDENCE / f"mutations-{stamp}"
    output.mkdir(parents=True, exist_ok=False)
    records: list[dict] = []
    boundary = (
        "test_startup_import_boundary.py",
        "test_security_preflight_does_not_import_application_dependencies",
        [],
    )
    logging_cases = [
        (
            "test_local_startup_logging.py",
            "test_non_debug_loopback_warnings_use_real_structured_logger",
            [value],
        )
        for value in (True, False)
    ]

    with tempfile.TemporaryDirectory(prefix="agentcore-startup-mutations-") as temporary:
        scratch = Path(temporary)

        def run(label: str, text: str, cases: list[tuple]) -> list[dict]:
            folder = scratch / label
            folder.mkdir()
            target = folder / "main.py"
            target.write_text(text, encoding="utf-8")
            # The original tests run unchanged, including their cold subprocesses.
            # Only main's import location changes; all dependencies remain real.
            hook = f"""import importlib.abc, importlib.util, os, sys
class MainOverlay(importlib.abc.MetaPathFinder):
 def find_spec(self, fullname, path=None, target=None):
  if fullname == 'agentcore.main':
   with open(os.environ['STARTUP_OVERLAY_PROOF'], 'w', encoding='utf-8') as proof:
    proof.write({str(target)!r})
   return importlib.util.spec_from_file_location(fullname, {str(target)!r})
sys.meta_path.insert(0, MainOverlay())
"""
            (folder / "sitecustomize.py").write_text(hook, encoding="utf-8")
            env = {
                **os.environ,
                "AGENTCORE_ENV": "development",
                "PYTHONIOENCODING": "utf-8",
                "PYTHONDONTWRITEBYTECODE": "1",
            }
            env["PYTHONPATH"] = str(folder) + os.pathsep + str(SERVER)
            results = []
            for index, (filename, function, args) in enumerate(cases):
                code = (
                    f"import runpy; ns=runpy.run_path({str(TESTS / filename)!r}); "
                    f"ns[{function!r}](*{args!r})"
                )
                proof = output / f"{label}-{index}.import-proof.txt"
                env["STARTUP_OVERLAY_PROOF"] = str(proof)
                result = subprocess.run(
                    [sys.executable, "-c", code],
                    cwd=SERVER,
                    env=env,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=120,
                )
                log = result.stdout + "\nSTDERR\n" + result.stderr
                (output / f"{label}-{index}.log").write_text(log, encoding="utf-8")
                assert proof.is_file() and proof.read_text(encoding="utf-8") == str(target), (
                    f"Overlay not exercised: {label} {function}"
                )
                row = {
                    "label": label,
                    "test": function,
                    "args": args,
                    "exit_code": result.returncode,
                    "source_sha256": hashlib.sha256(text.encode()).hexdigest(),
                }
                records.append(row)
                results.append({**row, "log": log})
                print(f"{label} {function}{args}: exit={result.returncode}", flush=True)
            return results

        for label in ("baseline",):
            assert all(r["exit_code"] == 0 for r in run(label, source, [boundary, *logging_cases]))
        marker = "logger = get_logger(__name__)"
        assert source.count(marker) == 1
        eager = source.replace(marker, "from fastapi import FastAPI\n\n" + marker, 1)
        result = run("eager-application-import", eager, [boundary])[0]
        assert (
            result["exit_code"] == 1
            and "security preflight loaded application dependency: fastapi" in result["log"]
        )
        marker = "    if not settings.cookie_secure:\n        logger.warning("
        assert source.count(marker) == 1
        silent = source.replace(
            marker, "    if False and not settings.cookie_secure:\n        logger.warning(", 1
        )
        result = run("missing-real-security-warning", silent, [logging_cases[0]])[0]
        assert (
            result["exit_code"] == 1
            and "AssertionError" in result["log"]
            and '"security.cookie_insecure" in result.stdout' in result["log"]
        )
        assert all(r["exit_code"] == 0 for r in run("restored", source, [boundary, *logging_cases]))

    after = {str(p): digest(p) for p in watched}
    assert before == after, "Live files changed during isolated validation"
    report = {
        "passed": True,
        "killed": 2,
        "total": 2,
        "live_tree_mutated": False,
        "before": before,
        "after": after,
        "cases": records,
    }
    (output / "results.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print("STARTUP_MUTATIONS_KILLED=2/2 LIVE_TREE_UNCHANGED=true", flush=True)
    print(f"EVIDENCE={output}", flush=True)


if __name__ == "__main__":
    main()
