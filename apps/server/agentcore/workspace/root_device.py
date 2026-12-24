"""Keep the registering desktop identity, independently of online fulfill presence."""

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from agentcore.db.models import WorkspaceRootDevice
from agentcore.fulfill.declare import declare_receipt_root


async def register_root_device(session: AsyncSession, user_id: str, root_id: str) -> None:
    device_id = declare_receipt_root(user_id, root_id)
    if device_id:
        # A later reader/binding on another device must not steal a root's inbox.
        await session.execute(
            insert(WorkspaceRootDevice)
            .values(
                user_id=user_id,
                root_id=root_id,
                device_id=device_id,
            )
            .on_conflict_do_nothing(index_elements=["user_id", "root_id"])
        )


async def root_device(session: AsyncSession, user_id: str, root_id: str) -> str | None:
    row = await session.get(WorkspaceRootDevice, (user_id, root_id))
    return row.device_id if row else None
