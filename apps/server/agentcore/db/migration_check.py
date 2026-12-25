"""Startup migration-drift check + optional auto-upgrade in debug.

Compares the database's applied Alembic revision against the migration scripts'
head(s). In **debug** (local/dev), attempts ``alembic upgrade head`` first so a
forgotten migration after parallel-worktree merges cannot leave the schema
behind — the classic footgun where another worktree adds a model column plus its
migration, but the local DB is never upgraded, so a query selecting the new
column 500s with ``UndefinedColumnError``.

The revision compare alone cannot see the *other half* of that footgun: a model
column whose migration was never written at all. Head matches, ``upgrade`` is a
no-op, and the mismatch only surfaces as a 500 on the first query touching the
model — so the schema itself is compared to the ORM as well.

In **production** (``settings.debug`` false) this is a *notice* only: it never
mutates schema, never raises, and never blocks startup.

In **debug**, an upgrade that fails — or that returns with the database still
behind head — raises :class:`SchemaUpgradeError`. The lifespan failure makes
uvicorn exit non-zero and print the traceback, instead of serving requests
that 500 on the missing column. A database already at head whose live schema
still lacks a mapped column (``db.schema_orm_ahead``) stays a log: no migration
exists to apply.
"""

from __future__ import annotations

import ast
import asyncio
import contextlib
import logging
import re
from collections.abc import Iterable
from enum import StrEnum
from pathlib import Path
from typing import TYPE_CHECKING, NoReturn

from sqlalchemy import Connection, inspect, text

import agentcore.db as _db_pkg
from agentcore.config import settings
from agentcore.core.logging import get_logger
from agentcore.db.base import engine

if TYPE_CHECKING:
    from alembic.config import Config

logger = get_logger(__name__)

_UPGRADE_HINT = "run `uv run alembic upgrade head` from apps/server"


class SchemaUpgradeReason(StrEnum):
    """Why startup refused to serve on a schema mismatch."""

    NO_VERSION_ROW = "no_version_row"
    BEHIND = "behind"
    MULTIPLE_HEADS = "multiple_heads"
    SCHEMA_GAP = "schema_gap"
    UPGRADE_FAILED = "upgrade_failed"
    PREFLIGHT_FAILED = "preflight_failed"


class SchemaUpgradeError(RuntimeError):
    """Debug startup cannot serve until ``alembic upgrade head`` reaches head.

    Structured fields let logs / desktop bootstrap branch on the failure without
    parsing prose; ``cause`` is always sanitized via :func:`_sanitize_detail`.
    """

    def __init__(
        self,
        message: str | None = None,
        *,
        phase: str = "check",
        reason: SchemaUpgradeReason | str = SchemaUpgradeReason.UPGRADE_FAILED,
        current_heads: Iterable[str] | None = None,
        target_heads: Iterable[str] | None = None,
        missing_tables: Iterable[str] | None = None,
        missing_columns: Iterable[str] | None = None,
        cause: object | None = None,
        hint: str | None = _UPGRADE_HINT,
    ) -> None:
        self.phase = phase
        self.reason = SchemaUpgradeReason(reason)
        self.current_heads = tuple(sorted(current_heads or ()))
        self.target_heads = tuple(sorted(target_heads or ()))
        self.missing_tables = tuple(sorted(missing_tables or ()))
        self.missing_columns = tuple(sorted(missing_columns or ()))
        self.cause = _sanitize_detail(cause) if cause is not None else None
        self.hint = hint
        if message is None:
            message = self._default_message()
        super().__init__(message)

    def _default_message(self) -> str:
        parts = [
            f"database migration check failed (phase={self.phase}, "
            f"reason={self.reason.value})"
        ]
        if self.cause:
            parts.append(self.cause)
        if self.hint:
            parts.append(self.hint)
        return "; ".join(parts)

    def to_dict(self) -> dict[str, object]:
        return {
            "message": str(self),
            "phase": self.phase,
            "reason": self.reason.value,
            "current_heads": list(self.current_heads),
            "target_heads": list(self.target_heads),
            "missing_tables": list(self.missing_tables),
            "missing_columns": list(self.missing_columns),
            "cause": self.cause,
            "hint": self.hint,
        }


_DATABASE_URL_RE = re.compile(r"(?i)\bpostgres(?:ql)?(?:\+\w+)?://[^\s'\")\]]+")
_SENSITIVE_PAIR_RE = re.compile(
    r"(?i)\b(password|passwd|secret|token|api[_-]?key)\s*[=:]\s*[^\s,;]+"
)
_LONG_HEX_RE = re.compile(r"\b[0-9a-fA-F]{32,}\b")
_PARAMETERS_RE = re.compile(r"\[parameters:.*?\]", re.DOTALL)


def _sanitize_detail(value: object, limit: int = 600) -> str:
    """Keep a diagnostic message useful without echoing credentials/connection strings."""
    text = str(value)
    text = _DATABASE_URL_RE.sub("[redacted-url]", text)
    text = _SENSITIVE_PAIR_RE.sub(r"\1=[redacted]", text)
    text = _LONG_HEX_RE.sub("[redacted]", text)
    text = _PARAMETERS_RE.sub("[parameters: [redacted]]", text)
    return " ".join(text.split())[:limit]


def _exception_chain(exc: BaseException, limit: int = 6) -> list[str]:
    """Sanitized exception chain, including wrapped SQLAlchemy/asyncpg causes."""
    chain: list[str] = []
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen and len(chain) < limit:
        seen.add(id(current))
        chain.append(f"{type(current).__name__}: {_sanitize_detail(current)}")
        current = current.__cause__ or current.__context__
    return chain


class _RevisionProgress(logging.Handler):
    """Record Alembic's ``Running upgrade <from> -> <to>`` line for failure diagnostics."""

    def __init__(self) -> None:
        super().__init__(level=logging.INFO)
        self.last: str | None = None

    def emit(self, record: logging.LogRecord) -> None:
        try:
            message = record.getMessage()
        except Exception:
            return
        if "Running upgrade" in message:
            self.last = _sanitize_detail(message, 300)


def _alembic_config() -> Config:
    """Alembic Config without loading ``alembic.ini``.

    Avoids ``env.py``'s ``fileConfig(config_file_name)`` path, which would
    reconfigure the root logger and pollute the app's structured logging setup.
    ``env.py`` still overrides ``sqlalchemy.url`` from ``settings.database_url``.
    """
    from alembic.config import Config

    migrations_dir = Path(_db_pkg.__file__).resolve().parent / "migrations"
    cfg = Config()
    cfg.set_main_option("script_location", str(migrations_dir))
    return cfg


class _NeedsAlembicError(Exception):
    """Migration scripts use a shape the lightweight head scan does not parse."""


def _migration_revision_info(path: Path) -> tuple[str, set[str]]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    revision: str | None = None
    down_revisions: set[str] = set()
    for node in tree.body:
        if isinstance(node, ast.Assign):
            targets = [t.id for t in node.targets if isinstance(t, ast.Name)]
            value_node = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            targets = [node.target.id]
            value_node = node.value
        else:
            continue
        if value_node is None:
            continue
        if "branch_labels" in targets or "depends_on" in targets:
            if ast.literal_eval(value_node) is not None:
                raise _NeedsAlembicError
            continue
        if "revision" in targets:
            value = ast.literal_eval(value_node)
            if not isinstance(value, str):
                raise _NeedsAlembicError
            revision = value
        elif "down_revision" in targets:
            value = ast.literal_eval(value_node)
            if isinstance(value, str):
                down_revisions.add(value)
            elif isinstance(value, (tuple, list)):
                for item in value:
                    if not isinstance(item, str):
                        raise _NeedsAlembicError
                    down_revisions.add(item)
            elif value is not None:
                raise _NeedsAlembicError
    if revision is None:
        raise _NeedsAlembicError
    return revision, down_revisions


def _script_heads() -> set[str]:
    """Head revision(s) declared by the migration scripts (offline, reads files).

    Resolved from the package location rather than the cwd so the result is the
    same whether the server is launched from ``apps/server`` or elsewhere.
    Parses the literal ``revision`` / ``down_revision`` assignments directly so
    startup does not import Alembic (and its Mako/Pygments stack) just to compare
    revisions; exotic scripts fall back to Alembic for exact semantics.
    """
    versions_dir = Path(_db_pkg.__file__).resolve().parent / "migrations" / "versions"
    try:
        if not versions_dir.is_dir():
            raise _NeedsAlembicError
        revisions: set[str] = set()
        referenced: set[str] = set()
        for path in sorted(versions_dir.glob("*.py")):
            revision, downs = _migration_revision_info(path)
            revisions.add(revision)
            referenced.update(downs)
        if not revisions:
            raise _NeedsAlembicError
        return revisions - referenced
    except (_NeedsAlembicError, ValueError, TypeError, SyntaxError, OSError, UnicodeDecodeError):
        from alembic.script import ScriptDirectory

        return set(ScriptDirectory.from_config(_alembic_config()).get_heads())


def _db_heads(sync_conn: Connection) -> set[str]:
    """Revision(s) recorded in the database's ``alembic_version`` table.

    Returns an empty set when the table is absent (a schema never put under
    Alembic management).
    """
    if not inspect(sync_conn).has_table("alembic_version"):
        return set()
    rows = sync_conn.execute(text("SELECT version_num FROM alembic_version")).fetchall()
    return {str(row[0]) for row in rows if row[0]}


def _schema_gaps(sync_conn: Connection) -> tuple[list[str], list[str]]:
    """Tables / ``table.column`` names the ORM maps that the live schema lacks.

    Only this direction is reported: schema the ORM expects but cannot find is
    what turns into ``UndefinedColumnError`` / ``UndefinedTableError`` at query
    time. Extra columns in the database are harmless to a running server (a
    retired model field, a migration landing ahead of its code) and belong to
    the deploy-time ``alembic check``, not to a startup notice.
    """
    # Local import: models pull half the app, and this module is imported from
    # the startup path. Deferring keeps that graph acyclic.
    import agentcore.db.models  # noqa: F401  — registers tables on Base.metadata
    from agentcore.db.base import Base

    inspector = inspect(sync_conn)
    live: dict[str, set[str]] = {
        key[-1]: {col["name"] for col in columns}
        for key, columns in inspector.get_multi_columns().items()
    }

    missing_tables: list[str] = []
    missing_columns: list[str] = []
    for table_name, table in Base.metadata.tables.items():
        live_columns = live.get(table_name)
        if live_columns is None:
            missing_tables.append(table_name)
            continue
        missing_columns.extend(
            f"{table_name}.{column.name}"
            for column in table.columns
            if column.name not in live_columns
        )
    return sorted(missing_tables), sorted(missing_columns)


def _upgrade_to_head() -> None:
    """Synchronous ``alembic upgrade head`` (must run off the asyncio loop).

    ``env.py`` calls ``asyncio.run(...)``, which is illegal inside a running
    event loop — callers must use ``asyncio.to_thread``.
    """
    from alembic import command

    command.upgrade(_alembic_config(), "head")


def _upgrade_failed(
    exc: Exception,
    *,
    phase: str,
    current_heads: Iterable[str] = (),
    target_heads: Iterable[str] = (),
    **fields: object,
) -> NoReturn:
    """Log the failed dev upgrade, then refuse to serve."""
    reason = (
        SchemaUpgradeReason.PREFLIGHT_FAILED
        if phase == "preflight"
        else SchemaUpgradeReason.UPGRADE_FAILED
    )
    sanitized = _sanitize_detail(exc)
    logger.warning(
        "db.migration_upgrade_failed",
        error=sanitized,
        error_type=type(exc).__name__,
        error_chain=_exception_chain(exc),
        phase=phase,
        reason=reason.value,
        **fields,
    )
    raise SchemaUpgradeError(
        f"alembic upgrade head failed (phase={phase}, reason={reason.value}): "
        f"{sanitized}; {_UPGRADE_HINT}",
        phase=phase,
        reason=reason,
        current_heads=current_heads,
        target_heads=target_heads,
        cause=exc,
    ) from exc


async def _auto_upgrade_dev() -> None:
    """``upgrade head`` when ``settings.debug``.

    Already-at-head is a cheap no-op (revision compare only, no Alembic command).
    A failed upgrade raises :class:`SchemaUpgradeError`. Still-behind after a
    command that returned is left for :func:`check_migrations` to refuse.
    """
    try:
        heads = _script_heads()
        if len(heads) > 1:
            logger.warning(
                "db.migrations_branched",
                heads=sorted(heads),
                detail="multiple migration heads — merge them before upgrading",
            )
            raise SchemaUpgradeError(
                f"multiple migration heads (phase=preflight, "
                f"reason={SchemaUpgradeReason.MULTIPLE_HEADS.value}): "
                f"{', '.join(sorted(heads))}; {_UPGRADE_HINT}",
                phase="preflight",
                reason=SchemaUpgradeReason.MULTIPLE_HEADS,
                target_heads=heads,
            )
        async with engine.connect() as conn:
            before = await conn.run_sync(_db_heads)
    except SchemaUpgradeError:
        raise
    except Exception as exc:
        _upgrade_failed(exc, phase="preflight")

    if before == heads:
        logger.debug("db.migrations_upgrade_noop", heads=sorted(heads))
        return

    try:
        await asyncio.to_thread(_upgrade_to_head)
    except Exception as exc:
        _upgrade_failed(
            exc,
            phase="upgrade",
            current_heads=before,
            target_heads=heads,
            from_revisions=sorted(before),
            heads=sorted(heads),
        )

    try:
        async with engine.connect() as conn:
            after = await conn.run_sync(_db_heads)
    except Exception as exc:
        _upgrade_failed(
            exc,
            phase="verify",
            current_heads=before,
            target_heads=heads,
            from_revisions=sorted(before),
        )

    if before != after:
        logger.info(
            "db.migrations_upgraded",
            from_revisions=sorted(before),
            to_revisions=sorted(after),
        )
    else:
        # Upgrade reported success but revisions unchanged (e.g. race / no-op path).
        logger.debug("db.migrations_upgrade_noop", heads=sorted(after))


async def _check_schema_gaps(heads: set[str]) -> None:
    try:
        async with engine.connect() as conn:
            missing_tables, missing_columns = await conn.run_sync(_schema_gaps)
    except Exception as exc:  # a flaky check must never break startup
        logger.warning(
            "db.migration_check_failed",
            error=str(exc),
            phase="schema",
            exc_info=True,
        )
        return

    if missing_tables or missing_columns:
        # At head yet incomplete: every query touching these 500s until a
        # migration lands, so this is a root cause, not routine startup noise.
        logger.error(
            "db.schema_orm_ahead",
            heads=sorted(heads),
            missing_tables=missing_tables,
            missing_columns=missing_columns,
            detail=(
                "database is at migration head but lacks schema the ORM maps — "
                "a model changed without its migration; write one before querying it"
            ),
        )
        return

    logger.debug("db.migrations_ok", heads=sorted(heads))


async def check_schema_gaps() -> None:
    """Compare the live schema to the ORM metadata (notice-only, never raises)."""
    try:
        heads = _script_heads()
    except Exception as exc:  # a flaky check must never break startup
        logger.warning("db.migration_check_failed", error=str(exc), exc_info=True)
        return
    await _check_schema_gaps(heads)


async def check_migrations(*, defer_schema_check: bool = False) -> None:
    """Report schema drift. Debug refuses to serve when the database is not at head.

    In debug, attempts an auto-upgrade first; production only reports drift.

    Surfaces four drift shapes:

    - DB behind / diverged from head — unapplied migration(s); the usual cause of
      ``UndefinedColumnError`` at runtime.
    - DB carries no Alembic version row — schema is not migration-managed.
    - Multiple script heads — branched migrations; ``upgrade head`` refuses until
      they are merged.
    - DB *at* head yet missing schema the ORM maps — a model changed without its
      migration, which no revision compare can see.

    ``defer_schema_check`` lets the lifespan run the ORM-vs-live schema comparison
    in the background after readiness; the revision check stays on the critical
    path (debug still refuses to serve when behind head).
    """
    if settings.debug:
        await _auto_upgrade_dev()

    try:
        heads = _script_heads()
        async with engine.connect() as conn:
            current = await conn.run_sync(_db_heads)
    except Exception as exc:  # a flaky check must never break startup
        logger.warning("db.migration_check_failed", error=str(exc), exc_info=True)
        return

    if len(heads) > 1:
        logger.warning(
            "db.migrations_branched",
            heads=sorted(heads),
            detail="multiple migration heads — merge them before upgrading",
        )

    if not current:
        # Root-cause, persistent until someone migrates — error (not warning) so it
        # can't hide among routine startup noise. A schema-dependent background sweep
        # WILL fail every interval until this is resolved.
        detail = (
            f"database has no Alembic version row "
            f"(phase=check, reason={SchemaUpgradeReason.NO_VERSION_ROW.value}); "
            f"{_UPGRADE_HINT}"
        )
        logger.error(
            "db.migrations_unmanaged",
            heads=sorted(heads),
            detail=detail,
        )
        if settings.debug:
            raise SchemaUpgradeError(
                detail,
                phase="check",
                reason=SchemaUpgradeReason.NO_VERSION_ROW,
                current_heads=current,
                target_heads=heads,
            )
        return

    if current != heads:
        # Schema is behind code: any table added by a pending migration is missing,
        # so dependent sweeps fail every interval. Error, not warning.
        reason = (
            SchemaUpgradeReason.MULTIPLE_HEADS
            if len(heads) > 1
            else SchemaUpgradeReason.BEHIND
        )
        detail = (
            f"database schema is behind the latest migration "
            f"(phase=check, reason={reason.value}); {_UPGRADE_HINT}"
        )
        logger.error(
            "db.migrations_pending",
            db=sorted(current),
            heads=sorted(heads),
            pending=sorted(heads - current),
            detail=detail,
        )
        if settings.debug:
            raise SchemaUpgradeError(
                detail,
                phase="check",
                reason=reason,
                current_heads=current,
                target_heads=heads,
            )
        return

    if defer_schema_check:
        return

    await _check_schema_gaps(heads)


async def upgrade_local_schema() -> None:
    """Explicit desktop-owned upgrade; unlike the hosted notice, fail closed."""
    phase = "preflight"
    heads: set[str] = set()
    current: set[str] = set()
    missing_tables: list[str] = []
    missing_columns: list[str] = []
    progress = _RevisionProgress()
    progress_logger = logging.getLogger("alembic.runtime.migration")
    progress_logger.addHandler(progress)
    try:
        try:
            heads = _script_heads()
            if len(heads) != 1:
                raise SchemaUpgradeError(
                    "Local runtime requires one migration head "
                    f"(phase=preflight, "
                    f"reason={SchemaUpgradeReason.MULTIPLE_HEADS.value})",
                    phase="preflight",
                    reason=SchemaUpgradeReason.MULTIPLE_HEADS,
                    target_heads=heads,
                )
            phase = "upgrade"
            await asyncio.to_thread(_upgrade_to_head)
            phase = "verify"
            async with engine.connect() as conn:
                current = await conn.run_sync(_db_heads)
                missing_tables, missing_columns = await conn.run_sync(_schema_gaps)
            if current != heads or missing_tables or missing_columns:
                raise SchemaUpgradeError(
                    "Local database schema does not match this application "
                    f"(phase=verify, reason={SchemaUpgradeReason.SCHEMA_GAP.value})",
                    phase="verify",
                    reason=SchemaUpgradeReason.SCHEMA_GAP,
                    current_heads=current,
                    target_heads=heads,
                    missing_tables=missing_tables,
                    missing_columns=missing_columns,
                )
        finally:
            progress_logger.removeHandler(progress)
    except SchemaUpgradeError:
        raise
    except Exception as exc:
        # Log the sanitized cause (phase/revision/underlying SQL or asyncpg error) so a
        # failed local startup is diagnosable without exposing credentials in the
        # user-facing SchemaUpgradeError message.
        reason = (
            SchemaUpgradeReason.PREFLIGHT_FAILED
            if phase == "preflight"
            else SchemaUpgradeReason.UPGRADE_FAILED
        )
        with contextlib.suppress(Exception):
            logger.error(
                "db.migration_upgrade_failed",
                local=True,
                phase=phase,
                reason=reason.value,
                error_type=type(exc).__name__,
                error=_sanitize_detail(exc),
                error_chain=_exception_chain(exc),
                heads=sorted(heads),
                upgrade_progress=progress.last,
            )
        # Database connection exceptions may include credentials. Do not echo them.
        raise SchemaUpgradeError(
            "Local database upgrade failed; data was preserved",
            phase=phase,
            reason=reason,
            current_heads=current,
            target_heads=heads,
            missing_tables=missing_tables,
            missing_columns=missing_columns,
            cause=exc,
        ) from None
