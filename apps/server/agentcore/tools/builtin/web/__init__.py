"""Web tools: ``web_search`` (via self-hosted SearXNG) + ``web_fetch`` (fetch +
extract). Direct-egress tools share networking resilience from ``_net``
(per-host circuit breaker, honest error messages, tuned timeouts) and the same
SSRF policy as ``web_fetch``.

Import ``WebSearchTool`` / ``WebFetchTool`` from their submodules directly;
eager re-exports here would cycle with ``agentcore.search``.
"""
