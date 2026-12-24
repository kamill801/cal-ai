from __future__ import annotations

from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta
from uuid import NAMESPACE_URL, uuid4, uuid5

from app.coach_schemas import CoachProfile
from app.diary_schemas import (
    DayNutrition,
    DiaryPreferences,
    DirectMeal,
    DirectMealRequest,
    FastingRecord,
    FastingResponse,
    FastingStartRequest,
    FastingUpdateRequest,
    FavoriteMeal,
    FavoriteMealRequest,
    FrequentMeal,
    MealLibraryResponse,
    MealUpdateRequest,
    NutritionTrendResponse,
    ProfileSettingsResponse,
    TargetUpdateRequest,
    WaterDay,
    WaterLog,
    WaterLogRequest,
)
from app.schemas import DashboardMeal, DashboardTodayResponse, MealLogRequest, NextMealGuidance, NutritionTarget, OnboardingRequest, SavedImpactResponse
from app.services.coach_common import record_id
from app.services.coach_repository import CoachRepository, now_iso, one_connection
from app.services.persistence import MealLogRecord, PersistenceRepository
from app.services.targets import calculate_initial_target

MEAL_KIND = "direct_meal"
FAVORITE_KIND = "favorite_meal"
WATER_KIND = "water"
FASTING_KIND = "fasting"
PREFERENCES_KIND = "diary_preferences"
MAX_FAVORITES = 50
# The app reads a typed clock time as its latest occurrence, so a start can be almost a day old.
FASTING_START_WINDOW = timedelta(hours=24)
FASTING_SAFETY_NOTE = (
    "임신·수유 중이거나 당뇨 약을 복용하거나 섭식장애를 겪은 적이 있다면 단식 전에 의료진과 상의해 주세요. "
    "어지럽거나 몸이 좋지 않으면 바로 멈추고 식사하세요."
)


class DiaryNotFoundError(RuntimeError):
    pass


class DiaryConflictError(RuntimeError):
    pass


def direct_meal_id(profile_id: str, idempotency_key: str) -> str:
    return f"meal-direct-{uuid5(NAMESPACE_URL, f'{profile_id}:{idempotency_key}')}"


def list_direct_meals(profile_id: str, repository: CoachRepository) -> list[DirectMeal]:
    return repository.list_records(profile_id, MEAL_KIND, DirectMeal)


def save_direct_meal(profile_id: str, payload: DirectMealRequest, *, repository: CoachRepository) -> DirectMeal:
    meal_id = direct_meal_id(profile_id, payload.idempotency_key)
    # A retried save must return the first record instead of counting the meal twice.
    existing = repository.get_record(profile_id, MEAL_KIND, meal_id, DirectMeal)
    if existing is None and payload.chat_reply_id:
        # "기록" and "고쳐서 기록" on the same AI reply use different keys but mean one meal.
        existing = next((meal for meal in list_direct_meals(profile_id, repository) if meal.chat_reply_id == payload.chat_reply_id), None)
    if existing is not None:
        return existing
    return repository.replace_record(
        MEAL_KIND,
        DirectMeal(
            id=meal_id,
            profile_id=profile_id,
            name=payload.name,
            meal_type=payload.meal_type,
            nutrition=NutritionTarget(**payload.nutrition.model_dump()),
            logged_on=payload.logged_on,
            eaten_at=payload.eaten_at,
            source=payload.source,
            chat_reply_id=payload.chat_reply_id,
            created_at=now_iso(),
        ),
    )


def as_meal_log_record(meal: DirectMeal) -> MealLogRecord:
    """Direct meals live in coach_events; the dashboard logic reads every meal as a MealLogRecord."""
    dashboard_meal = DashboardMeal(
        id=meal.id,
        name=meal.name,
        meal_type=meal.meal_type,
        calories_kcal=meal.nutrition.calories_kcal,
        # AI text estimates stay marked as estimates until the user edits them.
        confidence_label="low" if meal.source in {"ai_text", "ai_chat"} else "manual",
        nutrition=meal.nutrition,
        eaten_at=meal.eaten_at,
    )
    request = MealLogRequest(
        analysis_job_id="direct",
        result_id=meal.id,
        clarification_value="unknown",
        profile_id=meal.profile_id,
        logged_on=meal.logged_on,
    )
    return MealLogRecord(
        meal_log_id=meal.id,
        analysis_job_id="direct",
        result_id=meal.id,
        clarification_value="unknown",
        request=request,
        response=SavedImpactResponse(
            confirmation="기록했어요",
            remaining_calories_kcal=0,
            next_meal_suggestion="",
            dashboard=DashboardTodayResponse(
                date=meal.logged_on.isoformat(),
                target=meal.nutrition,
                consumed=meal.nutrition,
                next_meal_guidance=NextMealGuidance(deficits=[], excesses=[], menu_type_recommendations=[], explanation=""),
                meals=[dashboard_meal],
            ),
        ),
        created_at=meal.created_at,
    )


def profile_meal_records(profile_id: str, repository: CoachRepository, meal_repository: PersistenceRepository) -> list[MealLogRecord]:
    records = [
        *meal_repository.list_profile_meal_logs(profile_id),
        *(as_meal_log_record(meal) for meal in list_direct_meals(profile_id, repository)),
    ]
    return sorted(records, key=lambda record: record.created_at)


def update_meal(
    profile_id: str,
    meal_log_id: str,
    payload: MealUpdateRequest,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
) -> None:
    nutrition = NutritionTarget(**payload.nutrition.model_dump())
    direct = repository.get_record(profile_id, MEAL_KIND, meal_log_id, DirectMeal)
    if direct is not None:
        repository.replace_record(
            MEAL_KIND,
            direct.model_copy(update={
                "name": payload.name, "meal_type": payload.meal_type, "nutrition": nutrition,
                "logged_on": payload.logged_on, "eaten_at": payload.eaten_at,
                "source": direct.source if nutrition == direct.nutrition else "manual",
            }),
        )
        return
    record = meal_repository.get_meal_log(meal_log_id)
    if record is None or record.request.profile_id != profile_id:
        raise DiaryNotFoundError("meal_log_not_found")
    dashboard = record.response.dashboard
    saved = dashboard.meals[0]
    edited = saved.model_copy(update={
        "name": payload.name, "meal_type": payload.meal_type, "nutrition": nutrition, "eaten_at": payload.eaten_at,
        "calories_kcal": nutrition.calories_kcal,
        "confidence_label": saved.confidence_label if saved.nutrition == nutrition else "manual",
    })
    updated = meal_repository.update_meal_log(
        meal_log_id,
        payload=record.request.model_copy(update={"logged_on": payload.logged_on}),
        response=record.response.model_copy(update={
            "dashboard": dashboard.model_copy(update={"date": payload.logged_on.isoformat(), "meals": [edited, *dashboard.meals[1:]]}),
        }),
    )
    if not updated:
        raise DiaryNotFoundError("meal_log_not_found")


@one_connection
def meal_library(
    profile_id: str,
    *,
    repository: CoachRepository,
    records: Iterable[tuple[str, NutritionTarget, date]],
    query: str = "",
    limit: int = 20,
) -> MealLibraryResponse:
    """The user's own meals, searchable by name. The latest nutrition for a name wins."""
    needle = _search_key(query)
    grouped: dict[str, FrequentMeal] = {}
    for name, nutrition, logged_on in records:
        key = _search_key(name)
        previous = grouped.get(key)
        latest = previous is None or logged_on >= previous.last_logged_on
        grouped[key] = FrequentMeal(
            name=name if latest else previous.name,
            nutrition=nutrition if latest else previous.nutrition,
            times_logged=(previous.times_logged if previous else 0) + 1,
            last_logged_on=logged_on if latest else previous.last_logged_on,
        )
    frequent = sorted(
        (meal for key, meal in grouped.items() if needle in key),
        key=lambda meal: (meal.times_logged, meal.last_logged_on),
        reverse=True,
    )
    favorites = [
        meal for meal in reversed(repository.list_records(profile_id, FAVORITE_KIND, FavoriteMeal))
        if needle in _search_key(meal.name)
    ]
    return MealLibraryResponse(favorites=favorites, frequent=frequent[:limit])


def _search_key(value: str) -> str:
    return "".join(value.split()).casefold()


def save_favorite(profile_id: str, payload: FavoriteMealRequest, *, repository: CoachRepository) -> FavoriteMeal:
    existing = repository.list_records(profile_id, FAVORITE_KIND, FavoriteMeal)
    same = next((meal for meal in existing if _search_key(meal.name) == _search_key(payload.name)), None)
    nutrition = NutritionTarget(**payload.nutrition.model_dump())
    if same is not None:
        return repository.replace_record(FAVORITE_KIND, same.model_copy(update={"name": payload.name, "nutrition": nutrition}))
    if len(existing) >= MAX_FAVORITES:
        raise DiaryConflictError("favorite_limit_reached")
    return repository.save_record(
        FAVORITE_KIND,
        FavoriteMeal(id=f"favorite-{uuid4()}", profile_id=profile_id, name=payload.name, nutrition=nutrition, created_at=now_iso()),
    )


def delete_favorite(profile_id: str, favorite_id: str, *, repository: CoachRepository) -> None:
    if not repository.delete_record(profile_id, FAVORITE_KIND, favorite_id):
        raise DiaryNotFoundError("favorite_not_found")


def water_goal(profile_id: str, repository: CoachRepository) -> int:
    saved = repository.list_records(profile_id, PREFERENCES_KIND, DiaryPreferences, latest=1)
    return saved[0].water_goal_ml if saved else 2000


def set_water_goal(profile_id: str, goal_ml: int, *, repository: CoachRepository) -> None:
    repository.replace_record(
        PREFERENCES_KIND,
        DiaryPreferences(id=f"preferences-{profile_id}", profile_id=profile_id, water_goal_ml=goal_ml, created_at=now_iso()),
    )


def water_day(profile_id: str, logged_on: date, *, repository: CoachRepository) -> WaterDay:
    logs = [log for log in repository.list_records(profile_id, WATER_KIND, WaterLog) if log.logged_on == logged_on]
    return WaterDay(
        goal_ml=water_goal(profile_id, repository),
        total_ml=sum(log.amount_ml for log in logs),
        last_log_id=logs[-1].id if logs else None,
    )


def log_water(profile_id: str, payload: WaterLogRequest, *, repository: CoachRepository) -> WaterDay:
    repository.replace_record(
        WATER_KIND,
        WaterLog(id=record_id("water", profile_id, payload.idempotency_key), profile_id=profile_id, logged_on=payload.logged_on, amount_ml=payload.amount_ml, created_at=now_iso()),
    )
    return water_day(profile_id, payload.logged_on, repository=repository)


def delete_water(profile_id: str, water_log_id: str, *, repository: CoachRepository) -> WaterDay:
    log = repository.get_record(profile_id, WATER_KIND, water_log_id, WaterLog)
    if log is None or not repository.delete_record(profile_id, WATER_KIND, water_log_id):
        raise DiaryNotFoundError("water_log_not_found")
    return water_day(profile_id, log.logged_on, repository=repository)


def current_fasting(profile_id: str, repository: CoachRepository) -> FastingRecord | None:
    return next((item for item in reversed(repository.list_records(profile_id, FASTING_KIND, FastingRecord)) if item.ended_at is None), None)


@one_connection
def fasting_status(profile_id: str, *, repository: CoachRepository) -> FastingResponse:
    records = repository.list_records(profile_id, FASTING_KIND, FastingRecord)
    finished = sorted((item for item in records if item.ended_at is not None), key=lambda item: item.started_at, reverse=True)
    return FastingResponse(
        current=next((item for item in reversed(records) if item.ended_at is None), None),
        recent=finished[:7],
        safety_note=FASTING_SAFETY_NOTE,
    )


def start_fasting(profile_id: str, payload: FastingStartRequest, *, repository: CoachRepository, now: datetime | None = None) -> FastingResponse:
    if current_fasting(profile_id, repository) is not None:
        raise DiaryConflictError("fasting_already_started")
    current_time = now or datetime.now(UTC)
    _check_fasting_start(payload.started_at, current_time, earliest=current_time - FASTING_START_WINDOW)
    repository.save_record(
        FASTING_KIND,
        FastingRecord(
            id=f"fasting-{uuid4()}", profile_id=profile_id, started_at=payload.started_at.isoformat(),
            target_hours=payload.target_hours, created_at=now_iso(),
        ),
    )
    return fasting_status(profile_id, repository=repository)


def update_fasting(
    profile_id: str, fasting_id: str, payload: FastingUpdateRequest, *, repository: CoachRepository, now: datetime | None = None,
) -> FastingResponse:
    record = repository.get_record(profile_id, FASTING_KIND, fasting_id, FastingRecord)
    if record is None:
        raise DiaryNotFoundError("fasting_not_found")
    current_time = now or datetime.now(UTC)
    if payload.ended_at is None:
        # A fast left running for days can still be corrected to a later start.
        earliest = min(current_time - FASTING_START_WINDOW, datetime.fromisoformat(record.started_at))
        _check_fasting_start(payload.started_at, current_time, earliest=earliest)
    elif payload.ended_at > current_time + timedelta(minutes=5):
        raise DiaryConflictError("fasting_time_invalid")
    repository.replace_record(
        FASTING_KIND,
        record.model_copy(update={
            "started_at": payload.started_at.isoformat(),
            "ended_at": payload.ended_at.isoformat() if payload.ended_at else None,
        }),
    )
    return fasting_status(profile_id, repository=repository)


def delete_fasting(profile_id: str, fasting_id: str, *, repository: CoachRepository) -> FastingResponse:
    if not repository.delete_record(profile_id, FASTING_KIND, fasting_id):
        raise DiaryNotFoundError("fasting_not_found")
    return fasting_status(profile_id, repository=repository)


def _check_fasting_start(started_at: datetime, now: datetime, *, earliest: datetime) -> None:
    if started_at > now + timedelta(minutes=5) or started_at < earliest:
        raise DiaryConflictError("fasting_time_invalid")


@one_connection
def nutrition_trend(
    profile: CoachProfile,
    *,
    repository: CoachRepository,
    records: Iterable[tuple[str, NutritionTarget, date]],
    end: date,
    days: int,
) -> NutritionTrendResponse:
    by_day: dict[date, list[NutritionTarget]] = {}
    for _, nutrition, logged_on in records:
        by_day.setdefault(logged_on, []).append(nutrition)
    water: dict[date, int] = {}
    for log in repository.list_records(profile.profile_id, WATER_KIND, WaterLog):
        water[log.logged_on] = water.get(log.logged_on, 0) + log.amount_ml
    span = [end - timedelta(days=offset) for offset in range(days - 1, -1, -1)]
    items = [
        DayNutrition(logged_on=day, nutrition=_sum(by_day.get(day, [])), meals_logged=len(by_day.get(day, [])), water_ml=water.get(day, 0))
        for day in span
    ]
    logged = [item for item in items if item.meals_logged]
    previous = [_sum(by_day[day - timedelta(days=days)]) for day in span if by_day.get(day - timedelta(days=days))]
    average = _average([item.nutrition for item in logged])
    calories = profile.target.calories_kcal
    on_target = sum(1 for item in logged if abs(item.nutrition.calories_kcal - calories) <= calories * 0.1)
    return NutritionTrendResponse(
        profile_id=profile.profile_id,
        target=profile.target,
        days=items,
        days_logged=len(logged),
        average=average,
        previous_average=_average(previous),
        days_on_target=on_target,
        summary=_trend_summary(average, profile.target, len(logged), days),
    )


def _sum(values: list[NutritionTarget]) -> NutritionTarget:
    return NutritionTarget(
        calories_kcal=sum(value.calories_kcal for value in values),
        protein_g=sum(value.protein_g for value in values),
        carbs_g=sum(value.carbs_g for value in values),
        fat_g=sum(value.fat_g for value in values),
    )


def _average(values: list[NutritionTarget]) -> NutritionTarget | None:
    if not values:
        return None
    total = _sum(values)
    return NutritionTarget(**{key: round(value / len(values)) for key, value in total.model_dump().items()})


def _trend_summary(average: NutritionTarget | None, target: NutritionTarget, logged: int, days: int) -> str:
    if average is None:
        return "이 기간에는 기록한 식사가 없어요."
    if logged < min(3, days):
        return f"{logged}일만 기록해서 아직 흐름을 말하기는 일러요."
    difference = average.calories_kcal - target.calories_kcal
    protein_gap = target.protein_g - average.protein_g
    calories = (
        "목표와 비슷하게 먹었어요" if abs(difference) <= target.calories_kcal * 0.1
        else f"목표보다 하루 평균 {abs(difference):,}kcal {'많이' if difference > 0 else '적게'} 기록됐어요"
    )
    if protein_gap > target.protein_g * 0.15:
        return f"기록한 {logged}일 기준으로 {calories}. 단백질은 하루 평균 {protein_gap}g 부족했어요."
    return f"기록한 {logged}일 기준으로 {calories}."


def profile_settings(profile: CoachProfile, *, repository: CoachRepository, warnings: list[str] | None = None) -> ProfileSettingsResponse:
    suggested, suggested_warnings = calculate_initial_target(profile.onboarding)
    return ProfileSettingsResponse(
        profile_id=profile.profile_id,
        onboarding=profile.onboarding,
        target=profile.target,
        suggested_target=suggested,
        water_goal_ml=water_goal(profile.profile_id, repository),
        warnings=suggested_warnings if warnings is None else warnings,
    )


def update_onboarding(profile: CoachProfile, payload: OnboardingRequest, *, apply_target: bool, repository: CoachRepository) -> ProfileSettingsResponse:
    suggested, warnings = calculate_initial_target(payload)
    updated = profile.model_copy(update={"onboarding": payload, **({"target": suggested, "target_updated_at": now_iso()} if apply_target else {})})
    repository.save_profile(updated)
    return profile_settings(updated, repository=repository, warnings=warnings)


def update_target(profile: CoachProfile, payload: TargetUpdateRequest, *, repository: CoachRepository) -> ProfileSettingsResponse:
    updated = profile.model_copy(update={"target": NutritionTarget(**payload.model_dump()), "target_updated_at": now_iso()})
    repository.save_profile(updated)
    return profile_settings(updated, repository=repository)
