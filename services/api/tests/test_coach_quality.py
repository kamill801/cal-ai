from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from app import main
from app.coach_schemas import CoachProfile, WeightLogResponse
from app.schemas import NutritionTarget, OnboardingRequest
from app.services.auth import AuthenticatedUser
from app.services.coach import _target_adjustment
from app.services.coach_common import korea_today
from app.services.targets import calculate_initial_target, nutrition_guidance


client = TestClient(main.app)


def _create_profile(
    *,
    training_frequency: str = "3-4",
    experience_level: str = "beginner",
    available_equipment: list[str] | None = None,
    session_minutes: int = 60,
    headers: dict[str, str] | None = None,
) -> str:
    response = client.post(
        "/v1/onboarding",
        json={
            "age": 29,
            "sex": "male",
            "height_cm": 176,
            "current_weight_kg": 82,
            "target_weight_kg": 76,
            "goal_type": "recomp",
            "activity_level": "moderate",
            "training_frequency": training_frequency,
            "experience_level": experience_level,
            "available_equipment": available_equipment or ["gym"],
            "session_minutes": session_minutes,
        },
        headers=headers,
    )
    assert response.status_code == 200
    return response.json()["profile_id"]


def _upload_body_photo(headers: dict[str, str] | None = None) -> str:
    response = client.post(
        "/v1/image-uploads",
        json={
            "local_asset_id": "coach-quality-body-photo",
            "file_name": "body-front.png",
            "content_type": "image/png",
            "byte_size": 420_000,
        },
        headers=headers,
    )
    assert response.status_code == 200
    return response.json()["image_upload_id"]


def test_weekly_coach_is_zero_and_explicitly_no_data_without_records() -> None:
    profile_id = _create_profile()

    response = client.get(f"/v1/profiles/{profile_id}/weekly-coach")

    assert response.status_code == 200
    body = response.json()
    assert body["score"] == 0
    assert "기록이 없" in body["headline"]
    assert body["wins"] == []
    assert set(body["evidence"].values()) == {0}
    assert any("식사" in action for action in body["next_week_actions"])


def test_weekly_coach_uses_neutral_baseline_language_for_sparse_evidence() -> None:
    profile_id = _create_profile()
    response = client.post(
        f"/v1/profiles/{profile_id}/wellness-check-ins",
        json={
            "logged_on": "2026-08-18",
            "energy": 3,
            "sleep_quality": 3,
            "soreness": 2,
        },
    )
    assert response.status_code == 200

    # The same record eight days later no longer describes "this week".
    later = client.get(f"/v1/profiles/{profile_id}/weekly-coach?logged_on=2026-08-26").json()
    assert later["evidence"]["wellness_check_ins"] == 0

    body = client.get(f"/v1/profiles/{profile_id}/weekly-coach?logged_on=2026-08-24").json()

    assert body["score"] == 5
    assert "기준선" in body["headline"]
    assert body["evidence"]["wellness_check_ins"] == 1
    assert body["wins"] == ["회복 상태 기록 1회를 확인했어요."]
    combined_copy = " ".join([body["headline"], *body["wins"], *body["focus_items"]])
    assert all(term not in combined_copy for term in ("잘했", "훌륭", "성공", "충분히"))


def test_short_beginner_bodyweight_plan_is_compact_and_conservative() -> None:
    profile_id = _create_profile(
        training_frequency="1-2",
        experience_level="beginner",
        available_equipment=["bodyweight"],
        session_minutes=30,
    )

    response = client.post(f"/v1/profiles/{profile_id}/workout-plans/generate")

    assert response.status_code == 200
    plan = response.json()
    assert plan["days_per_week"] == 2
    assert len(plan["days"]) == 2
    assert all(len(day["exercises"]) == 3 for day in plan["days"])
    assert all(exercise["sets"] == 2 for day in plan["days"] for exercise in day["exercises"])
    assert all(exercise["target_rir"] >= 3 for day in plan["days"] for exercise in day["exercises"])
    exercise_names = " ".join(exercise["name"] for day in plan["days"] for exercise in day["exercises"])
    assert all(term not in exercise_names for term in ("바벨", "케이블", "머신", "랫풀다운", "레그프레스"))
    assert "운동 경력: 입문" in plan["personalization_basis"]
    assert "사용 장비: 맨몸" in plan["personalization_basis"]
    assert "세션 시간: 30분" in plan["personalization_basis"]


def test_long_advanced_gym_plan_uses_frequency_volume_and_skill_level() -> None:
    profile_id = _create_profile(
        training_frequency="5+",
        experience_level="advanced",
        available_equipment=["gym"],
        session_minutes=90,
    )

    response = client.post(f"/v1/profiles/{profile_id}/workout-plans/generate")

    assert response.status_code == 200
    plan = response.json()
    assert plan["days_per_week"] == 5
    assert len(plan["days"]) == 5
    assert all(len(day["exercises"]) == 5 for day in plan["days"])
    assert all(exercise["sets"] >= 4 for day in plan["days"] for exercise in day["exercises"])
    assert all(exercise["target_rir"] == 1 for day in plan["days"] for exercise in day["exercises"])
    assert "운동 경력: 숙련" in plan["personalization_basis"]
    assert "사용 장비: 헬스장" in plan["personalization_basis"]
    assert "세션 시간: 90분" in plan["personalization_basis"]


def test_latest_recovery_and_body_focus_reduce_load_and_change_program_content(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main, "authenticate_bearer_token", lambda authorization: AuthenticatedUser(user_id="quality-owner") if authorization else None)
    headers = {"Authorization": "Bearer quality-owner"}
    profile_id = _create_profile(
        training_frequency="3-4",
        experience_level="intermediate",
        available_equipment=["gym"],
        session_minutes=60,
        headers=headers,
    )
    wellness_response = client.post(
        f"/v1/profiles/{profile_id}/wellness-check-ins",
        json={
            "logged_on": korea_today().isoformat(),
            "energy": 2,
            "sleep_quality": 2,
            "soreness": 4,
        },
        headers=headers,
    )
    assert wellness_response.status_code == 200
    body_response = client.post(
        f"/v1/profiles/{profile_id}/body-check-ins",
        json={
            "captured_on": "2026-08-18",
            "image_upload_id": _upload_body_photo(headers),
            "view": "front",
            "consent_to_ai_analysis": True,
        },
        headers=headers,
    )
    assert body_response.status_code == 200

    plan = client.post(f"/v1/profiles/{profile_id}/workout-plans/generate", headers=headers).json()

    assert all(len(day["exercises"]) == 3 for day in plan["days"])
    assert all(exercise["target_rir"] >= 3 for day in plan["days"] for exercise in day["exercises"])
    assert any("최근 몸 체크인" in exercise["rationale"] for day in plan["days"] for exercise in day["exercises"])
    assert any("회복 조절" in basis for basis in plan["personalization_basis"])
    assert any("몸 체크인 초점" in basis for basis in plan["personalization_basis"])


@pytest.mark.parametrize(("remaining", "expected", "unwanted"), [
    ((0, 34, 0, 0), "칼로리 목표를 채웠어요", "탄수화물"),
    ((900, 60, 90, 20), "60g 남았어요", "거의 채웠어요"),
    ((500, 34, 60, 10), "34g 남았어요", "거의 채웠어요"),
    ((400, 5, 60, 10), "단백질은 거의 채웠어요", "남았어요"),
    ((120, 5, 5, 5), "목표를 거의 채웠어요", "밥"),
])
def test_guidance_follows_what_is_left_today(remaining: tuple[int, int, int, int], expected: str, unwanted: str) -> None:
    text = nutrition_guidance(NutritionTarget(**dict(zip(("calories_kcal", "protein_g", "carbs_g", "fat_g"), remaining, strict=True))))
    assert expected in text and unwanted not in text


def _weights(*points: tuple[int, float]) -> list[WeightLogResponse]:
    return [
        WeightLogResponse(id=str(days), profile_id="p", weight_kg=weight, logged_on=(korea_today() - timedelta(days=days)).isoformat(), created_at="x")
        for days, weight in points
    ]


@pytest.mark.parametrize(("goal", "calories", "height", "points", "status", "delta", "text"), [
    ("lose", 2000, 165, ((14, 70.0), (0, 70.0)), "suggested", -100, "100kcal 낮추는"),
    ("lose", 1450, 165, ((14, 70.0), (0, 70.0)), "suggested", -50, "50kcal 낮추는"),
    ("lose", 1250, 165, ((14, 70.0), (0, 70.0)), "no_change", 0, "더 낮추지 않아요"),
    ("lose", 2000, 170, ((14, 50.0), (0, 50.0)), "no_change", 0, "저체중"),
    ("lose", 2000, 165, ((14, 70.0), (0, 67.0)), "suggested", 100, "100kcal 높이는"),
    ("lose", 2000, 165, ((28, 70.0), (0, 68.5)), "no_change", 0, "유지해요"),
    ("gain", 4450, 165, ((14, 70.0), (0, 70.0)), "suggested", 50, "50kcal 높이는"),
    ("gain", 4800, 165, ((14, 70.0), (0, 70.0)), "no_change", 0, "그대로"),
])
def test_calorie_suggestion_never_contradicts_its_own_number(goal, calories, height, points, status, delta, text) -> None:
    onboarding = OnboardingRequest(age=30, sex="female", height_cm=height, current_weight_kg=70, goal_type=goal, activity_level="light")
    target = NutritionTarget(calories_kcal=calories, protein_g=100, carbs_g=150, fat_g=50)
    profile = CoachProfile(profile_id="p", onboarding=onboarding, target=target, created_at="x")
    result = _target_adjustment(profile, _weights(*points), 5, korea_today())
    assert (result.status, result.calorie_delta) == (status, delta) and text in result.reason
    assert result.proposed_calories_kcal == calories + delta


def test_an_old_tired_day_stops_holding_back_the_user() -> None:
    profile_id = _create_profile()
    path = f"/v1/profiles/{profile_id}"
    for days, expected in ((4, "log_meal"), (3, "recover")):
        logged_on = (korea_today() - timedelta(days=days)).isoformat()
        client.post(f"{path}/wellness-check-ins", json={"logged_on": logged_on, "energy": 2, "sleep_quality": 2, "soreness": 4})
        assert client.get(f"{path}/dashboard/today").json()["next_action"]["type"] == expected


@pytest.mark.parametrize(("weight", "target", "goal", "deficit", "word"), [
    (45, 40, "lose", 0, "저체중 범위라"), (45, None, "recomp", 0, "저체중 범위라"),
    (60, 50, "lose", 400, "목표 체중이 저체중"), (60, 56, "lose", 400, None), (45, 50, "gain", -250, None),
])
def test_underweight_users_never_get_a_deficit(weight, target, goal, deficit, word) -> None:
    data = {"age": 20, "sex": "female", "height_cm": 170, "current_weight_kg": weight, "target_weight_kg": target, "activity_level": "moderate"}
    keep, _ = calculate_initial_target(OnboardingRequest(goal_type="maintain", **data))
    result, warnings = calculate_initial_target(OnboardingRequest(goal_type=goal, **data))
    assert abs(keep.calories_kcal - result.calories_kcal - deficit) <= 10
    assert any(word in item for item in warnings) if word else warnings == []


def test_text_that_postgres_cannot_read_is_refused() -> None:
    profile_id = _create_profile()
    response = client.post(f"/v1/profiles/{profile_id}/direct-meals", json={
        "name": "김밥\x00", "meal_type": "lunch", "logged_on": "2026-12-20", "idempotency_key": "nul",
        "nutrition": {"calories_kcal": 1, "protein_g": 0, "carbs_g": 0, "fat_g": 0},
    })
    assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_text")
