from __future__ import annotations

import json
import os
from collections.abc import Mapping
from datetime import UTC, datetime
from secrets import compare_digest
from time import monotonic
from typing import Literal
from uuid import NAMESPACE_URL, uuid4, uuid5

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from app.schemas import (
    ApiErrorDetail,
    AnalysisJobCreateResponse,
    AnalysisJobRequest,
    AnalysisJobResponse,
    ClarificationRequest,
    ClarificationResponse,
    DashboardTodayResponse,
    HealthResponse,
    ImageUploadCompleteRequest,
    ImageUploadPresignRequest,
    ImageUploadPresignResponse,
    ImageUploadRequest,
    ImageUploadResponse,
    MealLogRequest,
    OnboardingRequest,
    OnboardingResponse,
    ReadyDependencyResponse,
    ReadyResponse,
    RetentionCleanupResponse,
    SavedImpactResponse,
)
from app.chat_routes import router as chat_router
from app.coach_routes import router as coach_router
from app.diary_routes import router as diary_router
from app.training_routes import router as training_router
from app.admin_routes import router as admin_router
from app.public_routes import router as public_router
from app.landing_routes import WEB_DIRECTORY, router as landing_router
from app.recruitment_routes import router as recruitment_router
from app.privacy_routes import consent_error, current_consent, router as privacy_router
from app.account_routes import (
    account_deletion_gate,
    apple_notification_router,
    router as account_router,
    worker_router as account_worker_router,
)
from app.analytics_routes import billing_router, router as analytics_router
from app.billing_routes import webhook_router as billing_webhook_router
from app.services.analysis_provider import (
    AnalysisProviderConfigurationError,
    AnalysisProviderDryRunError,
    AnalysisProviderUnavailableError,
    StructuredOutputMalformedError,
    failed_analysis_job,
    get_analysis_provider,
)
from app.services.analysis_results import apply_manual_nutrition_override, apply_persisted_clarification, save_persisted_meal
from app.services.analytics_repository import get_analytics_repository
from app.services.analysis_quota import LIMIT_REACHED_CODE, analysis_quota, limit_reached_message, quota_enforced
from app.services.account_deletion import AccountDeletionError, run_account_deletion_jobs
from app.services.image_uploads import ImageUploadError, complete_presigned_image_upload, create_mock_image_upload, create_presigned_image_upload, resolve_analysis_image_reference, resolve_image_reference
from app.services.image_retention import cleanup_expired_image_uploads
from app.services.mock_analysis import get_mock_dashboard_today
from app.services.persistence import PersistenceError, PersistenceRepository, get_persistence_repository
from app.services.storage import StorageConfigurationError, get_storage_adapter, get_storage_readiness
from app.services.targets import calculate_initial_target
from app.services.coach_common import CoachNotFoundError
from app.services.coach import create_profile, merge_profile_meal_impact
from app.services.coach_repository import get_coach_repository
from app.services.auth import AuthConfigurationError, AuthenticationError, authenticate_bearer_token, authentication_required
from app.services.recruitment import cleanup_expired_recruitment
from app.services.recruitment_repository import RecruitmentPersistenceError

ApiErrorKind = Literal["provider", "validation", "not_found", "server", "unknown"]
DEFAULT_CORS_ALLOWED_ORIGINS = (
    "http://localhost:8081",
    "http://127.0.0.1:8081",
    "http://localhost:3016",
    "http://127.0.0.1:3016",
    "http://localhost:3017",
    "http://127.0.0.1:3017",
)


def get_cors_allowed_origins(environ: Mapping[str, str] | None = None) -> list[str]:
    env = environ if environ is not None else os.environ
    raw_value = env.get("CORS_ALLOWED_ORIGINS")
    origins = (
        [origin for origin in (value.strip() for value in raw_value.split(",")) if origin]
        if raw_value else list(DEFAULT_CORS_ALLOWED_ORIGINS)
    )
    admin_origin = (env.get("ADMIN_FRONTEND_ORIGIN") or "").strip().rstrip("/")
    if admin_origin and admin_origin not in origins:
        origins.append(admin_origin)
    return origins


app = FastAPI(
    title="Trust-First AI Nutrition Logger API",
    version="0.1.0",
)
app.include_router(coach_router)
app.include_router(diary_router)
app.include_router(training_router)
app.include_router(chat_router)
app.include_router(analytics_router)
app.include_router(billing_router)
app.include_router(billing_webhook_router)
app.include_router(admin_router)
app.include_router(public_router)
app.include_router(privacy_router)
app.include_router(account_router)
app.include_router(account_worker_router)
app.include_router(apple_notification_router)
app.include_router(landing_router)
app.include_router(recruitment_router)
app.mount("/beta-assets", StaticFiles(directory=WEB_DIRECTORY / "assets"), name="beta-assets")


@app.middleware("http")
async def optional_authentication(request: Request, call_next):
    protected = request.url.path.startswith("/v1/") or request.url.path.startswith("/image-uploads/")
    if not protected or request.method == "OPTIONS":
        return await call_next(request)
    try:
        user = authenticate_bearer_token(request.headers.get("Authorization"))
        request.state.user_id = user.user_id if user else None
        request.state.auth_user = user
        blocked = account_deletion_gate(request)
        if blocked is not None:
            return blocked
    except AuthenticationError:
        detail = ApiErrorDetail(code="authentication_required", message="로그인이 필요해요.", retryable=False, kind="validation")
        return JSONResponse(status_code=401, content={"detail": detail.model_dump()})
    except AuthConfigurationError:
        detail = ApiErrorDetail(code="auth_unavailable", message="로그인 설정을 확인해 주세요.", retryable=False, kind="server")
        return JSONResponse(status_code=503, content={"detail": detail.model_dump()})
    if request.method in {"POST", "PUT", "PATCH"} and "json" in request.headers.get("content-type", "") and b"\\u0000" in await request.body():
        # PostgreSQL cannot read this character back as JSON, so one such row would break shared queries.
        detail = ApiErrorDetail(code="invalid_text", message="쓸 수 없는 문자가 들어 있어요.", retryable=False, kind="validation")
        return JSONResponse(status_code=422, content={"detail": detail.model_dump()})
    path = request.url.path.rstrip("/")
    feature_request = (
        request.method != "DELETE"
        and not (request.method == "GET" and path == "/v1/profiles/me")
        and any(
            path == prefix or path.startswith(prefix + "/")
            for prefix in (
                "/v1/onboarding", "/v1/dashboard", "/v1/profiles", "/v1/image-uploads",
                "/image-uploads", "/v1/analysis-jobs", "/v1/meal-logs",
            )
        )
    )
    if user is not None and feature_request:
        try:
            underage = await run_in_threadpool(lambda: get_coach_repository().has_underage_profile(user.user_id))
        except (PersistenceError, OSError):
            detail = ApiErrorDetail(
                code="age_eligibility_unavailable", message="이용 가능 연령을 확인할 수 없어요. 잠시 후 다시 시도해 주세요.",
                retryable=True, kind="server",
            )
            return JSONResponse(status_code=503, content={"detail": detail.model_dump()})
        if underage:
            detail = ApiErrorDetail(
                code="age_restricted", message="이 서비스는 만 18세 이상만 이용할 수 있어요.",
                retryable=False, kind="validation",
            )
            return JSONResponse(status_code=403, content={"detail": detail.model_dump()})
    analytics_request = path.startswith("/v1/analytics/") and request.method == "POST"
    if authentication_required() and user is not None and (feature_request or analytics_request):
        try:
            consent = await run_in_threadpool(current_consent, user.user_id)
        except PersistenceError:
            return JSONResponse(status_code=503, content={
                "detail": consent_error("privacy_consent_unavailable", unavailable=True),
            })
        code = None
        if not consent.health_data_consent:
            code = "health_data_consent_required"
        elif analytics_request and not consent.analytics_consent:
            code = "analytics_consent_required"
        if code:
            return JSONResponse(status_code=403, content={"detail": consent_error(code)})
    return await call_next(request)


# Register CORS last so it also wraps early access-gate responses.
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_cors_allowed_origins(),
    allow_methods=["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"],
    allow_headers=["*"],
)


def api_error(*, status_code: int, code: str, message: str, retryable: bool, kind: ApiErrorKind) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail=ApiErrorDetail(code=code, message=message, retryable=retryable, kind=kind).model_dump(),
    )


def provider_unavailable_error() -> HTTPException:
    return api_error(
        status_code=503,
        code="analysis_provider_unavailable",
        message="분석 제공자를 사용할 수 없어요. 로컬 mock 설정을 확인해 주세요.",
        retryable=False,
        kind="provider",
    )


def provider_dry_run_error() -> HTTPException:
    return api_error(
        status_code=503,
        code="analysis_provider_dry_run",
        message="실제 AI 분석 호출은 아직 비활성화되어 있어요. 로컬 mock 설정을 확인해 주세요.",
        retryable=False,
        kind="provider",
    )


def malformed_output_error() -> HTTPException:
    return api_error(
        status_code=503,
        code="analysis_output_malformed",
        message="분석 결과 형식이 올바르지 않아 다시 시도해야 해요.",
        retryable=True,
        kind="provider",
    )


def persistence_unavailable_error() -> HTTPException:
    return api_error(
        status_code=503,
        code="persistence_unavailable",
        message="로컬 저장소를 사용할 수 없어요. API 설정을 확인한 뒤 다시 시도해 주세요.",
        retryable=True,
        kind="server",
    )


def image_upload_error(exc: ImageUploadError) -> HTTPException:
    if exc.code == "image_upload_not_found":
        return api_error(status_code=404, code=exc.code, message=exc.message, retryable=False, kind="not_found")
    if exc.code == "image_upload_object_missing":
        return api_error(status_code=409, code=exc.code, message=exc.message, retryable=True, kind="validation")
    return api_error(
        status_code=400 if not exc.retryable else 503,
        code=exc.code,
        message=exc.message,
        retryable=exc.retryable,
        kind="validation" if not exc.retryable else "server",
    )


def provider_error_from_exception(exc: Exception) -> HTTPException:
    if isinstance(exc, StructuredOutputMalformedError):
        return malformed_output_error()
    if isinstance(exc, AnalysisProviderDryRunError):
        return provider_dry_run_error()
    if isinstance(exc, AnalysisProviderUnavailableError):
        return api_error(
            status_code=503,
            code="analysis_provider_unavailable",
            message="AI 분석 서비스가 응답하지 않아요. 잠시 후 다시 시도해 주세요.",
            retryable=True,
            kind="provider",
        )
    return provider_unavailable_error()


def persistence_repository() -> PersistenceRepository:
    try:
        return get_persistence_repository()
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, _exc: RequestValidationError) -> JSONResponse:
    detail = ApiErrorDetail(
        code="validation_error",
        message="요청 형식이 올바르지 않아요. 입력값을 확인해 주세요.",
        retryable=False,
        kind="validation",
    )
    return JSONResponse(status_code=422, content={"detail": detail.model_dump()})


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok", service="cal-ai-api")


@app.get("/ready", response_model=ReadyResponse)
def ready() -> ReadyResponse:
    database_status = ReadyDependencyResponse(status="ok", provider="sqlite-or-postgres")
    try:
        get_persistence_repository().check_ready()
        get_analytics_repository().check_ready()
    except PersistenceError:
        database_status = ReadyDependencyResponse(status="degraded", provider="sqlite-or-postgres", message="database unavailable")

    storage_readiness = get_storage_readiness()
    storage_status = ReadyDependencyResponse(
        status=storage_readiness.status,
        provider=storage_readiness.provider,
        message=storage_readiness.message,
    )
    provider_name = os.environ.get("AI_PROVIDER", "mock").strip().lower() or "mock"
    if provider_name == "mock":
        ai_status = ReadyDependencyResponse(status="ok", provider="mock", message="deterministic mock analysis enabled")
    elif provider_name == "openai" and (os.environ.get("AI_MODEL_VISION") or "").startswith("sk-"):
        ai_status = ReadyDependencyResponse(
            status="misconfigured",
            provider="openai",
            message="OpenAI vision model is invalid",
        )
    elif provider_name == "openai" and os.environ.get("AI_PROVIDER_API_KEY"):
        ai_status = ReadyDependencyResponse(
            status="ok",
            provider="openai",
            message="vision model configured",
        )
    elif provider_name == "openai":
        ai_status = ReadyDependencyResponse(status="misconfigured", provider="openai", message="OpenAI API key is missing")
    else:
        ai_status = ReadyDependencyResponse(status="misconfigured", provider=provider_name, message="unsupported AI provider")
    body_provider = os.environ.get("BODY_AI_PROVIDER", "mock").strip().lower() or "mock"
    if body_provider == "mock":
        body_ai_status = ReadyDependencyResponse(status="ok", provider="mock", message="safe deterministic body observations enabled")
    elif body_provider == "openai" and (os.environ.get("AI_MODEL_VISION") or "").startswith("sk-"):
        body_ai_status = ReadyDependencyResponse(status="misconfigured", provider="openai", message="OpenAI vision model is invalid")
    elif body_provider == "openai" and os.environ.get("AI_PROVIDER_API_KEY"):
        body_ai_status = ReadyDependencyResponse(status="ok", provider="openai", message="consent-gated vision model configured")
    elif body_provider == "openai":
        body_ai_status = ReadyDependencyResponse(status="misconfigured", provider="openai", message="OpenAI API key is missing")
    else:
        body_ai_status = ReadyDependencyResponse(status="misconfigured", provider=body_provider, message="unsupported body AI provider")

    auth_provider = os.environ.get("AUTH_PROVIDER", "disabled").strip().lower() or "disabled"
    auth_algorithm = (os.environ.get("SUPABASE_JWT_ALGORITHM") or "").strip().upper()
    if auth_provider == "disabled":
        auth_status = ReadyDependencyResponse(
            status="misconfigured" if authentication_required() else "disabled",
            provider="disabled",
            message="production authentication is required" if authentication_required() else "anonymous MVP mode",
        )
    elif (
        auth_provider == "supabase"
        and (os.environ.get("SUPABASE_URL") or "").startswith("https://")
        and auth_algorithm in {"RS256", "ES256"}
    ):
        auth_status = ReadyDependencyResponse(
            status="ok",
            provider="supabase",
            message=f"asymmetric {auth_algorithm} JWKS verification configured",
        )
    elif auth_provider == "supabase":
        auth_status = ReadyDependencyResponse(
            status="misconfigured",
            provider="supabase",
            message="Supabase URL and an asymmetric RS256 or ES256 signing key are required",
        )
    else:
        auth_status = ReadyDependencyResponse(status="misconfigured", provider=auth_provider, message="unsupported auth provider")
    admin_enabled = os.environ.get("ADMIN_DASHBOARD_ENABLED", "false").strip().lower() == "true"
    admin_url = (os.environ.get("ADMIN_SUPABASE_URL") or "").strip()
    admin_algorithm = (os.environ.get("ADMIN_SUPABASE_JWT_ALGORITHM") or "").strip().upper()
    if not admin_enabled:
        admin_status = ReadyDependencyResponse(status="disabled", provider="disabled", message="separate admin app is disabled")
    elif (
        admin_url.startswith("https://")
        and admin_algorithm in {"RS256", "ES256"}
        and (os.environ.get("ADMIN_USER_IDS") or "").strip()
        and (os.environ.get("ADMIN_LOGIN_USERNAME") or "").strip()
        and (os.environ.get("ADMIN_LOGIN_EMAIL") or "").strip()
        and (os.environ.get("ADMIN_SUPABASE_PUBLISHABLE_KEY") or "").strip()
    ):
        admin_status = ReadyDependencyResponse(status="ok", provider="supabase", message="dedicated admin allowlist configured")
    else:
        admin_status = ReadyDependencyResponse(
            status="misconfigured",
            provider="supabase",
            message="admin auth, owner allowlist, and server-side login configuration are required",
        )
    dependencies = (database_status, storage_status, ai_status, body_ai_status)
    if auth_provider != "disabled" or authentication_required():
        dependencies += (auth_status,)
    if admin_enabled:
        dependencies += (admin_status,)
    overall_status = "ok" if all(item.status == "ok" for item in dependencies) else "degraded"
    return ReadyResponse(
        status=overall_status,
        service="cal-ai-api",
        database=database_status,
        storage=storage_status,
        ai=ai_status,
        body_ai=body_ai_status,
        auth=auth_status,
        admin=admin_status,
    )


@app.get("/internal/cleanup-images", response_model=RetentionCleanupResponse)
def cleanup_expired_images(
    request: Request,
) -> RetentionCleanupResponse:
    started_at = monotonic()
    expected_secret = os.environ.get("CRON_SECRET", "")
    provided = request.headers.get("Authorization", "")
    if not expected_secret or not compare_digest(provided, f"Bearer {expected_secret}"):
        raise api_error(
            status_code=401,
            code="cleanup_unauthorized",
            message="정리 작업을 실행할 권한이 없어요.",
            retryable=False,
            kind="validation",
        )

    # Independent beta-only cleanup must run even if image/account providers fail.
    beta_cleanup_failed = False
    try:
        cleanup_expired_recruitment()
    except RecruitmentPersistenceError:
        beta_cleanup_failed = True

    deadline = started_at + 45
    account_failed = False
    if os.environ.get("ACCOUNT_DELETION_WORKER_ENABLED", "false").strip().lower() == "true":
        # Reserve account progress and leave 20s for two-call retention erasure/checkpoints.
        remaining = min(25, deadline - monotonic() - 20)
        if remaining < 20:
            account_failed = True
        else:
            try:
                jobs = run_account_deletion_jobs(max_jobs=3, max_objects=5, budget_seconds=remaining)
                account_failed = bool(jobs["failed"])
            except (AccountDeletionError, PersistenceError):
                account_failed = True

    deleted_images = 0
    # Cron authentication must not implicitly authorize a production-wide photo sweep.
    if os.environ.get("IMAGE_RETENTION_ENABLED", "false").strip().lower() == "true":
        try:
            repository = get_persistence_repository()
            deleted_images = cleanup_expired_image_uploads(
                repository, storage_factory=get_storage_adapter,
                now_iso=datetime.now(UTC).isoformat(timespec="seconds"), deadline=deadline, clock=monotonic,
            )
        except PersistenceError:
            raise persistence_unavailable_error() from None
        except (StorageConfigurationError, OSError, ValueError):
            raise api_error(
                status_code=503,
                code="storage_cleanup_unavailable",
                message="사진 보관 기간 정리를 완료하지 못했어요.",
                retryable=True,
                kind="server",
            ) from None
    if beta_cleanup_failed:
        raise api_error(
            status_code=503, code="recruitment_cleanup_unavailable",
            message="베타 신청 보관 기간 정리를 완료하지 못했어요.",
            retryable=True, kind="server",
        ) from None
    if account_failed:
        raise api_error(
            status_code=503, code="account_deletion_cleanup_unavailable",
            message="계정 삭제 정리를 완료하지 못했어요. 서버 작업을 다시 확인해 주세요.",
            retryable=True, kind="server",
        ) from None
    return RetentionCleanupResponse(status="ok", deleted_images=deleted_images)


@app.post("/v1/onboarding", response_model=OnboardingResponse)
def create_onboarding(payload: OnboardingRequest, request: Request) -> OnboardingResponse:
    target, warnings = calculate_initial_target(payload)
    profile_id = str(uuid4())
    try:
        create_profile(
            profile_id=profile_id,
            owner_id=getattr(request.state, "user_id", None),
            onboarding=payload,
            target=target,
            repository=get_coach_repository(),
        )
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc
    return OnboardingResponse(profile_id=profile_id, target=target, warnings=warnings)


@app.get("/v1/dashboard/today", response_model=DashboardTodayResponse)
def dashboard_today() -> DashboardTodayResponse:
    return get_mock_dashboard_today()


@app.post("/v1/image-uploads", response_model=ImageUploadResponse)
def create_image_upload(
    payload: ImageUploadRequest,
    request: Request,
    repository: PersistenceRepository = Depends(persistence_repository),
) -> ImageUploadResponse:
    try:
        return create_mock_image_upload(
            payload,
            repository=repository,
            owner_id=getattr(request.state, "user_id", None),
        )
    except ImageUploadError as exc:
        raise image_upload_error(exc) from exc
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc


@app.post("/image-uploads/presign", response_model=ImageUploadPresignResponse)
def presign_image_upload(payload: ImageUploadPresignRequest, request: Request) -> ImageUploadPresignResponse:
    try:
        return create_presigned_image_upload(payload, owner_id=getattr(request.state, "user_id", None))
    except ImageUploadError as exc:
        raise image_upload_error(exc) from exc
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc


@app.post("/image-uploads/complete", response_model=ImageUploadResponse)
def complete_image_upload(
    payload: ImageUploadCompleteRequest,
    request: Request,
    repository: PersistenceRepository = Depends(persistence_repository),
) -> ImageUploadResponse:
    try:
        return complete_presigned_image_upload(
            payload,
            repository=repository,
            owner_id=getattr(request.state, "user_id", None),
        )
    except ImageUploadError as exc:
        raise image_upload_error(exc) from exc
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc


@app.post("/v1/analysis-jobs", response_model=AnalysisJobCreateResponse)
def create_analysis_job(
    payload: AnalysisJobRequest,
    request: Request,
    repository: PersistenceRepository = Depends(persistence_repository),
) -> AnalysisJobCreateResponse:
    try:
        owner_id = getattr(request.state, "user_id", None)
        if payload.profile_id:
            profile = get_coach_repository().get_profile(payload.profile_id)
            if profile is None or (owner_id and profile.owner_id != owner_id):
                raise api_error(
                    status_code=404,
                    code="profile_not_found",
                    message="프로필을 찾을 수 없어요.",
                    retryable=False,
                    kind="not_found",
                )
        if owner_id and quota_enforced():
            _, _, _, entitled = get_analytics_repository().billing_snapshot(owner_id)
            quota = analysis_quota(owner_id=owner_id, entitled=entitled, repository=repository)
            if quota.exhausted:
                raise api_error(
                    status_code=429,
                    code=LIMIT_REACHED_CODE,
                    message=limit_reached_message(quota.limit or 0),
                    retryable=False,
                    kind="validation",
                )
        stored_image_reference = resolve_image_reference(
            payload.image_upload_id,
            repository=repository,
            owner_id=owner_id,
        )
        provider = get_analysis_provider()
        response = provider.create_job(payload)
        if owner_id:
            response = response.model_copy(update={"analysis_job_id": f"{response.analysis_job_id}-{uuid4()}"})
        repository.save_analysis_job(
            payload=payload,
            image_reference=stored_image_reference,
            create_response=response,
            owner_id=owner_id,
        )
        if provider.processes_jobs_synchronously:
            try:
                analysis_response = provider.analyze(
                    job_id=response.analysis_job_id,
                    payload=payload,
                    image_reference=resolve_analysis_image_reference(
                        payload.image_upload_id,
                        repository=repository,
                        owner_id=owner_id,
                    ),
                )
                repository.save_analysis_job_response(analysis_response)
            except (AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError) as exc:
                repository.save_analysis_job_response(
                    failed_analysis_job(
                        response.analysis_job_id,
                        code="analysis_provider_failed",
                        message="사진 분석을 완료하지 못했어요. 다시 시도해 주세요.",
                    )
                )
                raise exc
        return response
    except ImageUploadError as exc:
        raise image_upload_error(exc) from exc
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc
    except (AnalysisProviderConfigurationError, AnalysisProviderDryRunError, AnalysisProviderUnavailableError, StructuredOutputMalformedError) as exc:
        raise provider_error_from_exception(exc) from exc


@app.get("/v1/analysis-jobs/{job_id}", response_model=AnalysisJobResponse)
def analysis_job(
    job_id: str,
    request: Request,
    repository: PersistenceRepository = Depends(persistence_repository),
) -> AnalysisJobResponse:
    try:
        provider = get_analysis_provider()
        record = repository.get_analysis_job(job_id)
        owner_id = getattr(request.state, "user_id", None)
        if owner_id and (record is None or record.owner_id != owner_id):
            raise api_error(
                status_code=404,
                code="analysis_job_not_found",
                message="분석 작업을 찾을 수 없어요. 사진을 다시 분석해 주세요.",
                retryable=False,
                kind="not_found",
            )
        if record and record.response:
            return record.response
        if provider.uses_persisted_result_operations:
            raise api_error(
                status_code=404,
                code="analysis_job_not_found",
                message="분석 작업을 찾을 수 없어요. 사진을 다시 분석해 주세요.",
                retryable=False,
                kind="not_found",
            )
        response = provider.get_job(job_id)
        repository.save_analysis_job_response(response)
        return response
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc
    except (AnalysisProviderConfigurationError, AnalysisProviderDryRunError, AnalysisProviderUnavailableError, StructuredOutputMalformedError) as exc:
        raise provider_error_from_exception(exc) from exc


@app.post("/v1/analysis-jobs/{job_id}/clarifications", response_model=ClarificationResponse)
def clarify_analysis_job(
    job_id: str,
    payload: ClarificationRequest,
    request: Request,
    repository: PersistenceRepository = Depends(persistence_repository),
) -> ClarificationResponse:
    try:
        provider = get_analysis_provider()
        record = repository.get_analysis_job(job_id)
        owner_id = getattr(request.state, "user_id", None)
        if owner_id and (record is None or record.owner_id != owner_id):
            raise api_error(
                status_code=404,
                code="analysis_job_not_found",
                message="분석 결과를 찾을 수 없어요. 사진을 다시 분석해 주세요.",
                retryable=False,
                kind="not_found",
            )
        if provider.uses_persisted_result_operations and record and record.response and record.response.result:
            try:
                response = apply_persisted_clarification(record.response.result, payload)
            except ValueError as exc:
                raise api_error(status_code=422, code="clarification_answer_invalid", message="현재 확인 질문의 선택지 중 하나를 골라 주세요.", retryable=False, kind="validation") from exc
        elif provider.uses_persisted_result_operations:
            raise api_error(
                status_code=404,
                code="analysis_job_not_found",
                message="분석 결과를 찾을 수 없어요. 사진을 다시 분석해 주세요.",
                retryable=False,
                kind="not_found",
            )
        else:
            response = provider.apply_clarification(job_id, payload)
        repository.save_clarification(analysis_job_id=job_id, payload=payload, response=response)
        return response
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc
    except (AnalysisProviderConfigurationError, AnalysisProviderDryRunError, AnalysisProviderUnavailableError, StructuredOutputMalformedError) as exc:
        raise provider_error_from_exception(exc) from exc


@app.post("/v1/meal-logs", response_model=SavedImpactResponse)
def create_meal_log(
    payload: MealLogRequest,
    request: Request,
    repository: PersistenceRepository = Depends(persistence_repository),
) -> SavedImpactResponse:
    try:
        provider = get_analysis_provider()
        record = repository.get_analysis_job(payload.analysis_job_id)
        user_id = getattr(request.state, "user_id", None)
        if user_id and (record is None or record.owner_id != user_id):
            raise api_error(
                status_code=404,
                code="analysis_job_not_found",
                message="저장할 분석 결과를 찾을 수 없어요.",
                retryable=False,
                kind="not_found",
            )
        stored_result = record.response.result if record and record.response and record.response.result else None
        meal_log_id = f"meal-log-{uuid5(NAMESPACE_URL, json.dumps([user_id, payload.profile_id, payload.idempotency_key]))}" if payload.idempotency_key else None
        existing = repository.get_meal_log(meal_log_id) if meal_log_id else None
        if existing:
            if existing.request != payload:
                raise api_error(status_code=409, code="meal_already_saved", message="이 식사는 이미 저장됐어요. 홈에서 저장된 기록을 확인해 주세요.", retryable=False, kind="validation")
            return existing.response
        if stored_result and not stored_result.detected_foods and not payload.nutrition_override:
            raise api_error(status_code=422, code="meal_not_detected", message="사진에서 음식을 확인하지 못했어요. 음식 사진을 다시 선택하거나 영양값을 직접 확인해 주세요.", retryable=False, kind="validation")
        if payload.nutrition_override and stored_result:
            if payload.result_id != stored_result.id:
                raise api_error(
                    status_code=409,
                    code="analysis_result_mismatch",
                    message="저장하려는 결과가 최신 분석 결과와 일치하지 않아요.",
                    retryable=False,
                    kind="validation",
                )
            response = save_persisted_meal(
                apply_manual_nutrition_override(stored_result, payload.nutrition_override),
                payload,
            )
        elif provider.uses_persisted_result_operations and stored_result:
            if payload.result_id != stored_result.id:
                raise api_error(
                    status_code=409,
                    code="analysis_result_mismatch",
                    message="저장하려는 결과가 최신 분석 결과와 일치하지 않아요.",
                    retryable=False,
                    kind="validation",
                )
            response = save_persisted_meal(stored_result, payload)
        elif provider.uses_persisted_result_operations:
            raise api_error(
                status_code=404,
                code="analysis_job_not_found",
                message="저장할 분석 결과를 찾을 수 없어요.",
                retryable=False,
                kind="not_found",
            )
        else:
            response = provider.save_meal(payload)
        if payload.profile_id:
            coach_repository = get_coach_repository()
            profile = coach_repository.get_profile(payload.profile_id)
            if user_id and (profile is None or profile.owner_id != user_id):
                raise api_error(
                    status_code=404,
                    code="profile_not_found",
                    message="프로필을 찾을 수 없어요.",
                    retryable=False,
                    kind="not_found",
                )
            meal_log_id = meal_log_id or f"meal-log-{uuid4()}"
            response = merge_profile_meal_impact(
                payload.profile_id,
                payload,
                response,
                repository=coach_repository,
                meal_repository=repository,
                meal_log_id=meal_log_id,
            )
        saved = repository.save_meal_log(payload=payload, response=response, meal_log_id=meal_log_id)
        if saved.request != payload:
            raise api_error(status_code=409, code="meal_already_saved", message="이 식사는 이미 저장됐어요. 홈에서 저장된 기록을 확인해 주세요.", retryable=False, kind="validation")
        return saved.response
    except CoachNotFoundError as exc:
        raise api_error(
            status_code=404,
            code=str(exc),
            message="프로필을 찾을 수 없어요.",
            retryable=False,
            kind="not_found",
        ) from exc
    except PersistenceError as exc:
        raise persistence_unavailable_error() from exc
    except (AnalysisProviderConfigurationError, AnalysisProviderDryRunError, AnalysisProviderUnavailableError, StructuredOutputMalformedError) as exc:
        raise provider_error_from_exception(exc) from exc
