"""Execute the real additive migration against a fake SQL connection, no PG.

[INPUT]: Real migration upgrade/downgrade functions, a recording bind/DDL port.
[OUTPUT]: Field consistency and fail-closed provenance-retention regressions.
[POS]: Automatic delivery migration only; not a database integration test.
"""

import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest

from agentcore.db.models import Conversation, ConversationDelivery


@pytest.fixture
def migration():
    path = (Path(__file__).resolve().parents[1] / "agentcore/db/migrations/versions"
            / "a8d6c4e2f0b9_side_chat_automatic_material.py")
    spec = importlib.util.spec_from_file_location("auto_delivery_revision_review", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("has_receipts", [False, True])
def test_real_downgrade_preserves_automatic_provenance_until_explicit_archive(migration, has_receipts):
    dropped, sql = [], []

    def execute(statement):
        sql.append(str(statement))
        return SimpleNamespace(scalar_one=lambda: has_receipts)

    migration.op = SimpleNamespace(
        get_bind=lambda: SimpleNamespace(execute=execute),
        drop_column=lambda table, column: dropped.append((table, column)),
    )
    if has_receipts:
        with pytest.raises(RuntimeError, match="Automatic delivery receipts remain"):
            migration.downgrade()
        assert dropped == [], "Never drop provenance first or promote passive FIFO to execution"
    else:
        migration.downgrade()
        assert dropped == [
            ("conversation_deliveries", "automatic_event"),
            ("conversations", "side_chat_auto_delivery_error"),
            ("conversations", "side_chat_auto_delivery_started_at"),
            ("conversations", "side_chat_auto_delivery"),
        ]
    assert len(sql) == 1
    assert "automatic_event IS NOT NULL" in sql[0]


def test_real_upgrade_columns_match_current_orm_and_epoch_is_migration_time(migration):
    added = []
    migration.op = SimpleNamespace(add_column=lambda table, column: added.append((table, column)))
    migration.upgrade()
    models = {"conversations": Conversation, "conversation_deliveries": ConversationDelivery}
    assert {(table, column.name) for table, column in added} == {
        ("conversations", "side_chat_auto_delivery"),
        ("conversations", "side_chat_auto_delivery_started_at"),
        ("conversations", "side_chat_auto_delivery_error"),
        ("conversation_deliveries", "automatic_event"),
    }
    for table, column in added:
        orm = models[table].__table__.columns[column.name]
        assert orm.nullable == column.nullable
        assert type(orm.type) is type(column.type)
        assert getattr(orm.type, "timezone", None) == getattr(column.type, "timezone", None)
        assert str(orm.server_default.arg if orm.server_default else None) == str(
            column.server_default.arg if column.server_default else None
        )
    epoch = next(column for _, column in added if column.name.endswith("started_at"))
    assert epoch.nullable is False
    assert str(epoch.server_default.arg) == "now()"
    assert migration.down_revision == "f9d3e5b7a1c2"
