from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date

from fastapi import APIRouter, Depends, Query

from app.coach_routes import _error, _not_found, _persistence_error, authorized_coach_repository, meal_repository
from app.coach_schemas import CoachDashboardResponse
from app.diary_schemas import (
    DirectMealRequest,
    FastingResponse,
    FastingStartRequest,
    FastingUpdateRequest,
    FavoriteMeal,
    FavoriteMealRequest,
    MealLibraryResponse,
    MealUpdateRequest,
    NutritionTrendResponse,
    ProfileSettingsResponse,
    TargetUpdateRequest,
    WaterDay,
    WaterGoalRequest,
    WaterLogRequest,
)
from app.schemas import OnboardingRequest, SavedImpactResponse
from app.services import diary
from app.services.coach import dashboard_today, direct_meal_impact, meal_facts
from app.services.coach_common import CoachNotFoundError, korea_today, require_profile
from app.services.coach_repository import CoachRepository
from app.services.persistence import PersistenceError, PersistenceRepository

router = APIRouter(prefix="/v1/profiles", tags=["diary"])

_NOT_FOUND = {
    "meal_log_not_found": "식사 기록을 찾을 수 없어요. 목록을 새로 불러와 주세요.",
    "favorite_not_found": "저장한 식사를 찾을 수 없어요.",
    "water_log_not_found": "물 기록을 찾을 수 없어요.",
    "fasting_not_found": "단식 기록을 찾을 수 없어요.",
}
_CONFLICT = {
    "favorite_limit_reached": f"내 식사는 {diary.MAX_FAVORITES}개까지 저장할 수 있어요.",
    "fasting_already_started": "이미 진행 중인 단식이 있어요.",
    "fasting_time_invalid": "단식 시간을 다시 확인해 주세요.",
}


@contextmanager
def diary_errors() -> Iterator[None]:
    try:
        yield
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except diary.DiaryNotFoundError as exc:
        raise _error(404, str(exc), _NOT_FOUND.get(str(exc), "기록을 찾을 수 없어요."), False, "not_found") from exc
    except diary.DiaryConflictError as exc:
        raise _error(409, str(exc), _CONFLICT.get(str(exc), "입력값을 다시 확인해 주세요."), False, "validation") from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.post("/{profile_id}/direct-meals", response_model=SavedImpactResponse)
def create_direct_meal(
    profile_id: str,
    payload: DirectMealRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> SavedImpactResponse:
    with diary_errors():
        require_profile(profile_id, repository)
        saved = diary.save_direct_meal(profile_id, payload, repository=repository)
        return direct_meal_impact(profile_id, saved.logged_on, repository=repository, meal_repository=meals, meal_log_id=saved.id)


@router.patch("/{profile_id}/meal-logs/{meal_log_id}", response_model=CoachDashboardResponse)
def edit_meal(
    profile_id: str,
    meal_log_id: str,
    payload: MealUpdateRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> CoachDashboardResponse:
    with diary_errors():
        require_profile(profile_id, repository)
        diary.update_meal(profile_id, meal_log_id, payload, repository=repository, meal_repository=meals)
        return dashboard_today(profile_id, repository=repository, meal_repository=meals, logged_on=payload.logged_on)


@router.get("/{profile_id}/meal-library", response_model=MealLibraryResponse)
def get_meal_library(
    profile_id: str,
    q: str = Query(default="", max_length=60),
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> MealLibraryResponse:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.meal_library(
            profile_id, repository=repository, query=q,
            records=meal_facts(profile_id, repository=repository, meal_repository=meals),
        )


@router.post("/{profile_id}/favorite-meals", response_model=FavoriteMeal)
def create_favorite(
    profile_id: str, payload: FavoriteMealRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> FavoriteMeal:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.save_favorite(profile_id, payload, repository=repository)


@router.delete("/{profile_id}/favorite-meals/{favorite_id}")
def remove_favorite(
    profile_id: str, favorite_id: str, repository: CoachRepository = Depends(authorized_coach_repository),
) -> dict[str, str]:
    with diary_errors():
        require_profile(profile_id, repository)
        diary.delete_favorite(profile_id, favorite_id, repository=repository)
        return {"favorite_id": favorite_id, "status": "deleted"}


@router.post("/{profile_id}/water-logs", response_model=WaterDay)
def create_water_log(
    profile_id: str, payload: WaterLogRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> WaterDay:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.log_water(profile_id, payload, repository=repository)


@router.delete("/{profile_id}/water-logs/{water_log_id}", response_model=WaterDay)
def remove_water_log(
    profile_id: str, water_log_id: str, repository: CoachRepository = Depends(authorized_coach_repository),
) -> WaterDay:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.delete_water(profile_id, water_log_id, repository=repository)


@router.put("/{profile_id}/water-goal", response_model=ProfileSettingsResponse)
def put_water_goal(
    profile_id: str, payload: WaterGoalRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> ProfileSettingsResponse:
    with diary_errors():
        profile = require_profile(profile_id, repository)
        diary.set_water_goal(profile_id, payload.water_goal_ml, repository=repository)
        return diary.profile_settings(profile, repository=repository)


@router.get("/{profile_id}/fasting", response_model=FastingResponse)
def get_fasting(profile_id: str, repository: CoachRepository = Depends(authorized_coach_repository)) -> FastingResponse:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.fasting_status(profile_id, repository=repository)


@router.post("/{profile_id}/fasting", response_model=FastingResponse)
def begin_fasting(
    profile_id: str, payload: FastingStartRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> FastingResponse:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.start_fasting(profile_id, payload, repository=repository)


@router.put("/{profile_id}/fasting/{fasting_id}", response_model=FastingResponse)
def edit_fasting(
    profile_id: str, fasting_id: str, payload: FastingUpdateRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> FastingResponse:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.update_fasting(profile_id, fasting_id, payload, repository=repository)


@router.delete("/{profile_id}/fasting/{fasting_id}", response_model=FastingResponse)
def remove_fasting(
    profile_id: str, fasting_id: str, repository: CoachRepository = Depends(authorized_coach_repository),
) -> FastingResponse:
    with diary_errors():
        require_profile(profile_id, repository)
        return diary.delete_fasting(profile_id, fasting_id, repository=repository)


@router.get("/{profile_id}/nutrition-trend", response_model=NutritionTrendResponse)
def get_nutrition_trend(
    profile_id: str,
    end: date | None = None,
    days: int = Query(default=7, ge=1, le=42),
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> NutritionTrendResponse:
    with diary_errors():
        profile = require_profile(profile_id, repository)
        return diary.nutrition_trend(
            profile, repository=repository, end=end or korea_today(), days=days,
            records=meal_facts(profile_id, repository=repository, meal_repository=meals),
        )


@router.get("/{profile_id}/settings", response_model=ProfileSettingsResponse)
def get_settings(profile_id: str, repository: CoachRepository = Depends(authorized_coach_repository)) -> ProfileSettingsResponse:
    with diary_errors():
        return diary.profile_settings(require_profile(profile_id, repository), repository=repository)


@router.put("/{profile_id}/settings", response_model=ProfileSettingsResponse)
def put_settings(
    profile_id: str,
    payload: OnboardingRequest,
    apply_target: bool = True,
    repository: CoachRepository = Depends(authorized_coach_repository),
) -> ProfileSettingsResponse:
    with diary_errors():
        profile = require_profile(profile_id, repository)
        return diary.update_onboarding(profile, payload, apply_target=apply_target, repository=repository)


@router.put("/{profile_id}/target", response_model=ProfileSettingsResponse)
def put_target(
    profile_id: str, payload: TargetUpdateRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> ProfileSettingsResponse:
    with diary_errors():
        profile = require_profile(profile_id, repository)
        return diary.update_target(profile, payload, repository=repository)
