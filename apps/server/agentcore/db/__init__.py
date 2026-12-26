"""Database layer: ORM models, session management.

Repositories stay under ``agentcore.db.repositories`` — this package init must
not import them. ``import agentcore.db`` (sidecar tickets, file tools) would
otherwise drag workflows → engine while ``tool_exec`` is still loading.
"""
