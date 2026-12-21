from __future__ import annotations

import json

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from app.services.analytics_repository import get_analytics_repository
from app.services.persistence import PersistenceError
from app.services.revenuecat import (
    accept_sandbox,
    parse_event,
    webhook_authorized,
)

webhook_router = APIRouter(prefix="/webhooks", tags=["billing"])
MAX_WEBHOOK_BYTES = 64 * 1024


def _response(status_code: int, **content: object) -> JSONResponse:
    return JSONResponse(status_code=status_code, content=content, headers={"Cache-Control": "no-store"})


@webhook_router.post("/revenuecat", include_in_schema=False)
async def revenuecat_webhook(request: Request) -> JSONResponse:
    if not webhook_authorized(request.headers.get("Authorization")):
        return _response(401, accepted=False, reason="unauthorized")
    body = await request.body()
    if len(body) > MAX_WEBHOOK_BYTES:
        return _response(413, accepted=False, reason="payload_too_large")
    try:
        event = parse_event(json.loads(body), allow_sandbox=accept_sandbox())
    except (ValueError, UnicodeError, RecursionError):
        # RevenueCat retries non-2xx responses; a malformed body will not improve.
        return _response(400, accepted=False, reason="invalid_event")
    if event.ignored_reason:
        return _response(200, accepted=True, applied=False, reason=event.ignored_reason)
    try:
        applied = await run_in_threadpool(get_analytics_repository().apply_billing_event, event)
    except PersistenceError as exc:
        if str(exc) == "account_deletion_in_progress":
            return _response(200, accepted=True, applied=False, reason="account_deleting")
        # Retry later: RevenueCat redelivers on 5xx.
        return _response(503, accepted=False, reason="billing_unavailable")
    return _response(200, accepted=True, applied=applied)

