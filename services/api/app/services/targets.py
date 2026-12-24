from __future__ import annotations

from app.schemas import ActivityLevel, GoalType, NutritionTarget, OnboardingRequest


ACTIVITY_MULTIPLIER = {
    ActivityLevel.sedentary: 1.2,
    ActivityLevel.light: 1.375,
    ActivityLevel.moderate: 1.55,
    ActivityLevel.high: 1.725,
    ActivityLevel.athlete: 1.9,
}


UNDERWEIGHT_BMI = 18.5


def bmi(weight_kg: float, height_cm: float) -> float:
    return weight_kg / (height_cm / 100) ** 2


def calculate_initial_target(profile: OnboardingRequest) -> tuple[NutritionTarget, list[str]]:
    """Estimate an initial target without pretending it is medically exact."""
    warnings: list[str] = []
    bmr = _mifflin_st_jeor(profile)
    tdee = bmr * ACTIVITY_MULTIPLIER[profile.activity_level]

    underweight = bmi(profile.current_weight_kg, profile.height_cm) < UNDERWEIGHT_BMI
    if underweight and profile.goal_type in {GoalType.lose, GoalType.recomp}:
        calories = tdee
        warnings.append("지금 체중이 저체중 범위라 칼로리를 줄이지 않고 유지 칼로리로 제안했어요. 체중을 더 줄이기 전에 의료진과 상의해 주세요.")
    elif profile.goal_type == GoalType.lose:
        calories = tdee - 400
    elif profile.goal_type == GoalType.gain:
        calories = tdee + 250
    elif profile.goal_type == GoalType.recomp:
        calories = tdee - 150
    else:
        calories = tdee

    calories = int(round(_clamp(calories, 1200, 4200) / 10) * 10)

    if profile.target_weight_kg is not None:
        delta = profile.target_weight_kg - profile.current_weight_kg
        if profile.goal_type == GoalType.lose and delta > 0:
            warnings.append("감량 목표인데 목표 체중이 현재보다 높아요. 목표 체중을 다시 확인해 주세요.")
        elif not underweight and profile.goal_type == GoalType.lose and bmi(profile.target_weight_kg, profile.height_cm) < UNDERWEIGHT_BMI:
            warnings.append("목표 체중이 저체중 범위예요. 목표 체중을 조금 높이거나 의료진과 먼저 상의해 주세요.")
        if profile.goal_type == GoalType.gain and delta < 0:
            warnings.append("증량 목표인데 목표 체중이 현재보다 낮아요. 목표 체중을 다시 확인해 주세요.")

    protein_factor = 1.8 if profile.training_frequency in {"3-4", "5+"} else 1.6
    # Keep protein at most 35% of calories so the macros always add up to the calorie target,
    # even for heavier bodies on a low target.
    protein_g = int(round(min(profile.current_weight_kg * protein_factor, calories * 0.35 / 4)))
    fat_g = int(round(max(45, calories * 0.27 / 9)))
    carbs_g = int(round(max(80, (calories - protein_g * 4 - fat_g * 9) / 4)))

    if calories <= 1300:
        warnings.append("초기 칼로리 목표가 낮아 안전 범위 안에서 보수적으로 제안했어요.")

    return NutritionTarget(
        calories_kcal=calories,
        protein_g=protein_g,
        carbs_g=carbs_g,
        fat_g=fat_g,
    ), warnings


def _mifflin_st_jeor(profile: OnboardingRequest) -> float:
    sex_adjustment = 5 if profile.sex == "male" else -161 if profile.sex == "female" else -78
    return (
        10 * profile.current_weight_kg
        + 6.25 * profile.height_cm
        - 5 * profile.age
        + sex_adjustment
    )


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return max(minimum, min(maximum, value))


def nutrition_guidance(remaining: NutritionTarget) -> str:
    if remaining.calories_kcal == 0:
        # Never push more food or skipping meals once the day's calories are reached.
        return "오늘 칼로리 목표를 채웠어요. 배가 고프면 채소나 단백질 위주로 가볍게 먹어도 괜찮아요."
    if remaining.protein_g > 40:
        return f"오늘 단백질이 {remaining.protein_g}g 남았어요. 다음 식사는 살코기, 생선, 두부 같은 저지방 단백질을 먼저 챙겨요."
    if remaining.protein_g > 10:
        return f"단백질이 {remaining.protein_g}g 남았어요. 다음 식사에 달걀, 두부, 생선 중 하나를 곁들여요."
    if remaining.carbs_g > 20:
        return "단백질은 거의 채웠어요. 남은 식사는 채소와 밥, 과일을 골고루 먹어요."
    return "오늘 목표를 거의 채웠어요. 남은 식사는 채소 위주로 가볍게 먹어요."
