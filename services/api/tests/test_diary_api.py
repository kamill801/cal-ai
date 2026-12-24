from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.diary_schemas import DirectMeal, FastingStartRequest, FastingUpdateRequest, WaterLog
from app.main import app
from app.services import diary
from app.services.coach_repository import get_coach_repository

client = TestClient(app)
DAY = "2026-12-20"


@pytest.fixture
def profile_id() -> str:
    response = client.post("/v1/onboarding", json={
        "age": 29, "sex": "female", "height_cm": 163, "current_weight_kg": 60, "target_weight_kg": 55,
        "goal_type": "lose", "activity_level": "light", "training_frequency": "3-4",
    })
    return response.json()["profile_id"]


def meal(key: str = "k1", *, name: str = "김치찌개", kcal: int = 450, day: str = DAY, **extra) -> dict:
    return {
        "name": name, "meal_type": "lunch", "logged_on": day, "idempotency_key": key,
        "nutrition": {"calories_kcal": kcal, "protein_g": 25, "carbs_g": 40, "fat_g": 20}, **extra,
    }


def save(profile_id: str, body: dict):
    return client.post(f"/v1/profiles/{profile_id}/direct-meals", json=body)


def day(profile_id: str, date: str = DAY) -> dict:
    return client.get(f"/v1/profiles/{profile_id}/dashboard/today?logged_on={date}").json()


def photo_meal(profile_id: str, date: str = DAY) -> str:
    upload = client.post("/v1/image-uploads", json={
        "local_asset_id": "a", "file_name": "a.jpg", "content_type": "image/jpeg", "byte_size": 1000,
    }).json()["image_upload_id"]
    job = client.post("/v1/analysis-jobs", json={"image_upload_id": upload, "meal_type": "lunch"}).json()["analysis_job_id"]
    result = client.get(f"/v1/analysis-jobs/{job}").json()["result"]
    assert client.post("/v1/meal-logs", json={
        "analysis_job_id": job, "result_id": result["id"], "clarification_value": "unknown",
        "profile_id": profile_id, "logged_on": date,
    }).status_code == 200
    return next(item["id"] for item in day(profile_id, date)["meals"] if not item["id"].startswith("meal-direct"))


def test_typed_meal_counts_with_photo_meals_and_retry_does_not_double_count(profile_id: str) -> None:
    photo_meal(profile_id)
    before = day(profile_id)["nutrition"]["consumed"]["calories_kcal"]

    first = save(profile_id, meal(eaten_at="12:30"))
    again = save(profile_id, meal(eaten_at="12:30"))

    assert first.status_code == again.status_code == 200
    after = day(profile_id)
    assert after["nutrition"]["consumed"]["calories_kcal"] == before + 450
    assert len(after["meals"]) == 2
    saved = next(item for item in after["meals"] if item["name"] == "김치찌개")
    assert saved["confidence_label"] == "manual" and saved["eaten_at"] == "12:30"
    assert first.json()["dashboard"]["consumed"]["calories_kcal"] == before + 450
    history = client.get(f"/v1/profiles/{profile_id}/meal-logs").json()["meals"]
    assert {item["name"] for item in history} >= {"김치찌개"}


def test_ai_text_meal_stays_an_estimate_until_the_user_edits_it(profile_id: str) -> None:
    save(profile_id, meal(source="ai_text"))
    item = day(profile_id)["meals"][0]
    assert item["confidence_label"] == "low"

    body = {"name": "김치찌개", "meal_type": "dinner", "logged_on": DAY, "nutrition": {"calories_kcal": 500, "protein_g": 25, "carbs_g": 40, "fat_g": 20}}
    edited = client.patch(f"/v1/profiles/{profile_id}/meal-logs/{item['id']}", json=body)

    assert edited.status_code == 200
    changed = edited.json()["meals"][0]
    assert changed["confidence_label"] == "manual" and changed["meal_type"] == "dinner" and changed["calories_kcal"] == 500


def test_photo_meal_can_be_edited_and_moved_to_another_day(profile_id: str) -> None:
    meal_id = photo_meal(profile_id)
    response = client.patch(f"/v1/profiles/{profile_id}/meal-logs/{meal_id}", json={
        "name": "제육볶음", "meal_type": "dinner", "logged_on": "2026-12-19",
        "nutrition": {"calories_kcal": 610, "protein_g": 30, "carbs_g": 60, "fat_g": 25},
    })
    assert response.status_code == 200
    assert day(profile_id)["meals"] == []
    moved = day(profile_id, "2026-12-19")
    assert moved["meals"][0]["name"] == "제육볶음"
    assert moved["nutrition"]["consumed"]["calories_kcal"] == 610


def test_direct_meal_repeat_and_delete(profile_id: str) -> None:
    save(profile_id, meal())
    meal_id = day(profile_id)["meals"][0]["id"]
    repeated = client.post(f"/v1/profiles/{profile_id}/meal-logs/{meal_id}/repeat", json={"logged_on": "2026-12-21"})
    assert repeated.status_code == 200
    assert day(profile_id, "2026-12-21")["nutrition"]["consumed"]["calories_kcal"] == 450
    assert client.delete(f"/v1/profiles/{profile_id}/meal-logs/{meal_id}").status_code == 200
    assert day(profile_id)["meals"] == []
    assert client.delete(f"/v1/profiles/{profile_id}/meal-logs/{meal_id}").status_code == 404


def test_another_profile_cannot_edit_or_delete_a_meal(profile_id: str) -> None:
    save(profile_id, meal())
    meal_id = day(profile_id)["meals"][0]["id"]
    other = client.post("/v1/onboarding", json={
        "age": 40, "sex": "male", "height_cm": 175, "current_weight_kg": 80, "goal_type": "maintain", "activity_level": "light",
    }).json()["profile_id"]
    body = {"name": "x", "meal_type": "lunch", "logged_on": DAY, "nutrition": {"calories_kcal": 1, "protein_g": 0, "carbs_g": 0, "fat_g": 0}}
    assert client.patch(f"/v1/profiles/{other}/meal-logs/{meal_id}", json=body).status_code == 404
    assert client.delete(f"/v1/profiles/{other}/meal-logs/{meal_id}").status_code == 404
    assert day(profile_id)["meals"][0]["name"] == "김치찌개"


def test_library_groups_own_meals_and_searches_without_spaces(profile_id: str) -> None:
    save(profile_id, meal("a", kcal=450, day="2026-12-18"))
    save(profile_id, meal("b", name="김치 찌개", kcal=480, day="2026-12-19"))
    save(profile_id, meal("c", name="바나나", kcal=100))
    favorite = client.post(f"/v1/profiles/{profile_id}/favorite-meals", json={"name": "단백질 쉐이크", "nutrition": meal()["nutrition"]})
    assert favorite.status_code == 200

    library = client.get(f"/v1/profiles/{profile_id}/meal-library").json()
    assert [item["name"] for item in library["favorites"]] == ["단백질 쉐이크"]
    assert (library["frequent"][0]["times_logged"], library["frequent"][0]["nutrition"]["calories_kcal"]) == (2, 480)

    found = client.get(f"/v1/profiles/{profile_id}/meal-library", params={"q": "김치찌개"}).json()
    assert len(found["frequent"]) == 1 and found["favorites"] == []
    assert client.delete(f"/v1/profiles/{profile_id}/favorite-meals/{favorite.json()['id']}").status_code == 200


def test_water_adds_up_per_day_and_last_entry_can_be_undone(profile_id: str) -> None:
    for amount in (250, 500):
        assert client.post(f"/v1/profiles/{profile_id}/water-logs", json={"logged_on": DAY, "amount_ml": amount}).status_code == 200
    client.post(f"/v1/profiles/{profile_id}/water-logs", json={"logged_on": "2026-12-19", "amount_ml": 300})
    water = day(profile_id)["water"]
    assert (water["total_ml"], water["goal_ml"]) == (750, 2000)
    assert client.delete(f"/v1/profiles/{profile_id}/water-logs/{water['last_log_id']}").json()["total_ml"] == 250
    assert client.put(f"/v1/profiles/{profile_id}/water-goal", json={"water_goal_ml": 1800}).status_code == 200
    assert day(profile_id)["water"]["goal_ml"] == 1800


def test_fasting_runs_once_ends_and_rejects_unsafe_length(profile_id: str) -> None:
    now = datetime.now(UTC)
    url = f"/v1/profiles/{profile_id}/fasting"
    assert client.post(url, json={"started_at": now.isoformat(), "target_hours": 24}).status_code == 422
    assert client.post(url, json={"started_at": (now + timedelta(hours=2)).isoformat(), "target_hours": 16}).status_code == 409
    started = client.post(url, json={"started_at": (now - timedelta(hours=3)).isoformat(), "target_hours": 16}).json()
    assert started["current"]["target_hours"] == 16 and "의료진" in started["safety_note"]
    assert client.post(url, json={"started_at": now.isoformat(), "target_hours": 14}).status_code == 409
    assert day(profile_id)["fasting"]["id"] == started["current"]["id"]

    ended = client.put(f"{url}/{started['current']['id']}", json={"started_at": started["current"]["started_at"], "ended_at": now.isoformat()}).json()
    assert ended["current"] is None and len(ended["recent"]) == 1
    assert client.delete(f"{url}/{started['current']['id']}").json()["recent"] == []


def test_fasting_can_start_from_any_time_in_the_last_day(profile_id: str) -> None:
    now = datetime.now(UTC)
    url = f"/v1/profiles/{profile_id}/fasting"

    def hours_ago(hours: int) -> str:
        return (now - timedelta(hours=hours)).isoformat()

    assert client.post(url, json={"started_at": hours_ago(25), "target_hours": 14}).status_code == 409
    started = client.post(url, json={"started_at": hours_ago(20), "target_hours": 14}).json()["current"]
    assert started["started_at"] == hours_ago(20)
    assert client.put(f"{url}/{started['id']}", json={"started_at": hours_ago(19)}).json()["current"]["started_at"] == hours_ago(19)


def test_a_fast_left_running_can_be_corrected_to_a_later_start(profile_id: str) -> None:
    now = datetime.now(UTC)
    repository = get_coach_repository()
    start = now - timedelta(hours=20)
    current = diary.start_fasting(profile_id, FastingStartRequest(started_at=start, target_hours=14), repository=repository, now=now).current
    later = now + timedelta(hours=40)
    moved = diary.update_fasting(profile_id, current.id, FastingUpdateRequest(started_at=start + timedelta(hours=2)), repository=repository, now=later)
    assert moved.current.started_at == (start + timedelta(hours=2)).isoformat()
    with pytest.raises(diary.DiaryConflictError):
        diary.update_fasting(profile_id, current.id, FastingUpdateRequest(started_at=start), repository=repository, now=later)


def test_trend_averages_only_logged_days(profile_id: str) -> None:
    save(profile_id, meal("a", kcal=1000, day="2026-12-18"))
    save(profile_id, meal("b", kcal=2000, day="2026-12-20"))
    save(profile_id, meal("c", kcal=900, day="2026-12-11"))
    trend = client.get(f"/v1/profiles/{profile_id}/nutrition-trend?end={DAY}&days=7").json()
    assert len(trend["days"]) == 7 and trend["days"][-1]["logged_on"] == DAY
    assert trend["days_logged"] == 2
    assert trend["average"]["calories_kcal"] == 1500
    assert trend["previous_average"]["calories_kcal"] == 900
    assert "2일만" in trend["summary"]


def test_settings_change_goal_and_custom_target(profile_id: str) -> None:
    settings = client.get(f"/v1/profiles/{profile_id}/settings").json()
    onboarding = {**settings["onboarding"], "goal_type": "maintain", "current_weight_kg": 58}
    updated = client.put(f"/v1/profiles/{profile_id}/settings", json=onboarding).json()
    assert updated["target"] == updated["suggested_target"]
    assert updated["target"]["calories_kcal"] > settings["target"]["calories_kcal"]

    good = {"calories_kcal": 1700, "protein_g": 110, "carbs_g": 190, "fat_g": 55}
    assert client.put(f"/v1/profiles/{profile_id}/target", json=good).json()["target"] == good
    assert day(profile_id)["nutrition"]["target"] == good
    assert client.put(f"/v1/profiles/{profile_id}/target", json={**good, "calories_kcal": 900}).status_code == 422
    assert client.put(f"/v1/profiles/{profile_id}/target", json={**good, "fat_g": 200}).status_code == 422
    kept = client.put(f"/v1/profiles/{profile_id}/settings?apply_target=false", json=onboarding).json()
    assert kept["target"] == good


def test_profile_deletion_removes_every_diary_record(profile_id: str) -> None:
    save(profile_id, meal())
    client.post(f"/v1/profiles/{profile_id}/water-logs", json={"logged_on": DAY, "amount_ml": 250})
    deleted = client.delete(f"/v1/profiles/{profile_id}")
    assert deleted.status_code == 200 and deleted.json()["deleted_meal_logs"] == 1
    repository = get_coach_repository()
    assert repository.list_records(profile_id, "direct_meal", DirectMeal) == []
    assert repository.list_records(profile_id, "water", WaterLog) == []


def test_repeated_requests_with_one_key_count_once(profile_id: str) -> None:
    base = f"/v1/profiles/{profile_id}"
    day = "2026-12-20"
    for _ in range(2):
        water = client.post(f"{base}/water-logs", json={"logged_on": day, "amount_ml": 200, "idempotency_key": "w1"})
    assert water.json()["total_ml"] == 200
    meal = {"name": "김밥", "meal_type": "lunch", "logged_on": day, "nutrition": {"calories_kcal": 450, "protein_g": 12, "carbs_g": 70, "fat_g": 12}}
    first = client.post(f"{base}/direct-meals", json={**meal, "idempotency_key": "a", "chat_reply_id": "reply-1", "source": "ai_chat"})
    second = client.post(f"{base}/direct-meals", json={**meal, "idempotency_key": "b", "chat_reply_id": "reply-1", "source": "ai_chat"})
    assert first.status_code < 300 and second.status_code < 300
    meals = client.get(f"{base}/dashboard/today?logged_on={day}").json()["meals"]
    assert len(meals) == 1
    for _ in range(2):
        assert client.post(f"{base}/meal-logs/{meals[0]['id']}/repeat", json={"logged_on": day, "idempotency_key": "again"}).status_code == 200
    assert len(client.get(f"{base}/dashboard/today?logged_on={day}").json()["meals"]) == 2
