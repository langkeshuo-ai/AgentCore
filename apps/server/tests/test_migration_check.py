"""Unit tests for startup migration check / debug auto-upgrade."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from agentcore.config import settings
from agentcore.db import migration_check as mc


def _engine_with_connects(*cms: MagicMock) -> MagicMock:
    """Fake async engine whose ``connect()`` yields the given context managers in order."""
    engine = MagicMock()
    if len(cms) == 1:
        engine.connect = MagicMock(return_value=cms[0])
    else:
        engine.connect = MagicMock(side_effect=list(cms))
    return engine


def _async_cm(conn: MagicMock) -> MagicMock:
    cm = MagicMock()
    cm.__aenter__ = AsyncMock(return_value=conn)
    cm.__aexit__ = AsyncMock(return_value=False)
    return cm


@pytest.fixture
def _isolate_settings(monkeypatch):
    """Ensure each test starts from a known debug flag."""
    monkeypatch.setattr(settings, "debug", False)


def _at_head_conn(head: str) -> MagicMock:
    """Fake connection: revision compare says at-head, schema compare says clean."""
    conn = MagicMock()
    conn.run_sync = AsyncMock(side_effect=[{head}, ([], [])])
    return conn


async def test_prod_skips_auto_upgrade(_isolate_settings, monkeypatch):
    """debug=false must never call alembic upgrade — only the drift notice path."""
    monkeypatch.setattr(settings, "debug", False)
    upgrade = AsyncMock()
    monkeypatch.setattr(mc, "_auto_upgrade_dev", upgrade)
    monkeypatch.setattr(mc, "_script_heads", lambda: {"aaa"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(_at_head_conn("aaa"))))

    await mc.check_migrations()
    upgrade.assert_not_awaited()


async def test_debug_attempts_auto_upgrade(_isolate_settings, monkeypatch):
    """debug=true runs auto-upgrade before the drift check."""
    monkeypatch.setattr(settings, "debug", True)
    upgrade = AsyncMock()
    monkeypatch.setattr(mc, "_auto_upgrade_dev", upgrade)
    monkeypatch.setattr(mc, "_script_heads", lambda: {"bbb"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(_at_head_conn("bbb"))))

    await mc.check_migrations()
    upgrade.assert_awaited_once()


async def test_debug_upgrade_failure_refuses_startup(_isolate_settings, monkeypatch):
    """A failed dev upgrade exits startup with the migration error attached."""
    monkeypatch.setattr(settings, "debug", True)
    monkeypatch.setattr(mc, "_script_heads", lambda: {"head1"})

    preflight = MagicMock()
    preflight.run_sync = AsyncMock(return_value={"behind"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(preflight)))
    monkeypatch.setattr(
        mc,
        "_upgrade_to_head",
        MagicMock(side_effect=RuntimeError("multiple heads")),
    )

    with pytest.raises(mc.SchemaUpgradeError, match="multiple heads") as raised:
        await mc.check_migrations()
    assert isinstance(raised.value.__cause__, RuntimeError)


async def test_auto_upgrade_noop_when_already_at_head(_isolate_settings, monkeypatch):
    """At-head short-circuit: no alembic command, quiet debug log only."""
    monkeypatch.setattr(mc, "_script_heads", lambda: {"head"})

    conn = MagicMock()
    conn.run_sync = AsyncMock(return_value={"head"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(conn)))

    upgrade_cmd = MagicMock()
    monkeypatch.setattr(mc, "_upgrade_to_head", upgrade_cmd)

    with patch.object(mc.logger, "debug") as debug_log:
        await mc._auto_upgrade_dev()

    upgrade_cmd.assert_not_called()
    debug_log.assert_any_call("db.migrations_upgrade_noop", heads=["head"])


async def test_auto_upgrade_logs_info_on_actual_upgrade(_isolate_settings, monkeypatch):
    """Successful revision change emits db.migrations_upgraded with before/after."""
    monkeypatch.setattr(mc, "_script_heads", lambda: {"new"})

    before = MagicMock()
    before.run_sync = AsyncMock(return_value={"old"})
    after = MagicMock()
    after.run_sync = AsyncMock(return_value={"new"})
    monkeypatch.setattr(
        mc,
        "engine",
        _engine_with_connects(_async_cm(before), _async_cm(after)),
    )
    monkeypatch.setattr(mc, "_upgrade_to_head", MagicMock())

    with patch.object(mc.logger, "info") as info_log:
        await mc._auto_upgrade_dev()

    info_log.assert_called_once_with(
        "db.migrations_upgraded",
        from_revisions=["old"],
        to_revisions=["new"],
    )


def _live_columns_from_orm(drop: tuple[str, str] | None = None) -> dict:
    """Inspector payload mirroring the ORM exactly, optionally minus one column."""
    from agentcore.db.base import Base

    live = {}
    for table_name, table in Base.metadata.tables.items():
        names = [c.name for c in table.columns]
        if drop is not None and drop[0] == table_name:
            names = [n for n in names if n != drop[1]]
        live[(None, table_name)] = [{"name": n} for n in names]
    return live


def _inspector_returning(live: dict) -> MagicMock:
    inspector = MagicMock()
    inspector.get_multi_columns = MagicMock(return_value=live)
    return inspector


def test_schema_gaps_clean_when_live_matches_orm(monkeypatch):
    """A schema carrying every mapped table/column reports nothing."""
    monkeypatch.setattr(
        mc, "inspect", lambda conn: _inspector_returning(_live_columns_from_orm())
    )

    assert mc._schema_gaps(MagicMock()) == ([], [])


def test_schema_gaps_reports_column_the_orm_maps_but_db_lacks(monkeypatch):
    """The shape a revision compare cannot see: model column with no migration."""
    from agentcore.db.base import Base

    table_name, table = next(iter(Base.metadata.tables.items()))
    column_name = next(iter(table.columns)).name
    monkeypatch.setattr(
        mc,
        "inspect",
        lambda conn: _inspector_returning(
            _live_columns_from_orm(drop=(table_name, column_name))
        ),
    )

    missing_tables, missing_columns = mc._schema_gaps(MagicMock())

    assert missing_tables == []
    assert missing_columns == [f"{table_name}.{column_name}"]


async def test_check_migrations_reports_orm_ahead_at_head(_isolate_settings, monkeypatch):
    """At head with a missing column still errors — the 2026-08-13 local outage."""
    monkeypatch.setattr(mc, "_script_heads", lambda: {"head"})

    conn = MagicMock()
    conn.run_sync = AsyncMock(
        side_effect=[{"head"}, ([], ["conversation_external_grants.device_id"])]
    )
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(conn)))

    with patch.object(mc.logger, "error") as error_log:
        await mc.check_migrations()

    assert error_log.call_args.args == ("db.schema_orm_ahead",)
    assert error_log.call_args.kwargs["missing_columns"] == [
        "conversation_external_grants.device_id"
    ]


async def test_check_migrations_never_raises_on_db_error(_isolate_settings, monkeypatch):
    """Drift-check connection failures are swallowed (startup must continue)."""
    monkeypatch.setattr(settings, "debug", False)
    monkeypatch.setattr(mc, "_script_heads", MagicMock(side_effect=OSError("no db")))

    await mc.check_migrations()  # must not raise


async def test_debug_still_behind_refuses_startup(_isolate_settings, monkeypatch):
    """Dev refuses to serve when upgrade returned and the database is still behind."""
    monkeypatch.setattr(settings, "debug", True)
    monkeypatch.setattr(mc, "_auto_upgrade_dev", AsyncMock())
    monkeypatch.setattr(mc, "_script_heads", lambda: {"new"})

    conn = MagicMock()
    conn.run_sync = AsyncMock(return_value={"old"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(conn)))

    with pytest.raises(mc.SchemaUpgradeError, match="behind the latest migration"):
        await mc.check_migrations()


async def test_prod_still_behind_does_not_raise(_isolate_settings, monkeypatch):
    """Production logs a pending migration and keeps serving."""
    monkeypatch.setattr(settings, "debug", False)
    monkeypatch.setattr(mc, "_script_heads", lambda: {"new"})

    conn = MagicMock()
    conn.run_sync = AsyncMock(return_value={"old"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(conn)))

    with patch.object(mc.logger, "error") as error_log:
        await mc.check_migrations()

    assert error_log.call_args.args == ("db.migrations_pending",)


async def test_debug_orm_ahead_does_not_refuse_startup(_isolate_settings, monkeypatch):
    """At head with a missing column stays a log — there is no migration to run."""
    monkeypatch.setattr(settings, "debug", True)
    monkeypatch.setattr(mc, "_auto_upgrade_dev", AsyncMock())
    monkeypatch.setattr(mc, "_script_heads", lambda: {"head"})

    conn = MagicMock()
    conn.run_sync = AsyncMock(
        side_effect=[{"head"}, ([], ["conversation_external_grants.device_id"])]
    )
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(conn)))

    with patch.object(mc.logger, "error") as error_log:
        await mc.check_migrations()

    assert error_log.call_args.args == ("db.schema_orm_ahead",)


# ---- structured SchemaUpgradeError -------------------------------------------


def test_schema_upgrade_error_structured_fields_and_to_dict():
    err = mc.SchemaUpgradeError(
        "boom",
        phase="verify",
        reason=mc.SchemaUpgradeReason.SCHEMA_GAP,
        current_heads=["b", "a"],
        target_heads=["c"],
        missing_tables=["z_table", "a_table"],
        missing_columns=["users.x"],
        cause=(
            "postgresql+asyncpg://agentcore:SECRET@127.0.0.1:5432/db "
            "password=other " + "a" * 40 + " [parameters: ('private',)]"
        ),
        hint="run alembic",
    )

    assert err.phase == "verify"
    assert err.reason is mc.SchemaUpgradeReason.SCHEMA_GAP
    assert err.current_heads == ("a", "b")
    assert err.target_heads == ("c",)
    assert err.missing_tables == ("a_table", "z_table")
    assert err.missing_columns == ("users.x",)
    assert err.hint == "run alembic"
    assert err.cause is not None
    assert "SECRET" not in err.cause
    assert "other" not in err.cause
    assert "a" * 40 not in err.cause
    assert "private" not in err.cause
    assert "[redacted-url]" in err.cause

    payload = err.to_dict()
    assert payload == {
        "message": "boom",
        "phase": "verify",
        "reason": "schema_gap",
        "current_heads": ["a", "b"],
        "target_heads": ["c"],
        "missing_tables": ["a_table", "z_table"],
        "missing_columns": ["users.x"],
        "cause": err.cause,
        "hint": "run alembic",
    }


def test_schema_upgrade_error_default_message_carries_phase_and_reason():
    err = mc.SchemaUpgradeError(
        phase="preflight",
        reason="multiple_heads",
        target_heads=["b", "a"],
    )

    assert err.reason is mc.SchemaUpgradeReason.MULTIPLE_HEADS
    assert "phase=preflight" in str(err)
    assert "reason=multiple_heads" in str(err)
    assert err.to_dict()["target_heads"] == ["a", "b"]


async def test_debug_upgrade_failure_sanitizes_cause_and_sets_structured_fields(
    _isolate_settings, monkeypatch
):
    monkeypatch.setattr(settings, "debug", True)
    monkeypatch.setattr(mc, "_script_heads", lambda: {"head1"})

    preflight = MagicMock()
    preflight.run_sync = AsyncMock(return_value={"behind"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(preflight)))

    secret = "P@ssw0rdUnique"
    long_hex = "b" * 64

    def fail() -> None:
        cause = ValueError(
            'duplicate column "x" [SQL: ALTER TABLE users ADD COLUMN x INT] '
            "[parameters: ('private-value',)]"
        )
        raise RuntimeError(
            f"upgrade failed for postgresql+asyncpg://agentcore:{secret}@127.0.0.1:18475/agentcore "
            f"password={secret} token={long_hex}"
        ) from cause

    monkeypatch.setattr(mc, "_upgrade_to_head", MagicMock(side_effect=fail))

    with (
        patch.object(mc.logger, "warning") as warning_log,
        pytest.raises(mc.SchemaUpgradeError) as raised,
    ):
        await mc.check_migrations()

    err = raised.value
    assert err.phase == "upgrade"
    assert err.reason is mc.SchemaUpgradeReason.UPGRADE_FAILED
    assert err.current_heads == ("behind",)
    assert err.target_heads == ("head1",)
    assert err.cause is not None
    assert secret not in err.cause
    assert long_hex not in err.cause
    assert "postgresql+asyncpg://" not in err.cause
    assert "private-value" not in err.cause
    assert secret not in str(err)
    assert "phase=upgrade" in str(err)
    assert "reason=upgrade_failed" in str(err)
    assert isinstance(err.__cause__, RuntimeError)

    log_kwargs = warning_log.call_args.kwargs
    assert log_kwargs["phase"] == "upgrade"
    assert log_kwargs["reason"] == "upgrade_failed"
    assert log_kwargs["error_type"] == "RuntimeError"
    assert secret not in repr(log_kwargs)
    assert long_hex not in repr(log_kwargs)
    assert "exc_info" not in log_kwargs


async def test_debug_preflight_failure_sets_preflight_failed(_isolate_settings, monkeypatch):
    monkeypatch.setattr(mc, "_script_heads", MagicMock(side_effect=OSError("no scripts")))

    with pytest.raises(mc.SchemaUpgradeError) as raised:
        await mc._auto_upgrade_dev()

    err = raised.value
    assert err.phase == "preflight"
    assert err.reason is mc.SchemaUpgradeReason.PREFLIGHT_FAILED
    assert err.cause == "no scripts"
    assert "phase=preflight" in str(err)
    assert "reason=preflight_failed" in str(err)


async def test_debug_multiple_heads_refuses_before_upgrade(_isolate_settings, monkeypatch):
    monkeypatch.setattr(mc, "_script_heads", lambda: {"b", "a"})
    upgrade_cmd = MagicMock()
    monkeypatch.setattr(mc, "_upgrade_to_head", upgrade_cmd)

    with pytest.raises(mc.SchemaUpgradeError) as raised:
        await mc._auto_upgrade_dev()

    err = raised.value
    assert err.phase == "preflight"
    assert err.reason is mc.SchemaUpgradeReason.MULTIPLE_HEADS
    assert err.target_heads == ("a", "b")
    assert "multiple migration heads" in str(err)
    upgrade_cmd.assert_not_called()


async def test_debug_no_version_row_sets_structured_fields(_isolate_settings, monkeypatch):
    monkeypatch.setattr(settings, "debug", True)
    monkeypatch.setattr(mc, "_auto_upgrade_dev", AsyncMock())
    monkeypatch.setattr(mc, "_script_heads", lambda: {"head"})

    conn = MagicMock()
    conn.run_sync = AsyncMock(return_value=set())
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(conn)))

    with pytest.raises(mc.SchemaUpgradeError) as raised:
        await mc.check_migrations()

    err = raised.value
    assert err.phase == "check"
    assert err.reason is mc.SchemaUpgradeReason.NO_VERSION_ROW
    assert err.current_heads == ()
    assert err.target_heads == ("head",)
    assert err.to_dict()["reason"] == "no_version_row"


async def test_debug_still_behind_sets_structured_fields(_isolate_settings, monkeypatch):
    monkeypatch.setattr(settings, "debug", True)
    monkeypatch.setattr(mc, "_auto_upgrade_dev", AsyncMock())
    monkeypatch.setattr(mc, "_script_heads", lambda: {"new"})

    conn = MagicMock()
    conn.run_sync = AsyncMock(return_value={"old"})
    monkeypatch.setattr(mc, "engine", _engine_with_connects(_async_cm(conn)))

    with pytest.raises(mc.SchemaUpgradeError) as raised:
        await mc.check_migrations()

    err = raised.value
    assert err.phase == "check"
    assert err.reason is mc.SchemaUpgradeReason.BEHIND
    assert err.current_heads == ("old",)
    assert err.target_heads == ("new",)
    assert err.to_dict()["current_heads"] == ["old"]
    assert err.to_dict()["target_heads"] == ["new"]
