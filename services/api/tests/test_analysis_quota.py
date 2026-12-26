from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app import main
from app.services import auth
from app.services.analysis_quota import daily_limit, day_start_utc_iso, next_reset_utc

client = TestClient(main.app)
SECRET = "rc-test-webhook-secret"


@pytest.fixture(autouse=True)
def fake_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main, "authenticate_bearer_token", lambda authorization: auth.AuthenticatedUser(
        user_id=(authorization or "").removeprefix("Bearer ")))


@pytest.fixture
def checkout_open(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PAYMENT_PROVIDER", "revenuecat")
    monkeypatch.setenv("REVENUECAT_WEBHOOK_SECRET", SECRET)
    monkeypatch.delenv("FREE_DAILY_PHOTO_ANALYSES", raising=False)


@pytest.fixture
def checkout_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("PAYMENT_PROVIDER", "REVENUECAT_WEBHOOK_SECRET", "OPEN_ACCESS_DAILY_PHOTO_ANALYSES", "FREE_DAILY_PHOTO_ANALYSES"):
        monkeypatch.delenv(name, raising=False)


def headers(user: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {user}"}


def analyze(user: str, n: int = 0):
    upload = client.post("/v1/image-uploads", headers=headers(user), json={
        "local_asset_id": f"{user}-meal-{n}", "file_name": "meal.jpg", "content_type": "image/jpeg", "byte_size": 420000})
    assert upload.status_code == 200, upload.text
    return client.post("/v1/analysis-jobs", headers=headers(user),
                       json={"image_upload_id": upload.json()["image_upload_id"], "meal_type": "lunch"})


def grant_pro(user: str) -> None:
    now = datetime.now(UTC)
    ms = lambda value: int(value.timestamp() * 1000)  # noqa: E731
    response = client.post("/webhooks/revenuecat", headers={"Authorization": f"Bearer {SECRET}"}, json={
        "api_version": "1.0", "event": {
            "type": "INITIAL_PURCHASE", "id": f"evt-{user}", "app_user_id": user, "original_app_user_id": user,
            "aliases": [user], "product_id": "malcha_pro_monthly", "entitlement_ids": ["pro"],
            "period_type": "NORMAL", "environment": "PRODUCTION", "store": "PLAY_STORE",
            "event_timestamp_ms": ms(now), "purchased_at_ms": ms(now), "expiration_at_ms": ms(now + timedelta(days=30)),
            "transaction_id": f"GPA.{user}-1", "original_transaction_id": f"GPA.{user}",
            "price_in_purchased_currency": 5900, "currency": "KRW"}})
    assert response.status_code == 200 and response.json()["applied"] is True


def test_free_user_gets_two_photo_analyses_per_day(checkout_open) -> None:
    assert analyze("free-1", 1).status_code == 200
    status = client.get("/v1/billing/status", headers=headers("free-1")).json()
    assert (status["daily_analysis_limit"], status["daily_analyses_used"]) == (2, 1)
    assert analyze("free-1", 2).status_code == 200

    blocked = analyze("free-1", 3)
    assert blocked.status_code == 429
    detail = blocked.json()["detail"]
    assert detail["code"] == "daily_analysis_limit_reached"
    assert detail["kind"] == "validation" and detail["retryable"] is False
    assert "2회" in detail["message"] and "Pro" in detail["message"]

    status = client.get("/v1/billing/status", headers=headers("free-1")).json()
    assert (status["daily_analysis_limit"], status["daily_analyses_used"]) == (2, 2)
    # another free user has their own allowance
    assert analyze("free-2", 1).status_code == 200


def test_pro_subscriber_is_not_limited(checkout_open) -> None:
    grant_pro("pro-1")
    for n in range(4):
        assert analyze("pro-1", n).status_code == 200
    status = client.get("/v1/billing/status", headers=headers("pro-1")).json()
    assert status["entitled"] is True
    assert status["daily_analysis_limit"] is None


def test_everyone_gets_five_a_day_while_checkout_is_closed(checkout_closed) -> None:
    for n in range(5):
        assert analyze("beta-1", n).status_code == 200
    status = client.get("/v1/billing/status", headers=headers("beta-1")).json()
    assert (status["checkout_available"], status["daily_analysis_limit"], status["daily_analyses_used"]) == (False, 5, 5)

    blocked = analyze("beta-1", 5)
    assert blocked.status_code == 429
    detail = blocked.json()["detail"]
    assert detail["code"] == "daily_analysis_limit_reached" and detail["retryable"] is False
    # Nobody can buy Pro yet, so the message must not offer it.
    assert "5회" in detail["message"] and "Pro" not in detail["message"] and "무료" not in detail["message"]
    assert analyze("beta-2", 0).status_code == 200


def test_closed_checkout_limit_can_be_tuned_and_exempted(checkout_closed, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPEN_ACCESS_DAILY_PHOTO_ANALYSES", "1")
    monkeypatch.setenv("FREE_DAILY_PHOTO_ANALYSES", "3")
    monkeypatch.setenv("ANALYSIS_QUOTA_EXEMPT_OWNER_IDS", "app-review-2")
    assert analyze("beta-3", 0).status_code == 200
    assert analyze("beta-3", 1).status_code == 429
    for n in range(3):
        assert analyze("app-review-2", n).status_code == 200
    monkeypatch.setenv("OPEN_ACCESS_DAILY_PHOTO_ANALYSES", "many")
    assert daily_limit() == 5


def test_review_accounts_can_be_exempted(checkout_open, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANALYSIS_QUOTA_EXEMPT_OWNER_IDS", " other-user , app-review-1 ")
    for n in range(4):
        assert analyze("app-review-1", n).status_code == 200
    status = client.get("/v1/billing/status", headers=headers("app-review-1")).json()
    assert status["daily_analysis_limit"] is None
    # a user not on the list is still limited
    assert analyze("free-4", 1).status_code == 200
    assert analyze("free-4", 2).status_code == 200
    assert analyze("free-4", 3).status_code == 429


def test_limit_can_be_tuned_by_environment(checkout_open, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FREE_DAILY_PHOTO_ANALYSES", "1")
    assert analyze("free-3", 1).status_code == 200
    assert analyze("free-3", 2).status_code == 429


def test_failed_analyses_do_not_use_the_allowance(checkout_open) -> None:
    from app.services.persistence import get_persistence_repository

    repository = get_persistence_repository()
    first = analyze("free-4", 1).json()["analysis_job_id"]
    second = analyze("free-4", 2).json()["analysis_job_id"]
    repository.save_analysis_job_response(
        main.failed_analysis_job(first, code="analysis_provider_failed", message="사진 분석을 완료하지 못했어요."))
    assert repository.get_analysis_job(first).status == "failed"
    assert repository.get_analysis_job(second).status != "failed"
    assert analyze("free-4", 3).status_code == 200
    assert analyze("free-4", 4).status_code == 429


def test_day_resets_at_midnight_korea_time() -> None:
    # 2026-12-16 23:30 KST == 14:30 UTC; the day started at 2026-12-15 15:00 UTC.
    late = datetime(2026, 12, 16, 14, 30, tzinfo=UTC)
    assert day_start_utc_iso(late) == "2026-12-15T15:00:00+00:00"
    assert next_reset_utc(late) == datetime(2026, 12, 16, 15, 0, tzinfo=UTC)
    # 00:10 KST on the 17th is a new day
    assert day_start_utc_iso(datetime(2026, 12, 16, 15, 10, tzinfo=UTC)) == "2026-12-16T15:00:00+00:00"
