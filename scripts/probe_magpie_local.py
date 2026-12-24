"""Read identity/catalog through the production gateway seam; never run inference.

This is a gateway-only probe, not a substitute for full local API bootstrap.
"""

import asyncio
import json
import os
from pathlib import Path

from agentcore.llm.magpie import MagpieConnection


async def main() -> int:
    os.environ["AGENTCORE_ENV"] = "local"
    os.environ["LOCAL_NETWORK_POLICY"] = "magpie_managed"
    connection = MagpieConnection()
    try:
        status = await connection.status()
        report = {"probe": "identity-and-catalog-only", "inference_requests": 0, **status}
        if status["state"] == "ready":
            rows = await connection.models()
            report["catalog_field_names"] = sorted({key for row in rows for key in row})
            report["catalog_total"] = len(rows)
        output = Path(__file__).resolve().parents[2] / "magpie-validation-20261206"
        output.mkdir(exist_ok=True)
        rendered = json.dumps(report, ensure_ascii=False, indent=2)
        (output / "magpie-readonly.json").write_text(rendered, encoding="utf-8")
        print(rendered)
        return 0 if status["state"] == "ready" else 1
    finally:
        await connection.close()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
