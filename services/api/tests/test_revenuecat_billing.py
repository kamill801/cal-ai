from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app import main
from app.services.analytics_repository import get_analytics_repository
from app.services.auth import AuthenticatedUser
from app.services.revenuecat import parse_event

client = TestClient(main.app)
SECRET = "rc-test-webhook-secret"
AUTH = {"Authorization": f"Bearer {SECRET}"}


def ms(value: datetime) -> int:
    return int(value.timestamp() * 1000)


def rc_event(event_type: str, *, at: datetime, user: str = "member-1", expires: datetime | None = None,
             transaction: str = "GPA.1-1", original: str = "GPA.1", **extra: object) -> dict[str, object]:
    event: dict[str, object] = {
        "type": event_type, "id": f"evt-{event_type}-{ms(at)}", "app_user_id": user,
        "original_app_user_id": user, "aliases": [user], "product_id": "malcha_pro_monthly",
        "entitlement_ids": ["pro"], "period_type": "NORMAL", "environment": "PRODUCTION",
        "store": "PLAY_STORE", "event_timestamp_ms": ms(at), "purchased_at_ms": ms(at),
        "expiration_at_ms": ms(expires) if expires else None, "transaction_id": transaction,
        "original_transaction_id": original, "price_in_purchased_currency": 9900, "currency": "KRW",
    }
    event.update(extra)
    return {"api_version": "1.0", "event": event}


@pytest.fixture
def configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PAYMENT_PROVIDER", "revenuecat")
    monkeypatch.setenv("REVENUECAT_WEBHOOK_SECRET", SECRET)
    monkeypatch.delenv("REVENUECAT_ACCEPT_SANDBOX", raising=False)


def signed_in(monkeypatch: pytest.MonkeyPatch, user_id: str = "member-1") -> dict[str, str]:
    monkeypatch.setenv("AUTH_PROVIDER", "supabase")
    monkeypatch.setattr(main, "authenticate_bearer_token", lambda _authorization: AuthenticatedUser(
        user_id=user_id, provider="kakao", email=None, display_name=None))
    return {"Authorization": "Bearer member-token"}


def test_webhook_is_closed_without_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("REVENUECAT_WEBHOOK_SECRET", raising=False)
    now = datetime.now(UTC)
    response = client.post("/webhooks/revenuecat", json=rc_event("INITIAL_PURCHASE", at=now), headers={"Authorization": "Bearer "})
    assert response.status_code == 401


def test_webhook_rejects_wrong_secret(configured) -> None:
    now = datetime.now(UTC)
    response = client.post("/webhooks/revenuecat", json=rc_event("INITIAL_PURCHASE", at=now),
                           headers={"Authorization": "Bearer wrong"})
    assert response.status_code == 401
    assert get_analytics_repository().billing_snapshot("member-1")[3] is False


def test_purchase_grants_pro_and_records_payment(configured, monkeypatch) -> None:
    now = datetime.now(UTC)
    response = client.post("/webhooks/revenuecat", headers=AUTH,
                           json=rc_event("INITIAL_PURCHASE", at=now, expires=now + timedelta(days=30)))
    assert response.status_code == 200
    assert response.json() == {"accepted": True, "applied": True}
    assert response.headers["cache-control"] == "no-store"

    status = client.get("/v1/billing/status", headers=signed_in(monkeypatch)).json()
    assert status["checkout_available"] is True
    assert status["provider"] == "revenuecat"
    assert status["entitled"] is True
    assert status["plan"] == "pro" and status["status"] == "active"

    overview = get_analytics_repository().overview().payments
    assert overview.gross_revenue_krw == 9900
    assert overview.active_subscriptions == 1
    assert overview.provider_configured is True


def test_cancellation_keeps_access_until_period_end_then_expiration_removes_it(configured, monkeypatch) -> None:
    now = datetime.now(UTC)
    end = now + timedelta(days=20)
    client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("INITIAL_PURCHASE", at=now - timedelta(days=10), expires=end))
    client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("CANCELLATION", at=now, expires=end, cancel_reason="UNSUBSCRIBE"))
    assert get_analytics_repository().billing_snapshot("member-1")[1:] == ("canceled", end.replace(microsecond=(end.microsecond // 1000) * 1000), True)

    client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("EXPIRATION", at=now + timedelta(seconds=1), expires=now))
    status = client.get("/v1/billing/status", headers=signed_in(monkeypatch)).json()
    assert status["entitled"] is False and status["status"] == "expired"


def test_refund_removes_access_and_marks_payment_refunded(configured) -> None:
    now = datetime.now(UTC)
    end = now + timedelta(days=30)
    client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("INITIAL_PURCHASE", at=now - timedelta(minutes=5), expires=end))
    client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("CANCELLATION", at=now, expires=end, cancel_reason="CUSTOMER_SUPPORT"))
    repo = get_analytics_repository()
    assert repo.billing_snapshot("member-1")[1] == "refunded"
    assert repo.billing_snapshot("member-1")[3] is False
    payments = repo.overview().payments
    assert payments.refunded_count == 1 and payments.gross_revenue_krw == 0


def test_older_event_never_overwrites_newer_state(configured) -> None:
    now = datetime.now(UTC)
    end = now + timedelta(days=30)
    client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("EXPIRATION", at=now, expires=now - timedelta(seconds=1)))
    late = client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("RENEWAL", at=now - timedelta(hours=1), expires=end, transaction="GPA.1-2"))
    assert late.status_code == 200
    assert get_analytics_repository().billing_snapshot("member-1")[1] == "expired"


def test_redelivered_event_is_idempotent(configured) -> None:
    now = datetime.now(UTC)
    payload = rc_event("RENEWAL", at=now, expires=now + timedelta(days=30), transaction="GPA.1-3")
    for _ in range(3):
        assert client.post("/webhooks/revenuecat", headers=AUTH, json=payload).status_code == 200
    payments = get_analytics_repository().overview().payments
    assert payments.paid_count == 1 and payments.gross_revenue_krw == 9900


def test_sandbox_and_anonymous_and_test_events_are_ignored(configured, monkeypatch) -> None:
    now = datetime.now(UTC)
    cases = [
        (rc_event("INITIAL_PURCHASE", at=now, expires=now + timedelta(days=1), environment="SANDBOX"), "sandbox_disabled"),
        (rc_event("INITIAL_PURCHASE", at=now, expires=now + timedelta(days=1), user="$RCAnonymousID:abc",
                  original_app_user_id="$RCAnonymousID:abc", aliases=["$RCAnonymousID:abc"]), "anonymous_user"),
        (rc_event("TEST", at=now), "test_event"),
    ]
    for payload, reason in cases:
        response = client.post("/webhooks/revenuecat", headers=AUTH, json=payload)
        assert response.status_code == 200
        assert response.json()["reason"] == reason
    assert get_analytics_repository().overview().payments.paid_count == 0

    monkeypatch.setenv("REVENUECAT_ACCEPT_SANDBOX", "true")
    response = client.post("/webhooks/revenuecat", headers=AUTH, json=cases[0][0])
    assert response.json() == {"accepted": True, "applied": True}


def test_transfer_moves_subscription_between_accounts(configured) -> None:
    now = datetime.now(UTC)
    client.post("/webhooks/revenuecat", headers=AUTH, json=rc_event("INITIAL_PURCHASE", at=now - timedelta(minutes=1), expires=now + timedelta(days=30)))
    transfer = {"api_version": "1.0", "event": {"type": "TRANSFER", "event_timestamp_ms": ms(now),
                "transferred_from": ["member-1"], "transferred_to": ["member-2"], "environment": "PRODUCTION"}}
    assert client.post("/webhooks/revenuecat", headers=AUTH, json=transfer).json()["applied"] is True
    repo = get_analytics_repository()
    assert repo.billing_snapshot("member-1")[3] is False
    assert repo.billing_snapshot("member-2")[3] is True


@pytest.mark.parametrize("body", [b"not json", b"[]", b'{"event": {"type": "RENEWAL"}}'])
def test_malformed_events_are_rejected(configured, body: bytes) -> None:
    response = client.post("/webhooks/revenuecat", headers={**AUTH, "Content-Type": "application/json"}, content=body)
    assert response.status_code == 400


def test_oversized_body_is_rejected(configured) -> None:
    response = client.post("/webhooks/revenuecat", headers={**AUTH, "Content-Type": "application/json"},
                           content=b"{" + b" " * (65 * 1024) + b"}")
    assert response.status_code == 413


def test_trial_period_is_reported_as_trialing() -> None:
    now = datetime.now(UTC)
    event = parse_event(rc_event("INITIAL_PURCHASE", at=now, expires=now + timedelta(days=7), period_type="TRIAL"), allow_sandbox=False)
    assert event.subscription is not None and event.subscription.status == "trialing"
