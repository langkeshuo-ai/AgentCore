"""The desktop's migration gate must not inherit production's log-only check."""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from agentcore.db import migration_check as migrations


@pytest.mark.asyncio
async def test_local_upgrade_failure_blocks_startup():
    with patch.object(migrations, "_upgrade_to_head", side_effect=RuntimeError("migration failed")):
        with pytest.raises(migrations.SchemaUpgradeError):
            await migrations.upgrade_local_schema()


@pytest.mark.asyncio
async def test_local_schema_gap_blocks_startup():
    connection = AsyncMock()
    connection.run_sync.side_effect = [{"head"}, ([], ["users.missing_column"])]
    context = AsyncMock()
    context.__aenter__.return_value = connection
    with (
        patch.object(migrations, "_upgrade_to_head"),
        patch.object(migrations, "_script_heads", return_value={"head"}),
        patch.object(migrations, "engine", MagicMock(connect=MagicMock(return_value=context))),
    ):
        with pytest.raises(migrations.SchemaUpgradeError):
            await migrations.upgrade_local_schema()


@pytest.mark.asyncio
async def test_local_schema_at_head_passes():
    connection = AsyncMock()
    connection.run_sync.side_effect = [{"head"}, ([], [])]
    context = AsyncMock()
    context.__aenter__.return_value = connection
    with (
        patch.object(migrations, "_upgrade_to_head"),
        patch.object(migrations, "_script_heads", return_value={"head"}),
        patch.object(migrations, "engine", MagicMock(connect=MagicMock(return_value=context))),
    ):
        await migrations.upgrade_local_schema()
