from __future__ import annotations

import os

from fastapi import APIRouter, HTTPException, Request

from app.admin_schemas import (
    AnalyticsAcceptedResponse,
    AnalyticsEventRequest,
    AnalyticsHeartbeatRequest,
    BillingStatusResponse,
)
from app.services.analytics_repository import (
    AnalyticsConsentError,
    AnalyticsOwnershipError,
    AnalyticsProfileOwnershipError,
    get_analytics_repository,
)
from app.services.auth import AuthenticatedUser
from app.services.coach_repository import get_coach_repository
from app.services.persistence import PersistenceError
from app.services.analysis_quota import analysis_quota, quota_enforced
from app.services.persistence import get_persistence_repository
from app.services.revenuecat import revenuecat_configured


router = APIRouter(prefix="/v1/analytics", tags=["analytics"])
billing_router = APIRouter(prefix="/v1/billing", tags=["billing"])


def analytics_user(request: Request, profile_id: str | None) -> AuthenticatedUser | None:
    user = getattr(request.state, "auth_user", None)
    if profile_id is not None:
        profile = get_coach_repository().get_profile(profile_id)
        owner_id = user.user_id if user else None
        if profile is None or profile.owner_id != owner_id:
            raise HTTPException(status_code=404, detail="profile_not_found")
    return user


@router.post("/events", response_model=AnalyticsAcceptedResponse)
def record_analytics_event(
    payload: AnalyticsEventRequest,
    request: Request,
) -> AnalyticsAcceptedResponse:
    try:
        user = analytics_user(request, payload.profile_id)
        accepted_at = get_analytics_repository().record_event(
            payload,
            user,
        )
    except AnalyticsConsentError:
        raise HTTPException(status_code=403, detail="analytics_consent_required") from None
    except AnalyticsProfileOwnershipError as exc:
        raise HTTPException(status_code=404, detail="profile_not_found") from exc
    except AnalyticsOwnershipError as exc:
        raise HTTPException(status_code=409, detail="analytics_session_conflict") from exc
    except PersistenceError as exc:
        raise HTTPException(status_code=503, detail="analytics_unavailable") from exc
    return AnalyticsAcceptedResponse(accepted_at=accepted_at)


@router.post("/heartbeat", response_model=AnalyticsAcceptedResponse)
def record_analytics_heartbeat(
    payload: AnalyticsHeartbeatRequest,
    request: Request,
) -> AnalyticsAcceptedResponse:
    try:
        user = analytics_user(request, payload.profile_id)
        accepted_at = get_analytics_repository().heartbeat(
            payload,
            user,
        )
    except AnalyticsConsentError:
        raise HTTPException(status_code=403, detail="analytics_consent_required") from None
    except AnalyticsProfileOwnershipError as exc:
        raise HTTPException(status_code=404, detail="profile_not_found") from exc
    except AnalyticsOwnershipError as exc:
        raise HTTPException(status_code=409, detail="analytics_session_conflict") from exc
    except PersistenceError as exc:
        raise HTTPException(status_code=503, detail="analytics_unavailable") from exc
    return AnalyticsAcceptedResponse(accepted_at=accepted_at)


@billing_router.get("/status", response_model=BillingStatusResponse)
def billing_status(request: Request) -> BillingStatusResponse:
    user_id = getattr(request.state, "user_id", None)
    try:
        plan, status, period_end, entitled = get_analytics_repository().billing_snapshot(user_id)
        limited = bool(user_id) and not entitled and quota_enforced()
        quota = analysis_quota(
            owner_id=user_id, entitled=entitled, repository=get_persistence_repository() if limited else None
        )
    except PersistenceError as exc:
        raise HTTPException(status_code=503, detail="billing_unavailable") from exc
    provider = (os.environ.get("PAYMENT_PROVIDER") or "").strip().lower() or None
    # Store checkout opens only when the server can receive RevenueCat webhooks.
    checkout_available = revenuecat_configured()
    if entitled:
        message = "Pro를 이용하고 있어요. 구독 관리와 해지는 Google Play에서 할 수 있어요."
    elif checkout_available:
        message = "Google Play 결제로 Pro를 시작할 수 있어요."
    else:
        message = "베타 기간에는 무료로 이용할 수 있어요. 결제 연결 후 Pro를 열 예정이에요."
    return BillingStatusResponse(
        plan=plan,
        status=status,
        checkout_available=checkout_available,
        provider=provider,
        message=message,
        entitled=entitled,
        current_period_end=period_end,
        daily_analysis_limit=quota.limit,
        daily_analyses_used=quota.used,
    )
