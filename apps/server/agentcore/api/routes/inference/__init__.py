"""Cloud inference proxy for the on-machine sidecar — token mint + LLM passthrough."""

from fastapi import APIRouter

from agentcore.api.routes.inference import proxy, token, web_search

router = APIRouter(tags=["inference"])
router.include_router(token.router)
router.include_router(proxy.router)
router.include_router(web_search.router)
