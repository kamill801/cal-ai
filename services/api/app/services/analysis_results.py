from __future__ import annotations

from app.schemas import (
    AnalysisResult,
    AnalysisSummary,
    CalorieRange,
    ClarificationRequest,
    ClarificationResponse,
    DashboardMeal,
    MealLogRequest,
    MealNutritionOverride,
    NutritionTarget,
    RangeNarrowingResponse,
    SavedImpactResponse,
)
from app.services.mock_analysis import get_mock_dashboard_today
from app.services.targets import nutrition_guidance


def apply_manual_nutrition_override(
    result: AnalysisResult,
    override: MealNutritionOverride,
) -> AnalysisResult:
    calories = override.calories_kcal
    margin = min(50, max(15, round(calories * 0.04)))
    summary = AnalysisSummary(
        calories_kcal=calories,
        calorie_range=CalorieRange(low=max(0, calories - margin), midpoint=calories, high=calories + margin),
        protein_g=override.protein_g,
        carbs_g=override.carbs_g,
        fat_g=override.fat_g,
        confidence=1,
        confidence_label="manual",
        confidence_group="manual",
    )
    return result.model_copy(
        update={
            "meal_name": override.meal_name or result.meal_name,
            "stage_text": "직접 확인한 값을 반영했어요",
            "summary": summary,
            "primary_explanation": "사용자가 확인하고 수정한 열량과 영양소 값으로 저장해요.",
            "clarification_question": None,
        }
    )


def apply_persisted_clarification(
    result: AnalysisResult,
    payload: ClarificationRequest,
) -> ClarificationResponse:
    question = result.clarification_question
    # A retried completed answer must not modify nutrition a second time.
    if question is None:
        return ClarificationResponse(status="completed", result=result)
    if len(payload.answers) != 1 or payload.answers[0].question_key != question.question_key:
        raise ValueError("clarification_answer_invalid")
    answer = payload.answers[0].value
    option = next((item for item in question.options if item.value == answer), None)
    if option is None:
        raise ValueError("clarification_answer_invalid")
    clarified = result.model_copy(update={"clarification_question": None})
    if answer == "unknown" or option.nutrition_estimate is None:
        return ClarificationResponse(status="completed", result=clarified)

    before = result.summary.calorie_range
    after = option.nutrition_estimate.calorie_range
    summary = result.summary.model_copy(update={
        **option.nutrition_estimate.model_dump(exclude={"calorie_range"}),
        "calorie_range": after,
        "confidence_group": "estimated",
    })
    clarified = clarified.model_copy(
        update={
            "stage_text": "확인한 양을 반영했어요",
            "summary": summary,
            "primary_explanation": "선택한 양에 해당하는 음식별 추정치를 반영했어요. 소스와 조리법 등 사진에서 확인하기 어려운 점은 여전히 남아 있어요.",
        }
    )
    return ClarificationResponse(
        status="completed",
        result=clarified,
        range_narrowing=RangeNarrowingResponse(
            before=before,
            after=after,
            copy=f"섭취량 확인으로 범위가 {before.high - before.low}kcal에서 {after.high - after.low}kcal로 줄었어요.",
        ) if after.high - after.low < before.high - before.low else None,
    )


def save_persisted_meal(result: AnalysisResult, payload: MealLogRequest) -> SavedImpactResponse:
    dashboard = get_mock_dashboard_today()
    consumed = NutritionTarget(
        calories_kcal=dashboard.consumed.calories_kcal + result.summary.calories_kcal,
        protein_g=dashboard.consumed.protein_g + result.summary.protein_g,
        carbs_g=dashboard.consumed.carbs_g + result.summary.carbs_g,
        fat_g=dashboard.consumed.fat_g + result.summary.fat_g,
    )
    updated_dashboard = dashboard.model_copy(
        update={
            "date": payload.logged_on.isoformat() if payload.logged_on else dashboard.date,
            "consumed": consumed,
            "meals": [
                DashboardMeal(
                    id=f"meal-{payload.analysis_job_id}",
                    name=result.meal_name,
                    meal_type=result.meal_type,
                    calories_kcal=result.summary.calories_kcal,
                    confidence_label=result.summary.confidence_label,
                    nutrition=NutritionTarget(
                        calories_kcal=result.summary.calories_kcal,
                        protein_g=result.summary.protein_g,
                        carbs_g=result.summary.carbs_g,
                        fat_g=result.summary.fat_g,
                    ),
                ),
                *dashboard.meals,
            ],
        }
    )
    target = updated_dashboard.target
    remaining = NutritionTarget(
        calories_kcal=max(0, target.calories_kcal - consumed.calories_kcal),
        protein_g=max(0, target.protein_g - consumed.protein_g),
        carbs_g=max(0, target.carbs_g - consumed.carbs_g),
        fat_g=max(0, target.fat_g - consumed.fat_g),
    )
    return SavedImpactResponse(
        confirmation="기록했어요",
        remaining_calories_kcal=remaining.calories_kcal,
        next_meal_suggestion=nutrition_guidance(remaining),
        dashboard=updated_dashboard,
    )
