from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from app.coach_schemas import (
    BodyCheckInAnalysis,
    BodyCheckInRequest,
    BodyCheckInResponse,
    BodyAnalysisConsent,
    CoachDashboardResponse,
    CoachNextAction,
    CoachProfile,
    MAX_PROGRESS_WEIGHT_DAYS,
    MealLogHistoryResponse,
    MealLogSummary,
    RepeatMealLogRequest,
    NutritionSnapshot,
    ProgressResponse,
    ProgressWeightPoint,
    TargetAdjustmentSuggestion,
    TrainingSnapshot,
    WeightLogRequest,
    WeightLogResponse,
    WellnessCheckInRequest,
    WellnessCheckInResponse,
    WeeklyCoachEvidence,
    WeeklyCoachResponse,
    WorkoutPlanResponse,
    WorkoutSessionResponse,
)
from app.chat_schemas import ChatMeal
from app.schemas import DashboardMeal, DashboardTodayResponse, MealLogRequest, NextMealGuidance, NutrientGap, NutritionTarget, OnboardingRequest, SavedImpactResponse
from app.services.ai_consent import ai_allowed
from app.services.coach_common import KOREA, CoachNotFoundError, korea_today, needs_recovery_adjustment, recent_wellness, record_id, require_profile
from app.services.coach_repository import CoachRepository, now_iso, one_connection
from app.services.day_plan import load_day_plan, today_workout
from app.services.diary import MEAL_KIND, current_fasting, list_direct_meals, profile_meal_records, save_direct_meal, water_day
from app.diary_schemas import DirectMealRequest, MealNutrition
from app.services.persistence import MealLogRecord, PersistenceRepository
from app.services.targets import UNDERWEIGHT_BMI, bmi, nutrition_guidance
from app.services.training import current_plan, next_workout_day

# A change in weight only says something about the target over a week or more, and only recently.
ADJUSTMENT_WINDOW_DAYS = 28
ADJUSTMENT_MIN_DAYS = 7
LOWEST_ADJUSTED_KCAL = 1400


def create_profile(
    *,
    profile_id: str,
    onboarding: OnboardingRequest,
    target: NutritionTarget,
    repository: CoachRepository,
    owner_id: str | None = None,
) -> CoachProfile:
    return repository.save_profile(
        CoachProfile(profile_id=profile_id, owner_id=owner_id, onboarding=onboarding, target=target, created_at=now_iso())
    )


@one_connection
def dashboard_today(
    profile_id: str,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
    logged_on: date | None = None,
    meal_records: list[MealLogRecord] | None = None,
) -> CoachDashboardResponse:
    profile = require_profile(profile_id, repository)
    dashboard_date = logged_on or korea_today()
    if meal_records is None:
        meal_records = profile_meal_records(profile_id, repository, meal_repository)
    meal_logs = _profile_meals_for_day(meal_records, profile_id, dashboard_date)
    meal_dashboard = _build_profile_meal_dashboard(profile, meal_logs, meal_repository, dashboard_date)
    consumed = meal_dashboard.consumed
    remaining = NutritionTarget(
        calories_kcal=max(0, profile.target.calories_kcal - consumed.calories_kcal),
        protein_g=max(0, profile.target.protein_g - consumed.protein_g),
        carbs_g=max(0, profile.target.carbs_g - consumed.carbs_g),
        fat_g=max(0, profile.target.fat_g - consumed.fat_g),
    )
    plan = current_plan(profile_id, repository=repository)
    sessions = repository.list_workout_sessions(profile_id)
    decided = today_workout(
        load_day_plan(profile_id, dashboard_date, repository), plan,
        trained=any(session.performed_on == dashboard_date.isoformat() for session in sessions),
    )
    latest_wellness = recent_wellness(profile_id, repository, dashboard_date)
    planned_sessions = plan.days_per_week if plan else 0
    completed_sessions = sum(1 for session in sessions if session.completed)
    completed_this_week = sum(1 for session in _within_week(sessions, dashboard_date, lambda item: item.performed_on) if session.completed)
    next_day = next_workout_day(plan, sessions)
    recovery_message = _recovery_message(latest_wellness)
    next_action = _next_action(
        meal_logs=len(meal_logs), plan=None if decided and decided.status in ("rest", "done") else plan, completed_this_week=completed_this_week,
        next_title=next_day.title if next_day else None, latest_wellness=latest_wellness,
    )
    return CoachDashboardResponse(
        profile_id=profile_id,
        date=dashboard_date.isoformat(),
        nutrition=NutritionSnapshot(
            target=profile.target,
            consumed=consumed,
            remaining=remaining,
            protein_progress=round(consumed.protein_g / profile.target.protein_g, 2) if profile.target.protein_g else 0,
            guidance=nutrition_guidance(remaining),
        ),
        training=TrainingSnapshot(
            planned_sessions=planned_sessions,
            completed_sessions=completed_sessions,
            completed_this_week=completed_this_week,
            next_workout_title=next_day.title if next_day else None,
            next_workout_day_id=next_day.id if next_day else None,
            recovery_message=recovery_message,
            today=decided,
        ),
        meals=meal_dashboard.meals,
        next_action=next_action,
        water=water_day(profile_id, dashboard_date, repository=repository),
        fasting=current_fasting(profile_id, repository),
        ai_consented=ai_allowed(profile_id, repository),
    )


def _within_week(items, end: date, day_of):
    start = end - timedelta(days=6)
    return [item for item in items if start.isoformat() <= str(day_of(item))[:10] <= end.isoformat()]


def meal_facts(
    profile_id: str, *, repository: CoachRepository, meal_repository: PersistenceRepository, records: list[MealLogRecord] | None = None,
) -> list[tuple[str, NutritionTarget, date]]:
    """Every saved meal as (name, nutrition, day), oldest first."""
    return [
        (record.response.dashboard.meals[0].name, _meal_nutrition(record, meal_repository), _record_day(record))
        for record in (profile_meal_records(profile_id, repository, meal_repository) if records is None else records)
    ]


def meal_kinds(records: list[MealLogRecord]) -> dict[date, list[str]]:
    kinds: dict[date, list[str]] = {}
    for record in records:
        kinds.setdefault(_record_day(record), []).append(record.response.dashboard.meals[0].meal_type)
    return kinds


def saved_meals(profile_id: str, meal_ids: set[str], *, repository: CoachRepository, meal_repository: PersistenceRepository) -> list[ChatMeal]:
    """These meals as they are in the diary now, on whatever day; deleted ones are left out."""
    if not meal_ids:
        return []
    records = [item for item in profile_meal_records(profile_id, repository, meal_repository) if item.meal_log_id in meal_ids]
    days = {item.meal_log_id: _record_day(item) for item in records}
    meals = _build_profile_meal_dashboard(require_profile(profile_id, repository), records, meal_repository, korea_today()).meals
    return [ChatMeal(**meal.model_dump(), logged_on=days[meal.id]) for meal in meals]


def _record_day(record: MealLogRecord) -> date:
    return record.request.logged_on or date.fromisoformat(record.response.dashboard.date)


def log_weight(profile_id: str, payload: WeightLogRequest, *, repository: CoachRepository) -> WeightLogResponse:
    require_profile(profile_id, repository)
    return repository.save_weight_log(
        WeightLogResponse(id=f"weight-{uuid4()}", profile_id=profile_id, created_at=now_iso(), **payload.model_dump())
    )


def log_wellness(profile_id: str, payload: WellnessCheckInRequest, *, repository: CoachRepository) -> WellnessCheckInResponse:
    require_profile(profile_id, repository)
    return repository.save_wellness(
        WellnessCheckInResponse(id=f"wellness-{uuid4()}", profile_id=profile_id, created_at=now_iso(), **payload.model_dump())
    )


def create_body_check_in(
    profile_id: str,
    payload: BodyCheckInRequest,
    *,
    repository: CoachRepository,
    analysis: BodyCheckInAnalysis,
    consent: BodyAnalysisConsent,
) -> BodyCheckInResponse:
    require_profile(profile_id, repository)
    return repository.save_body_check_in(
        BodyCheckInResponse(
            id=f"body-{uuid4()}",
            profile_id=profile_id,
            created_at=now_iso(),
            analysis=analysis,
            consent=consent,
            **payload.model_dump(exclude={"consent_to_ai_analysis"}),
        )
    )


def meal_log_history(
    profile_id: str,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
    limit: int = 30,
) -> MealLogHistoryResponse:
    require_profile(profile_id, repository)
    records = profile_meal_records(profile_id, repository, meal_repository)
    meals = [_meal_log_summary(record, meal_repository) for record in reversed(records[-limit:])]
    return MealLogHistoryResponse(profile_id=profile_id, meals=meals)


def repeat_meal_log(
    profile_id: str,
    meal_log_id: str,
    payload: RepeatMealLogRequest,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
) -> SavedImpactResponse:
    require_profile(profile_id, repository)
    direct = next((meal for meal in list_direct_meals(profile_id, repository) if meal.id == meal_log_id), None)
    if direct is not None:
        repeated = save_direct_meal(
            profile_id,
            DirectMealRequest(
                name=direct.name, meal_type=direct.meal_type, nutrition=MealNutrition(**direct.nutrition.model_dump()),
                logged_on=payload.logged_on, source="repeat", idempotency_key=f"repeat:{payload.idempotency_key or uuid4()}",
            ),
            repository=repository,
        )
        return direct_meal_impact(profile_id, repeated.logged_on, repository=repository, meal_repository=meal_repository)
    source = meal_repository.get_meal_log(meal_log_id)
    if source is None or source.request.profile_id != profile_id:
        raise CoachNotFoundError("meal_log_not_found")
    repeated_request = source.request.model_copy(
        update={
            "profile_id": profile_id,
            "logged_on": payload.logged_on,
        }
    )
    repeated_id = record_id("meal-log", profile_id, payload.idempotency_key and f"repeat:{payload.idempotency_key}")
    if payload.idempotency_key and meal_repository.get_meal_log(repeated_id) is not None:
        return direct_meal_impact(profile_id, payload.logged_on, repository=repository, meal_repository=meal_repository)
    response = merge_profile_meal_impact(
        profile_id,
        repeated_request,
        source.response,
        repository=repository,
        meal_repository=meal_repository,
        meal_log_id=repeated_id,
    )
    meal_repository.save_meal_log(payload=repeated_request, response=response, meal_log_id=repeated_id)
    return response


def delete_meal_log(
    profile_id: str,
    meal_log_id: str,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
) -> None:
    require_profile(profile_id, repository)
    if repository.delete_record(profile_id, MEAL_KIND, meal_log_id):
        return
    source = meal_repository.get_meal_log(meal_log_id)
    if source is None or source.request.profile_id != profile_id:
        raise CoachNotFoundError("meal_log_not_found")
    if not meal_repository.delete_meal_log(meal_log_id):
        raise CoachNotFoundError("meal_log_not_found")


def direct_meal_impact(
    profile_id: str, logged_on: date, *, repository: CoachRepository, meal_repository: PersistenceRepository, meal_log_id: str | None = None,
) -> SavedImpactResponse:
    profile = require_profile(profile_id, repository)
    meals = _profile_meals_for_day(profile_meal_records(profile_id, repository, meal_repository), profile_id, logged_on)
    dashboard = _build_profile_meal_dashboard(profile, meals, meal_repository, logged_on)
    return SavedImpactResponse(
        confirmation="기록했어요",
        meal_log_id=meal_log_id,
        remaining_calories_kcal=max(0, profile.target.calories_kcal - dashboard.consumed.calories_kcal),
        next_meal_suggestion=dashboard.next_meal_guidance.explanation,
        dashboard=dashboard,
    )


@one_connection
def progress(
    profile_id: str,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
) -> ProgressResponse:
    profile = require_profile(profile_id, repository)
    weights = _daily_weight_logs(repository.list_weight_logs(profile_id))
    wellness = repository.list_wellness(profile_id)
    meal_count = len(profile_meal_records(profile_id, repository, meal_repository))
    change = round(weights[-1].weight_kg - weights[0].weight_kg, 1) if len(weights) > 1 else None
    return ProgressResponse(
        profile_id=profile_id,
        latest_weight_kg=weights[-1].weight_kg if weights else None,
        weight_change_kg=change,
        latest_wellness=wellness[-1] if wellness else None,
        body_check_ins=repository.list_body_check_ins(profile_id),
        workouts_completed=sum(1 for session in repository.list_workout_sessions(profile_id) if session.completed),
        target_adjustment=_target_adjustment(profile, weights, meal_count, korea_today()),
        weight_history=_recent_daily_weights(weights),
    )


def _recent_daily_weights(weights: list[WeightLogResponse]) -> list[ProgressWeightPoint]:
    return [ProgressWeightPoint(logged_on=log.logged_on, weight_kg=log.weight_kg)
            for log in _daily_weight_logs(weights)[-MAX_PROGRESS_WEIGHT_DAYS:]]


def _daily_weight_logs(weights: list[WeightLogResponse]) -> list[WeightLogResponse]:
    # A UTC+ time zone can already be on tomorrow's calendar date.
    latest_date = datetime.now(UTC).date() + timedelta(days=1)
    by_day: dict[date, WeightLogResponse] = {}
    for log in weights:
        try:
            logged_on = date.fromisoformat(log.logged_on)
        except ValueError:
            continue
        if logged_on <= latest_date:
            # The repository returns logs in storage order; same-day updates replace the chart point.
            by_day[logged_on] = log
    return [by_day[day] for day in sorted(by_day)]


@one_connection
def weekly_coach(
    profile_id: str,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
    logged_on: date | None = None,
) -> WeeklyCoachResponse:
    profile = require_profile(profile_id, repository)
    # "This week" is the seven days ending on the user's date, not everything ever logged.
    end = logged_on or korea_today()
    meals = _within_week(profile_meal_records(profile_id, repository, meal_repository), end, _record_day)
    sessions = _within_week(repository.list_workout_sessions(profile_id), end, lambda item: item.performed_on)
    # Every saved workout counts here; `completed` only means the whole plan of that day was finished.
    trained = [session for session in sessions if session.completed_exercise_ids]
    weights = _within_week(repository.list_weight_logs(profile_id), end, lambda item: item.logged_on)
    wellness = _within_week(repository.list_wellness(profile_id), end, lambda item: item.logged_on)
    bodies = _within_week(repository.list_body_check_ins(profile_id), end, lambda item: item.captured_on)
    evidence = WeeklyCoachEvidence(
        meals_logged=len(meals), workouts_completed=len(trained), weight_logs=len(weights), wellness_check_ins=len(wellness), body_check_ins=len(bodies)
    )
    plan = repository.get_workout_plan(profile_id)
    planned_sessions = plan.days_per_week if plan else {
        "none": 2,
        "1-2": 2,
        "3-4": 3,
        "5+": 5,
    }.get(profile.onboarding.training_frequency or "none", 2)
    score = _weekly_evidence_score(evidence, planned_sessions)
    latest_wellness = wellness[-1] if wellness else None
    total_records = sum(evidence.model_dump().values())
    has_baseline = len(meals) >= 3 and (len(trained) >= 1 or len(wellness) >= 2 or len(weights) >= 2)
    if total_records == 0:
        headline = "아직 주간 코칭을 만들 기록이 없어요. 먼저 기준선을 만들어요."
    elif not has_baseline:
        headline = "기록이 아직 적어, 이번 주는 패턴 평가보다 기준선을 만드는 단계예요."
    else:
        headline = "이번 주 기록에서 다음 행동을 정할 만큼의 패턴이 보이기 시작했어요."

    wins = _weekly_evidence_facts(evidence)
    focus_items = _weekly_focus_items(evidence, latest_wellness)
    next_week_actions = _weekly_next_actions(evidence, planned_sessions)
    return WeeklyCoachResponse(
        profile_id=profile_id,
        score=score,
        headline=headline,
        wins=wins,
        focus_items=focus_items,
        next_week_actions=next_week_actions,
        evidence=evidence,
        safety_note="이 코칭은 기록 기반 일반 가이드이며 의료 진단이나 치료를 대신하지 않아요.",
    )


def merge_profile_meal_impact(
    profile_id: str,
    payload: MealLogRequest,
    response: SavedImpactResponse,
    *,
    repository: CoachRepository,
    meal_repository: PersistenceRepository,
    meal_log_id: str | None = None,
) -> SavedImpactResponse:
    profile = require_profile(profile_id, repository)
    logged_on = payload.logged_on or korea_today()
    profile_meals = _profile_meals_for_day(profile_meal_records(profile_id, repository, meal_repository), profile_id, logged_on)
    pending = MealLogRecord(
        meal_log_id=meal_log_id or f"meal-log-{uuid4()}",
        analysis_job_id=payload.analysis_job_id,
        result_id=payload.result_id,
        clarification_value=payload.clarification_value,
        request=payload,
        response=response,
        created_at=now_iso(),
    )
    dashboard = _build_profile_meal_dashboard(profile, [*profile_meals, pending], meal_repository, logged_on)
    guidance = dashboard.next_meal_guidance.explanation
    return SavedImpactResponse(
        confirmation=response.confirmation,
        meal_log_id=meal_log_id,
        remaining_calories_kcal=max(0, profile.target.calories_kcal - dashboard.consumed.calories_kcal),
        next_meal_suggestion=guidance,
        dashboard=dashboard,
    )


def _build_profile_meal_dashboard(
    profile: CoachProfile,
    meal_logs: list[MealLogRecord],
    meal_repository: PersistenceRepository,
    logged_on: date,
) -> DashboardTodayResponse:
    nutrition_by_log = [(record, _meal_nutrition(record, meal_repository)) for record in meal_logs]
    consumed = NutritionTarget(
        calories_kcal=sum(nutrition.calories_kcal for _, nutrition in nutrition_by_log),
        protein_g=sum(nutrition.protein_g for _, nutrition in nutrition_by_log),
        carbs_g=sum(nutrition.carbs_g for _, nutrition in nutrition_by_log),
        fat_g=sum(nutrition.fat_g for _, nutrition in nutrition_by_log),
    )
    protein_gap = max(0, profile.target.protein_g - consumed.protein_g)
    guidance = "단백질 목표를 채웠어요. 남은 식사는 채소와 탄수화물을 균형 있게 맞춰요."
    if protein_gap > 0:
        guidance = f"오늘 단백질이 {protein_gap}g 남았어요. 다음 식사는 지방이 낮은 단백질을 먼저 챙겨요."
    meals = []
    for record, nutrition in reversed(nutrition_by_log):
        source = record.response.dashboard.meals[0]
        meals.append(
            DashboardMeal(
                id=record.meal_log_id,
                name=source.name,
                meal_type=source.meal_type,
                calories_kcal=nutrition.calories_kcal,
                confidence_label=source.confidence_label,
                nutrition=nutrition,
                eaten_at=source.eaten_at,
            )
        )
    return DashboardTodayResponse(
        date=logged_on.isoformat(),
        target=profile.target,
        consumed=consumed,
        next_meal_guidance=NextMealGuidance(
            deficits=[NutrientGap(nutrient="protein_g", amount=protein_gap, severity="high" if protein_gap > 40 else "medium")] if protein_gap else [],
            excesses=[],
            menu_type_recommendations=["닭가슴살 또는 살코기", "두부와 계란", "기름 적은 생선구이"],
            explanation=guidance,
        ),
        meals=meals,
    )


def _meal_nutrition(record: MealLogRecord, meal_repository: PersistenceRepository) -> NutritionTarget:
    saved_meal = record.response.dashboard.meals[0]
    if saved_meal.nutrition:
        return saved_meal.nutrition
    override = record.request.nutrition_override
    if override:
        return NutritionTarget(
            calories_kcal=override.calories_kcal,
            protein_g=override.protein_g,
            carbs_g=override.carbs_g,
            fat_g=override.fat_g,
        )
    job = meal_repository.get_analysis_job(record.analysis_job_id)
    summary = job.response.result.summary if job and job.response and job.response.result else None
    if summary:
        return NutritionTarget(
            calories_kcal=summary.calories_kcal,
            protein_g=summary.protein_g,
            carbs_g=summary.carbs_g,
            fat_g=summary.fat_g,
        )
    source = record.response.dashboard
    meal = source.meals[0]
    return NutritionTarget(
        calories_kcal=meal.calories_kcal,
        protein_g=source.consumed.protein_g,
        carbs_g=source.consumed.carbs_g,
        fat_g=source.consumed.fat_g,
    )


def _meal_log_summary(record: MealLogRecord, meal_repository: PersistenceRepository) -> MealLogSummary:
    source = record.response.dashboard.meals[0]
    logged_on = record.request.logged_on.isoformat() if record.request.logged_on else record.response.dashboard.date
    return MealLogSummary(
        id=record.meal_log_id,
        profile_id=record.request.profile_id or "",
        logged_on=logged_on,
        name=source.name,
        meal_type=source.meal_type,
        nutrition=_meal_nutrition(record, meal_repository),
        confidence_label=source.confidence_label,
        created_at=record.created_at,
    )


def _profile_meals_for_day(meal_logs: list[MealLogRecord], profile_id: str, logged_on: date) -> list[MealLogRecord]:
    expected_date = logged_on.isoformat()
    return [
        record
        for record in meal_logs
        if record.request.profile_id == profile_id
        and (record.request.logged_on.isoformat() if record.request.logged_on else record.response.dashboard.date) == expected_date
    ]


def _target_adjustment(profile: CoachProfile, weights: list[WeightLogResponse], meal_count: int, today: date) -> TargetAdjustmentSuggestion:
    start = (today - timedelta(days=ADJUSTMENT_WINDOW_DAYS)).isoformat()
    if profile.target_updated_at:
        start = max(start, datetime.fromisoformat(profile.target_updated_at).astimezone(KOREA).date().isoformat())
    recent = [log for log in weights if log.logged_on >= start]
    span = (date.fromisoformat(recent[-1].logged_on) - date.fromisoformat(recent[0].logged_on)).days if len(recent) > 1 else 0
    if span < ADJUSTMENT_MIN_DAYS or meal_count < 5:
        return TargetAdjustmentSuggestion(
            status="insufficient_data",
            calorie_delta=0,
            proposed_calories_kcal=None,
            reason=(
                f"목표 조정 전 식사 5회와, 최근 4주 안에 일주일 이상 간격을 둔 체중 기록 2회가 필요해요. "
                f"현재 식사 {meal_count}회, 최근 체중 {len(recent)}회예요."
            ),
            requires_confirmation=False,
        )

    current = profile.target.calories_kcal
    goal = profile.onboarding.goal_type
    change = recent[-1].weight_kg - recent[0].weight_kg
    if goal == "lose" and change / span * 7 < -1.0:
        proposed, cause = current + 100, "체중 변화가 빠른 편이라 회복과 지속성을 위해"
    elif goal == "lose" and change > -0.2:
        if bmi(recent[-1].weight_kg, profile.onboarding.height_cm) < UNDERWEIGHT_BMI:
            return _keep_target(current, "이미 저체중 범위라 목표를 더 낮추지 않아요. 감량을 이어 가기 전에 의료진과 상의해 주세요.")
        proposed, cause = max(LOWEST_ADJUSTED_KCAL, current - 100), "감량 목표에 비해 체중 흐름이 정체되어"
        if proposed >= current:
            return _keep_target(current, "체중이 그대로지만 목표가 이미 낮은 편이라 더 낮추지 않아요. 빠뜨린 식사 기록이 없는지와 활동량을 먼저 살펴봐요.")
    elif goal == "gain" and change < 0.2:
        proposed, cause = current + 100, "증량 목표에 비해 체중 흐름이 정체되어"
    else:
        return _keep_target(current, "현재 기록 흐름은 목표와 크게 어긋나지 않아 기존 칼로리를 유지해요.")

    proposed = max(current, min(4500, proposed)) if proposed > current else proposed
    if proposed == current:
        return _keep_target(current, "목표가 이미 높은 편이라 그대로 유지해요.")
    return TargetAdjustmentSuggestion(
        status="suggested",
        calorie_delta=proposed - current,
        proposed_calories_kcal=proposed,
        reason=f"{cause} 하루 목표를 {abs(proposed - current)}kcal {'높이는' if proposed > current else '낮추는'} 안을 제안해요.",
        requires_confirmation=True,
    )


def _keep_target(calories: int, reason: str) -> TargetAdjustmentSuggestion:
    return TargetAdjustmentSuggestion(
        status="no_change", calorie_delta=0, proposed_calories_kcal=calories, reason=reason, requires_confirmation=False,
    )


def _recovery_message(wellness: WellnessCheckInResponse | None) -> str:
    if wellness is None:
        return "최근 회복 기록이 없어요. 오늘 컨디션을 확인하고 운동 강도를 정해 주세요."
    if wellness and (wellness.soreness >= 4 or wellness.sleep_quality <= 2):
        return "회복 신호가 낮아요. 오늘은 강도를 낮추거나 휴식을 우선해요."
    return "현재 기록상 계획된 운동을 진행해도 괜찮은 흐름이에요."


def _next_action(*, meal_logs: int, plan: WorkoutPlanResponse | None, completed_this_week: int, next_title: str | None, latest_wellness: WellnessCheckInResponse | None) -> CoachNextAction:
    if latest_wellness and (latest_wellness.soreness >= 4 or latest_wellness.sleep_quality <= 2):
        return CoachNextAction(type="recover", title="오늘은 회복을 먼저", detail="가벼운 걷기와 충분한 수면을 권장해요.")
    if meal_logs == 0:
        return CoachNextAction(type="log_meal", title="첫 식사를 기록해요", detail="사진 한 장이면 오늘 단백질 잔여량을 계산할 수 있어요.")
    if plan and completed_this_week < plan.days_per_week:
        return CoachNextAction(type="start_workout", title=next_title or "다음 운동", detail="세트와 반복 수를 확인하고 시작해요.")
    return CoachNextAction(type="check_in", title="오늘 상태를 남겨요", detail="체중과 회복 상태를 기록하면 다음 주 조언이 더 구체적이에요.")


def _weekly_evidence_score(evidence: WeeklyCoachEvidence, planned_sessions: int) -> int:
    meal_points = min(40, evidence.meals_logged * 8)
    workout_points = round(30 * min(evidence.workouts_completed, planned_sessions) / max(1, planned_sessions))
    weight_points = min(10, evidence.weight_logs * 5)
    wellness_points = min(15, evidence.wellness_check_ins * 5)
    body_points = min(5, evidence.body_check_ins * 5)
    return min(100, meal_points + workout_points + weight_points + wellness_points + body_points)


def _weekly_evidence_facts(evidence: WeeklyCoachEvidence) -> list[str]:
    facts: list[str] = []
    if evidence.meals_logged:
        facts.append(f"식사 기록 {evidence.meals_logged}회를 확인했어요.")
    if evidence.workouts_completed:
        facts.append(f"운동 기록 {evidence.workouts_completed}회를 확인했어요.")
    if evidence.weight_logs:
        facts.append(f"체중 기록 {evidence.weight_logs}회를 확인했어요.")
    if evidence.wellness_check_ins:
        facts.append(f"회복 상태 기록 {evidence.wellness_check_ins}회를 확인했어요.")
    if evidence.body_check_ins:
        facts.append(f"몸 변화 사진 기록 {evidence.body_check_ins}회를 확인했어요.")
    return facts


def _weekly_focus_items(
    evidence: WeeklyCoachEvidence,
    latest_wellness: WellnessCheckInResponse | None,
) -> list[str]:
    items: list[str] = []
    if evidence.meals_logged < 3:
        items.append("식사 기록이 3회 미만이라 단백질 섭취 패턴은 아직 판단하지 않아요.")
    else:
        items.append("식사 기록을 이어가며 단백질이 부족해지는 시간대를 확인해요.")
    if evidence.workouts_completed == 0:
        items.append("운동 수행 기록이 없어 운동 강도나 진행 속도는 아직 평가하지 않아요.")
    if latest_wellness and (latest_wellness.soreness >= 4 or latest_wellness.sleep_quality <= 2 or latest_wellness.energy <= 2):
        items.append("최근 회복 신호가 낮아 중량보다 수면과 동작 품질을 우선해요.")
    return items[:3]


def _weekly_next_actions(evidence: WeeklyCoachEvidence, planned_sessions: int) -> list[str]:
    actions: list[str] = []
    if evidence.meals_logged < 3:
        actions.append(f"식사 사진 {3 - evidence.meals_logged}회 더 기록하기")
    if evidence.workouts_completed < planned_sessions:
        actions.append(f"계획한 운동 중 {planned_sessions - evidence.workouts_completed}회 실행하고 기록하기")
    if evidence.weight_logs < 2:
        actions.append(f"같은 조건으로 체중 {2 - evidence.weight_logs}회 더 기록하기")
    if evidence.wellness_check_ins < 2:
        actions.append(f"수면·에너지·근육통 상태 {2 - evidence.wellness_check_ins}회 더 남기기")
    return actions[:3]
