"""Workspace backends — the file + execution seam for tools.

``WorkspaceBackend`` is the abstraction every filesystem / code-execution tool
talks to. Two implementations plug into the same seam without touching the engine
or tools: ``ServerWorkspace`` (cloud mode, files + execution on the server) and
``LocalWorkspace`` (local mode, every op routed over a ``WorkspaceChannel`` to the
user's desktop). The channel is the generalized form of the approval mechanism.
"""
