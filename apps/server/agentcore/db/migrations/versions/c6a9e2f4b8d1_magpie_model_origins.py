"""Allow local Magpie assembly slots without rewriting existing selections.

Revision ID: c6a9e2f4b8d1
Revises: c4f1a8e2b7d9
Create Date: 2026-12-06
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c6a9e2f4b8d1"
down_revision: str | None = "c4f1a8e2b7d9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _origins(allowed: str) -> None:
    for slot in ("main", "worker"):
        name = f"ck_llm_model_profiles_{slot}_origin"
        op.drop_constraint(name, "assemblies", type_="check")
        expression = f"{slot}_origin in ({allowed})"
        if slot == "worker":
            expression = f"worker_origin is null or {expression}"
        op.create_check_constraint(name, "assemblies", expression)


def upgrade() -> None:
    for slot in ("main", "worker"):
        op.alter_column(
            "assemblies", f"{slot}_model",
            existing_type=sa.String(200), type_=sa.String(2048),
            existing_nullable=slot == "worker",
        )
    _origins("'platform', 'byok', 'magpie'")


def downgrade() -> None:
    # PostgreSQL refuses this CHECK if Magpie rows exist. No model/key/data is
    # silently converted or deleted; operators must resolve those rows first.
    _origins("'platform', 'byok'")
    for slot in ("main", "worker"):
        # A long existing ID fails rather than being truncated during downgrade.
        op.alter_column(
            "assemblies", f"{slot}_model",
            existing_type=sa.String(2048), type_=sa.String(200),
            existing_nullable=slot == "worker",
        )
