"""The desktop's migration gate must not inherit production's log-only check."""
import logging
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from agentcore.db import migration_check as migrations


@pytest.mark.asyncio
async def test_local_upgrade_failure_blocks_startup():
    with (
        patch.object(migrations, "_upgrade_to_head", side_effect=RuntimeError("migration failed")),
        pytest.raises(migrations.SchemaUpgradeError),
    ):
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
        pytest.raises(migrations.SchemaUpgradeError),
    ):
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


@pytest.mark.asyncio
async def test_local_upgrade_failure_logs_sanitized_cause_and_preserves_message():
    secret = "P@ssw0rdUnique"
    long_hex = "a" * 64

    def fail() -> None:
        cause = ValueError(
            'duplicate column "x" [SQL: ALTER TABLE users ADD COLUMN x INT] '
            "[parameters: ('private-value',)]"
        )
        raise RuntimeError(
            f"upgrade failed for postgresql+asyncpg://agentcore:{secret}@127.0.0.1:18475/agentcore "
            f"password={secret} token={long_hex}"
        ) from cause

    with (
        patch.object(migrations, "_script_heads", return_value={"f9d3e5b7a1c2"}),
        patch.object(migrations, "_upgrade_to_head", side_effect=fail),
        patch.object(migrations.logger, "error") as error_log,
        pytest.raises(migrations.SchemaUpgradeError) as raised,
    ):
        await migrations.upgrade_local_schema()

    assert str(raised.value) == "Local database upgrade failed; data was preserved"
    error_log.assert_called_once()
    assert error_log.call_args.args == ("db.migration_upgrade_failed",)
    fields = error_log.call_args.kwargs
    assert fields["local"] is True
    assert fields["phase"] == "upgrade"
    assert fields["error_type"] == "RuntimeError"
    assert fields["heads"] == ["f9d3e5b7a1c2"]
    assert fields["upgrade_progress"] is None
    assert secret not in repr(fields)
    assert long_hex not in repr(fields)
    assert "postgresql+asyncpg://" not in repr(fields)
    assert "[SQL: ALTER TABLE users ADD COLUMN x INT]" in repr(fields["error_chain"])
    assert "private-value" not in repr(fields)
    assert any(entry.startswith("ValueError: ") for entry in fields["error_chain"])


@pytest.mark.asyncio
async def test_local_preflight_script_load_failure_logs_missing_migration():
    missing = "67481901f9af_add_messages_attachments_column.py"
    error = ImportError(f"Can't find Python file {missing}")
    with (
        patch.object(migrations, "_script_heads", side_effect=error),
        patch.object(migrations.logger, "error") as error_log,
        pytest.raises(migrations.SchemaUpgradeError) as raised,
    ):
        await migrations.upgrade_local_schema()

    assert str(raised.value) == "Local database upgrade failed; data was preserved"
    fields = error_log.call_args.kwargs
    assert fields["phase"] == "preflight"
    assert fields["error_type"] == "ImportError"
    assert missing in fields["error"]
    assert fields["heads"] == []


@pytest.mark.asyncio
async def test_local_upgrade_failure_records_alembic_revision_progress():
    alembic_logger = logging.getLogger("alembic.runtime.migration")
    prior_level = alembic_logger.level
    alembic_logger.setLevel(logging.INFO)

    def fail() -> None:
        alembic_logger.info("Running upgrade bfb6ea2824ae -> f9d3e5b7a1c2, add thing")
        raise RuntimeError("SQL failed")

    try:
        with (
            patch.object(migrations, "_script_heads", return_value={"f9d3e5b7a1c2"}),
            patch.object(migrations, "_upgrade_to_head", side_effect=fail),
            patch.object(migrations.logger, "error") as error_log,
            pytest.raises(migrations.SchemaUpgradeError),
        ):
            await migrations.upgrade_local_schema()
    finally:
        alembic_logger.setLevel(prior_level)

    assert error_log.call_args.kwargs["upgrade_progress"] == (
        "Running upgrade bfb6ea2824ae -> f9d3e5b7a1c2, add thing"
    )


def test_sanitize_detail_redacts_credentials_and_parameters():
    text = migrations._sanitize_detail(
        "postgresql+asyncpg://agentcore:SECRET@127.0.0.1:18475/agentcore "
        "password=other " + "b" * 40 + " [parameters: ('private', 1)] [SQL: SELECT 1]"
    )
    assert "SECRET" not in text
    assert "other" not in text
    assert "b" * 40 not in text
    assert "private" not in text
    assert "[redacted-url]" in text
    assert "[SQL: SELECT 1]" in text


@pytest.mark.asyncio
async def test_local_schema_gap_sets_structured_fields():
    connection = AsyncMock()
    connection.run_sync.side_effect = [
        {"head"},
        (["missing_table"], ["users.missing_column"]),
    ]
    context = AsyncMock()
    context.__aenter__.return_value = connection
    with (
        patch.object(migrations, "_upgrade_to_head"),
        patch.object(migrations, "_script_heads", return_value={"head"}),
        patch.object(migrations, "engine", MagicMock(connect=MagicMock(return_value=context))),
        pytest.raises(migrations.SchemaUpgradeError) as raised,
    ):
        await migrations.upgrade_local_schema()

    err = raised.value
    assert err.phase == "verify"
    assert err.reason is migrations.SchemaUpgradeReason.SCHEMA_GAP
    assert err.current_heads == ("head",)
    assert err.target_heads == ("head",)
    assert err.missing_tables == ("missing_table",)
    assert err.missing_columns == ("users.missing_column",)
    assert err.to_dict()["missing_columns"] == ["users.missing_column"]
    assert "phase=verify" in str(err)
    assert "reason=schema_gap" in str(err)


@pytest.mark.asyncio
async def test_local_multiple_heads_sets_structured_fields():
    with (
        patch.object(migrations, "_script_heads", return_value={"b", "a"}),
        pytest.raises(migrations.SchemaUpgradeError) as raised,
    ):
        await migrations.upgrade_local_schema()

    err = raised.value
    assert err.phase == "preflight"
    assert err.reason is migrations.SchemaUpgradeReason.MULTIPLE_HEADS
    assert err.target_heads == ("a", "b")
    assert "reason=multiple_heads" in str(err)


@pytest.mark.asyncio
async def test_local_upgrade_failure_sets_structured_fields_and_sanitized_cause():
    secret = "P@ssw0rdUnique"

    def fail() -> None:
        raise RuntimeError(
            f"postgresql+asyncpg://agentcore:{secret}@127.0.0.1:18475/agentcore "
            f"password={secret}"
        )

    with (
        patch.object(migrations, "_script_heads", return_value={"head"}),
        patch.object(migrations, "_upgrade_to_head", side_effect=fail),
        pytest.raises(migrations.SchemaUpgradeError) as raised,
    ):
        await migrations.upgrade_local_schema()

    err = raised.value
    assert err.phase == "upgrade"
    assert err.reason is migrations.SchemaUpgradeReason.UPGRADE_FAILED
    assert err.target_heads == ("head",)
    assert err.cause is not None
    assert secret not in err.cause
    assert "postgresql+asyncpg://" not in err.cause
    assert err.__cause__ is None
    assert str(err) == "Local database upgrade failed; data was preserved"


@pytest.mark.asyncio
async def test_local_preflight_failure_sets_preflight_failed():
    error = ImportError("Can't find Python file missing.py")
    with (
        patch.object(migrations, "_script_heads", side_effect=error),
        pytest.raises(migrations.SchemaUpgradeError) as raised,
    ):
        await migrations.upgrade_local_schema()

    err = raised.value
    assert err.phase == "preflight"
    assert err.reason is migrations.SchemaUpgradeReason.PREFLIGHT_FAILED
    assert err.cause is not None
    assert "missing.py" in err.cause
