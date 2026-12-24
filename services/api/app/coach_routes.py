from __future__ import annotations

import os
from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from app.coach_schemas import (
    BodyAnalysisConsent,
    BodyCheckInRequest,
    BodyCheckInResponse,
    CoachDashboardResponse,
    MealLogDeleteResponse,
    MealLogHistoryResponse,
    ProfileDeletionResponse,
    ProgressResponse,
    RepeatMealLogRequest,
    WeightLogRequest,
    WeightLogResponse,
    WellnessCheckInRequest,
    WellnessCheckInResponse,
    WeeklyCoachResponse,
    WorkoutPlanResponse,
    WorkoutHistoryResponse,
    WorkoutSessionRequest,
    WorkoutSessionResponse,
)
from app.schemas import ApiErrorDetail, SavedImpactResponse
from app.services.coach import (
    create_body_check_in,
    dashboard_today,
    delete_meal_log,
    meal_log_history,
    log_weight,
    log_wellness,
    progress,
    repeat_meal_log,
    weekly_coach,
)
from app.services.coach_common import CoachNotFoundError, CoachValidationError
from app.services.training import MAX_CUSTOM_EXERCISES, MAX_ROUTINES, current_plan, generate_workout_plan, log_workout_session, workout_history
from app.training_schemas import WorkoutPlanOptions
from app.services.coach_repository import CoachRepository, get_coach_repository
from app.services.diary import profile_meal_records
from app.services.analytics_repository import get_analytics_repository
from app.services.analysis_provider import AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError
from app.services.body_analysis_provider import get_body_analysis_provider
from app.services.image_uploads import ImageUploadError, resolve_analysis_image_reference
from app.services.persistence import PersistenceError, PersistenceRepository, get_persistence_repository
from app.services.storage import StorageConfigurationError, get_storage_adapter, is_write_once_object_key


router = APIRouter(prefix="/v1/profiles", tags=["coach"])


class CurrentProfileResponse(BaseModel):
    profile_id: str | None


def coach_repository() -> CoachRepository:
    try:
        return get_coach_repository()
    except PersistenceError as exc:
        raise _error(503, "persistence_unavailable", "코칭 데이터를 불러오지 못했어요.", True, "server") from exc


def meal_repository() -> PersistenceRepository:
    try:
        return get_persistence_repository()
    except PersistenceError as exc:
        raise _error(503, "persistence_unavailable", "식사 기록을 불러오지 못했어요.", True, "server") from exc


def authorized_coach_repository(
    profile_id: str,
    request: Request,
    repository: CoachRepository = Depends(coach_repository),
) -> CoachRepository:
    user_id = getattr(request.state, "user_id", None)
    if user_id:
        profile = repository.get_profile(profile_id)
        if profile is not None and profile.owner_id != user_id:
            raise _error(404, "profile_not_found", "프로필을 찾을 수 없어요.", False, "not_found")
    return repository


@router.get("/me", response_model=CurrentProfileResponse)
def get_current_profile(
    request: Request,
    repository: CoachRepository = Depends(coach_repository),
) -> CurrentProfileResponse:
    owner_id = getattr(request.state, "user_id", None)
    if not owner_id:
        return CurrentProfileResponse(profile_id=None)

    try:
        profile = next(reversed(repository.list_profiles_for_owner(owner_id)), None)
    except PersistenceError as exc:
        raise _persistence_error() from exc
    if profile is None:
        return CurrentProfileResponse(profile_id=None)
    return CurrentProfileResponse(profile_id=profile.profile_id)


@router.delete("/{profile_id}", response_model=ProfileDeletionResponse)
def delete_profile_data(
    profile_id: str,
    request: Request,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ProfileDeletionResponse:
    try:
        profile = repository.get_profile(profile_id)
        if profile is None:
            raise CoachNotFoundError("profile_not_found")

        owner_id = getattr(request.state, "user_id", None)
        body_image_ids = [item.image_upload_id for item in repository.list_body_check_ins(profile_id)]
        meal_logs = profile_meal_records(profile_id, repository, meals)
        image_records = meals.list_profile_image_uploads(
            profile_id,
            owner_id=owner_id,
            additional_image_upload_ids=body_image_ids,
        )
        storage = get_storage_adapter()
        erase = getattr(storage, "erase_account_object", None)
        # Validate the full deletion set before changing metadata or erasing any object.
        try:
            for image_record in image_records:
                if image_record.object_key and image_record.storage_provider != storage.provider:
                    raise StorageConfigurationError("storage_provider_mismatch")
                if image_record.storage_provider != "local":
                    if (
                        not owner_id or image_record.owner_id != owner_id
                        or image_record.owner_id != profile.owner_id or not image_record.object_key
                    ):
                        raise StorageConfigurationError("image_ownership_unverified")
                    if (
                        image_record.storage_provider != "r2"
                        or not is_write_once_object_key(image_record.object_key)
                        or not image_record.object_key.startswith(
                            f"uploads/{image_record.image_upload_id}/"
                        )
                        or not callable(erase)
                    ):
                        raise StorageConfigurationError("erasure_proof_unavailable")
                    namespace_method = getattr(storage, "storage_namespace", None)
                    namespace = namespace_method() if callable(namespace_method) else None
                    if (
                        not isinstance(namespace, str) or not namespace.strip()
                        or image_record.storage_namespace != namespace
                    ):
                        raise StorageConfigurationError("storage_namespace_unverified")
        except (StorageConfigurationError, OSError, ValueError):
            raise _error(
                503, "profile_image_verification_required",
                "사진의 소유권과 저장 위치를 확인해야 삭제할 수 있어요. 지원팀에 문의해 주세요.",
                False, "server",
            ) from None

        get_analytics_repository()
        meals.claim_profile_erasure(
            profile_id, owner_id=owner_id, expected_uploads=image_records,
            additional_image_upload_ids=body_image_ids,
        )
        for image_record in image_records:
            if image_record.object_key:
                if image_record.storage_provider == "local":
                    storage.delete_object(object_key=image_record.object_key)
                elif erase(object_key=image_record.object_key) is not True:
                    raise StorageConfigurationError("erasure_guard_unverified")

        meals.complete_profile_erasure(
            profile_id,
            owner_id=owner_id,
            additional_image_upload_ids=body_image_ids,
            expected_uploads=image_records,
        )
        return ProfileDeletionResponse(
            profile_id=profile_id,
            status="deleted",
            deleted_images=len(image_records),
            deleted_meal_logs=len(meal_logs),
        )
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except (StorageConfigurationError, OSError, ValueError) as exc:
        raise _error(503, "storage_delete_unavailable", "사진 삭제를 완료하지 못했어요. 잠시 후 다시 시도해 주세요.", True, "server") from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/dashboard/today", response_model=CoachDashboardResponse)
def get_dashboard(
    profile_id: str,
    logged_on: date | None = None,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> CoachDashboardResponse:
    try:
        return dashboard_today(profile_id, repository=repository, meal_repository=meals, logged_on=logged_on)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/meal-logs", response_model=MealLogHistoryResponse)
def get_meal_logs(
    profile_id: str,
    limit: int = Query(default=30, ge=1, le=100),
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> MealLogHistoryResponse:
    try:
        return meal_log_history(profile_id, repository=repository, meal_repository=meals, limit=limit)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.post("/{profile_id}/meal-logs/{meal_log_id}/repeat", response_model=SavedImpactResponse)
def repeat_saved_meal(
    profile_id: str,
    meal_log_id: str,
    payload: RepeatMealLogRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> SavedImpactResponse:
    try:
        return repeat_meal_log(
            profile_id,
            meal_log_id,
            payload,
            repository=repository,
            meal_repository=meals,
        )
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.delete("/{profile_id}/meal-logs/{meal_log_id}", response_model=MealLogDeleteResponse)
def delete_saved_meal(
    profile_id: str,
    meal_log_id: str,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> MealLogDeleteResponse:
    try:
        delete_meal_log(profile_id, meal_log_id, repository=repository, meal_repository=meals)
        return MealLogDeleteResponse(meal_log_id=meal_log_id, status="deleted")
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.post("/{profile_id}/weight-logs", response_model=WeightLogResponse)
def create_weight_log(
    profile_id: str,
    payload: WeightLogRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
) -> WeightLogResponse:
    try:
        return log_weight(profile_id, payload, repository=repository)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.post("/{profile_id}/wellness-check-ins", response_model=WellnessCheckInResponse)
def create_wellness_check_in(
    profile_id: str,
    payload: WellnessCheckInRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
) -> WellnessCheckInResponse:
    try:
        return log_wellness(profile_id, payload, repository=repository)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.post("/{profile_id}/body-check-ins", response_model=BodyCheckInResponse)
def create_body_photo_check_in(
    profile_id: str,
    payload: BodyCheckInRequest,
    request: Request,
    repository: CoachRepository = Depends(authorized_coach_repository),
    uploads: PersistenceRepository = Depends(meal_repository),
) -> BodyCheckInResponse:
    try:
        owner_id = getattr(request.state, "user_id", None)
        if not owner_id:
            raise _error(401, "authentication_required", "신체 사진을 기록하려면 로그인이 필요해요.", False, "validation")
        upload = uploads.get_image_upload(payload.image_upload_id)
        if upload is None or upload.owner_id != owner_id:
            raise _error(404, "image_upload_not_found", "업로드된 이미지를 찾을 수 없어요.", False, "not_found")
        if upload.upload_status != "ready":
            raise _error(400, "image_upload_not_ready", "이미지 업로드가 아직 완료되지 않았어요.", True, "validation")
        image_reference = resolve_analysis_image_reference(
            payload.image_upload_id,
            uploads,
            owner_id=owner_id,
        )
        provider = get_body_analysis_provider()
        analysis = provider.analyze(
            image_reference=image_reference,
            view=payload.view,
            has_previous=bool(repository.list_body_check_ins(profile_id)),
        )
        return create_body_check_in(
            profile_id,
            payload,
            repository=repository,
            analysis=analysis,
            consent=BodyAnalysisConsent(
                consented_at=datetime.now(UTC).isoformat(timespec="seconds"),
                provider=analysis.provider,
                model=provider.model_name,
                policy_version=os.environ.get("BODY_AI_CONSENT_POLICY_VERSION", "2026-07-23"),
            ),
        )
    except AnalysisProviderConfigurationError as exc:
        raise _error(503, "body_analysis_provider_unavailable", "신체 사진 분석 설정을 확인해 주세요.", False, "provider") from exc
    except StructuredOutputMalformedError as exc:
        raise _error(503, "body_analysis_output_malformed", "신체 사진 분석 결과를 확인하지 못했어요. 다시 시도해 주세요.", True, "provider") from exc
    except AnalysisProviderUnavailableError as exc:
        raise _error(503, "body_analysis_provider_unavailable", "신체 사진 분석 서비스가 응답하지 않아요. 잠시 후 다시 시도해 주세요.", True, "provider") from exc
    except ImageUploadError as exc:
        raise _error(400, exc.code, exc.message, exc.retryable, "validation") from exc
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.post("/{profile_id}/workout-plans/generate", response_model=WorkoutPlanResponse)
def create_workout_plan(
    profile_id: str,
    options: WorkoutPlanOptions | None = None,
    repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutPlanResponse:
    try:
        return generate_workout_plan(profile_id, repository=repository, options=options)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/workout-plan", response_model=WorkoutPlanResponse)
def get_workout_plan(
    profile_id: str,
    repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutPlanResponse:
    try:
        plan = current_plan(profile_id, repository=repository)
        if plan is None:
            raise CoachNotFoundError("workout_plan_not_found")
        return plan
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.post("/{profile_id}/workout-sessions", response_model=WorkoutSessionResponse)
def create_workout_session(
    profile_id: str,
    payload: WorkoutSessionRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutSessionResponse:
    try:
        return log_workout_session(profile_id, payload, repository=repository)
    except CoachValidationError as exc:
        raise _validation_error(exc) from exc
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/workout-history", response_model=WorkoutHistoryResponse)
def get_workout_history(
    profile_id: str,
    limit: int = Query(default=6, ge=1, le=100),
    repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutHistoryResponse:
    try:
        return workout_history(profile_id, repository=repository, limit=limit)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/progress", response_model=ProgressResponse)
def get_progress(
    profile_id: str,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ProgressResponse:
    try:
        return progress(profile_id, repository=repository, meal_repository=meals)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/weekly-coach", response_model=WeeklyCoachResponse)
def get_weekly_coach(
    profile_id: str,
    logged_on: date | None = None,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> WeeklyCoachResponse:
    try:
        return weekly_coach(profile_id, repository=repository, meal_repository=meals, logged_on=logged_on)
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


def _not_found(exc: CoachNotFoundError) -> HTTPException:
    code = str(exc)
    messages = {
        "profile_not_found": "프로필을 찾을 수 없어요. 온보딩을 다시 완료해 주세요.",
        "workout_plan_not_found": "운동 계획을 찾을 수 없어요. 새 계획을 만들어 주세요.",
        "workout_day_not_found": "운동 일정을 찾을 수 없어요. 계획을 다시 확인해 주세요.",
        "workout_exercise_not_found": "운동 계획에 없는 종목이 포함되어 있어요. 계획을 다시 불러와 주세요.",
        "meal_log_not_found": "식사 기록을 찾을 수 없어요. 목록을 새로 불러와 주세요.",
        "exercise_not_found": "운동을 찾을 수 없어요. 목록을 새로 불러와 주세요.",
        "routine_not_found": "루틴을 찾을 수 없어요. 목록을 새로 불러와 주세요.",
        "workout_session_not_found": "운동 기록을 찾을 수 없어요. 목록을 새로 불러와 주세요.",
    }
    return _error(404, code, messages.get(code, "요청한 코칭 데이터를 찾을 수 없어요."), False, "not_found")


def _persistence_error() -> HTTPException:
    return _error(503, "persistence_unavailable", "코칭 데이터를 저장하지 못했어요. 다시 시도해 주세요.", True, "server")


def _validation_error(exc: CoachValidationError) -> HTTPException:
    code = str(exc)
    messages = {
        "workout_performance_not_completed": "수행값은 완료로 체크한 운동에만 기록할 수 있어요.",
        "workout_performance_duplicate": "같은 종목이 두 번 포함되어 있어요.",
        "workout_set_measure_invalid": "이 종목의 기록 단위(횟수 또는 시간)를 다시 확인해 주세요.",
        "exercise_name_taken": "같은 이름의 운동이 이미 있어요.",
        "exercise_measure_mismatch": "이 운동에 맞는 목표 단위(회, 초, 분)로 적어 주세요.",
        "custom_exercise_limit_reached": f"내 운동은 {MAX_CUSTOM_EXERCISES}개까지 만들 수 있어요.",
        "routine_limit_reached": f"루틴은 {MAX_ROUTINES}개까지 만들 수 있어요.",
    }
    return _error(422, code, messages.get(code, "입력값을 다시 확인해 주세요."), False, "validation")


def _error(status: int, code: str, message: str, retryable: bool, kind: str) -> HTTPException:
    detail = ApiErrorDetail(code=code, message=message, retryable=retryable, kind=kind)
    return HTTPException(status_code=status, detail=detail.model_dump())
