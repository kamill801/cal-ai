from __future__ import annotations

import pytest

from app.schemas import OnboardingRequest
from app.services.targets import calculate_initial_target


def profile(**overrides):
    base = dict(age=30, sex="male", height_cm=172, current_weight_kg=72, target_weight_kg=68,
                goal_type="lose", activity_level="moderate", training_frequency="1-2",
                experience_level="beginner", available_equipment=["bodyweight"], session_minutes=40)
    base.update(overrides)
    return OnboardingRequest(**base)


@pytest.mark.parametrize("overrides", [
    {},
    {"age": 70, "sex": "female", "height_cm": 150, "current_weight_kg": 100, "target_weight_kg": 80, "activity_level": "sedentary"},
    {"age": 60, "sex": "female", "height_cm": 145, "current_weight_kg": 140, "target_weight_kg": 100, "activity_level": "sedentary", "training_frequency": "5+"},
])
def test_macros_never_exceed_the_calorie_target(overrides):
    target, _ = calculate_initial_target(profile(**overrides))
    macro_kcal = target.protein_g * 4 + target.carbs_g * 4 + target.fat_g * 9
    assert macro_kcal <= target.calories_kcal + 15


def test_typical_profile_keeps_bodyweight_protein():
    target, _ = calculate_initial_target(profile())
    assert target.protein_g == 115


def test_mismatched_target_weight_asks_to_recheck():
    _, warnings = calculate_initial_target(profile(target_weight_kg=80))
    assert any("목표 체중을 다시 확인" in warning for warning in warnings)
