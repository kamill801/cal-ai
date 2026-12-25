"""Real API/persistence journey; only auth identity and model transport are local fixtures."""
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app import main
from app.privacy_routes import PRIVACY_CONSENT_VERSION
from app.schemas import AnalysisResult, ClarificationRequest
from app.services.analysis_provider import ClaudeAnalysisProvider, StructuredOutputMalformedError
from app.services.analysis_results import apply_persisted_clarification
from app.services.auth import AuthenticatedUser
from app.services.mock_analysis import get_mock_analysis_job
from app.services.persistence import SQLitePersistenceRepository
from fake_claude import PHOTO, FakeClaude, message, text


def model_result() -> dict:
    result = get_mock_analysis_job("mock-lunch-001").result.model_dump()
    result["summary"].update(confidence=0.55, confidence_label="medium", confidence_group="estimated")
    for option in result["clarification_question"]["options"]:
        # The amount changes the rice estimate, not every ingredient by the same factor.
        option["nutrition_estimate"] = None if option["value"] == "unknown" else {
            "calories_kcal": 550, "protein_g": 34, "carbs_g": 54, "fat_g": 22,
            "calorie_range": {"low": 460, "midpoint": 550, "high": 640},
        }
    return result


def test_clarification_uses_food_specific_estimate_without_inventing_certainty():
    result = AnalysisResult.model_validate(model_result())
    response = apply_persisted_clarification(result, ClarificationRequest(answers=[{
        "question_key": result.clarification_question.question_key, "value": "half_bowl",
    }]))
    assert response.result.summary.calories_kcal == 550
    assert response.result.summary.protein_g == 34
    assert response.result.summary.fat_g == 22
    assert response.result.summary.confidence == 0.55
    assert response.result.summary.confidence_group == "estimated"
    # A selected amount need not remove uncertainty about sauces/ingredients.
    assert response.range_narrowing is None


@pytest.mark.parametrize("answer", ["unknown", "one_bowl"])
def test_unknown_or_legacy_estimate_preserves_range(answer):
    data = model_result()
    for option in data["clarification_question"]["options"]:
        option.pop("nutrition_estimate")
    result = AnalysisResult.model_validate(data)
    response = apply_persisted_clarification(result, ClarificationRequest(answers=[{
        "question_key": result.clarification_question.question_key, "value": answer,
    }]))
    assert response.result.summary == result.summary
    assert response.range_narrowing is None


@pytest.mark.parametrize("answer", [[], [{"question_key": "wrong-question", "value": "half_bowl"}],
                                  [{"question_key": "rice_amount", "value": "not-an-option"}]])
def test_clarification_rejects_an_answer_to_a_different_question(answer):
    with pytest.raises(ValueError, match="clarification_answer_invalid"):
        apply_persisted_clarification(AnalysisResult.model_validate(model_result()), ClarificationRequest(answers=answer))


@pytest.mark.parametrize("mutate", [
    lambda data: data["summary"].update(protein_g=-20),
    lambda data: data["summary"]["calorie_range"].update(low=900),
    lambda data: data["summary"].update(calories_kcal=999),
])
def test_invalid_model_nutrition_is_not_a_saveable_result(mutate):
    data = model_result()
    mutate(data)
    provider = ClaudeAnalysisProvider(api_key="fixture", model="claude-sonnet-5-6")
    with pytest.raises(StructuredOutputMalformedError):
        provider.parse_structured_output(json.dumps(data))


@pytest.fixture
def journey(monkeypatch):
    output = model_result()

    class Answers(FakeClaude):
        def _answer(self, request):
            self.answers = [message(text(output))]
            return super()._answer(request)

    fake = Answers()
    provider = ClaudeAnalysisProvider(api_key="fixture", model="claude-sonnet-5-6", connect=fake.connect)
    monkeypatch.setattr(main, "resolve_analysis_image_reference", lambda *args, **kwargs: PHOTO)
    monkeypatch.setattr(main, "get_analysis_provider", lambda: provider)
    monkeypatch.setattr(main, "authenticate_bearer_token", lambda header: AuthenticatedUser(
        user_id=header.removeprefix("Bearer ") if header else "journey-owner",
    ))
    with TestClient(main.app) as client:
        consent = client.put("/v1/privacy-consent", json={
            "policy_version": PRIVACY_CONSENT_VERSION, "health_data_consent": True, "analytics_consent": False,
        })
        assert consent.status_code == 200
        profile = client.post("/v1/onboarding", json={
            "age": 29, "sex": "male", "height_cm": 176, "current_weight_kg": 82,
            "target_weight_kg": 76, "goal_type": "recomp", "activity_level": "moderate",
            "training_frequency": "3-4",
        })
        assert profile.status_code == 200
        profile_id = profile.json()["profile_id"]
        agreed = client.put(f"/v1/profiles/{profile_id}/chat/consent", json={"accepted": True, "recipient": "anthropic"})
        assert agreed.json()["consented"] is True
        yield client, profile_id, fake.sent, output


def analyze(client, profile_id):
    upload = client.post("/v1/image-uploads", json={
        "local_asset_id": "meal-journey-fixture", "file_name": "meal.png", "content_type": "image/png", "byte_size": 100,
    })
    assert upload.status_code == 200
    created = client.post("/v1/analysis-jobs", json={
        "image_upload_id": upload.json()["image_upload_id"], "profile_id": profile_id, "meal_type": "dinner",
    })
    assert created.status_code == 200
    job_id = created.json()["analysis_job_id"]
    polled = client.get(f"/v1/analysis-jobs/{job_id}")
    assert polled.status_code == 200
    return job_id, polled.json()["result"]


def test_photo_confirm_save_home_workout_progress_survive_new_client(journey, monkeypatch):
    client, profile_id, calls, _ = journey
    today = datetime.now(UTC).date().isoformat()
    job_id, result = analyze(client, profile_id)
    assert len(calls) == 1
    clarified = client.post(f"/v1/analysis-jobs/{job_id}/clarifications", json={"answers": [{
        "question_key": result["clarification_question"]["question_key"], "value": "half_bowl",
    }]})
    assert clarified.status_code == 200
    confirmed = clarified.json()["result"]
    assert confirmed["summary"]["calories_kcal"] == 550
    # Retrying a completed confirmation cannot apply the portion a second time.
    retried = client.post(f"/v1/analysis-jobs/{job_id}/clarifications", json={"answers": [{
        "question_key": result["clarification_question"]["question_key"], "value": "half_bowl",
    }]})
    assert retried.json()["result"] == confirmed
    save = client.post("/v1/meal-logs", json={
        "analysis_job_id": job_id, "result_id": confirmed["id"], "profile_id": profile_id,
        "clarification_value": "half_bowl", "logged_on": today,
    })
    assert save.status_code == 200
    assert save.json()["dashboard"]["consumed"]["calories_kcal"] == 550
    plan_response = client.post(f"/v1/profiles/{profile_id}/workout-plans/generate")
    assert plan_response.status_code == 200
    plan = plan_response.json()
    day = plan["days"][0]
    session = client.post(f"/v1/profiles/{profile_id}/workout-sessions", json={
        "plan_id": plan["id"], "workout_day_id": day["id"], "performed_on": today,
        "duration_minutes": 35, "completed_exercise_ids": [ex["id"] for ex in day["exercises"]], "session_rpe": 7,
    })
    assert session.status_code == 200
    for logged_on, weight in [(today, 80.5), ((datetime.now(UTC).date() - timedelta(days=2)).isoformat(), 81.2)]:
        assert client.post(f"/v1/profiles/{profile_id}/weight-logs", json={"logged_on": logged_on, "weight_kg": weight}).status_code == 200
    with TestClient(main.app) as reopened:
        home = reopened.get(f"/v1/profiles/{profile_id}/dashboard/today?logged_on={today}").json()
        progress = reopened.get(f"/v1/profiles/{profile_id}/progress").json()
        history = reopened.get(f"/v1/profiles/{profile_id}/workout-history").json()
        assert home["nutrition"]["consumed"] == {"calories_kcal": 550, "protein_g": 34, "carbs_g": 54, "fat_g": 22}
        assert len(home["meals"]) == 1
        assert home["training"]["completed_sessions"] == progress["workouts_completed"] == 1
        assert history["sessions"][0]["duration_minutes"] == 35
        assert progress["latest_weight_kg"] == progress["weight_history"][-1]["weight_kg"] == 80.5
        assert progress["weight_change_kg"] == -0.7
    # Re-open the SQLite repository, not a process-local fixture dictionary.
    import os
    assert len(SQLitePersistenceRepository(os.environ["CAL_AI_API_DATA_PATH"]).list_meal_logs()) == 1


def test_non_food_cannot_be_saved_without_explicit_manual_values(journey):
    client, profile_id, _, output = journey
    output.update(detected_foods=[], clarification_question=None)
    job_id, result = analyze(client, profile_id)
    body = {"analysis_job_id": job_id, "result_id": result["id"], "profile_id": profile_id, "clarification_value": "unknown"}
    denied = client.post("/v1/meal-logs", json=body)
    assert denied.status_code == 422
    assert denied.json()["detail"]["code"] == "meal_not_detected"
    assert client.get(f"/v1/profiles/{profile_id}/dashboard/today").json()["meals"] == []
    body["nutrition_override"] = {"meal_name": "라벨로 확인한 식사", "calories_kcal": 400, "protein_g": 20, "carbs_g": 50, "fat_g": 13}
    assert client.post("/v1/meal-logs", json=body).status_code == 200


def test_other_owner_cannot_read_or_save_the_journey(journey):
    client, profile_id, _, _ = journey
    job_id, result = analyze(client, profile_id)
    headers = {"Authorization": "Bearer another-owner"}
    assert client.get(f"/v1/analysis-jobs/{job_id}", headers=headers).status_code == 404
    assert client.get(f"/v1/profiles/{profile_id}/progress", headers=headers).status_code == 404


def test_lost_save_response_can_be_retried_without_a_second_meal(journey):
    from concurrent.futures import ThreadPoolExecutor
    client, profile_id, _, _ = journey
    job_id, result = analyze(client, profile_id)
    body = {"analysis_job_id": job_id, "result_id": result["id"], "profile_id": profile_id,
            "clarification_value": "unknown", "idempotency_key": "journey-save-attempt"}
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post("/v1/meal-logs", json=body), range(2)))
    assert all(response.status_code == 200 for response in responses)
    assert responses[0].json() == responses[1].json()
    assert len(client.get(f"/v1/profiles/{profile_id}/dashboard/today").json()["meals"]) == 1
    changed = {**body, "nutrition_override": {"meal_name": "수정", "calories_kcal": 300, "protein_g": 20, "carbs_g": 40, "fat_g": 7}}
    conflict = client.post("/v1/meal-logs", json=changed)
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "meal_already_saved"


def test_actual_mobile_client_and_reducer_over_http(journey):
    import os
    from pathlib import Path
    import socket
    import subprocess
    from threading import Thread
    import time
    import uvicorn

    root = Path(__file__).resolve().parents[3]
    if not (root / "node_modules/typescript").exists():
        pytest.skip("npm dependencies required for mobile HTTP journey")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(main.app, log_level="warning"))
        thread = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.started
            result = subprocess.run(["node", "--test", str(root / "apps/mobile/scripts/meal-journey.test.mjs")],
                                    env={**os.environ, "CAL_AI_JOURNEY_API_URL": f"http://127.0.0.1:{port}"},
                                    capture_output=True, text=True, timeout=30)
            assert result.returncode == 0, result.stdout + result.stderr
        finally:
            server.should_exit = True
            thread.join(timeout=5)
            assert not thread.is_alive(), "local test server did not shut down"
