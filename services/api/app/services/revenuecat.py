"""RevenueCat webhook parsing for Google Play subscriptions.

RevenueCat is the only source of purchase state. The app never reports purchases
directly; it only refreshes `/v1/billing/status` after RevenueCat notifies us.
"""
from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from hmac import compare_digest

PROVIDER = "revenuecat"
PRO_PLAN = "pro"
# Statuses that keep Pro access until `current_period_end`.
ENTITLED_STATUSES = frozenset({"active", "trialing", "canceled", "billing_issue", "paused"})

_ACTIVE_EVENTS = frozenset({
    "INITIAL_PURCHASE", "RENEWAL", "UNCANCELLATION", "PRODUCT_CHANGE",
    "SUBSCRIPTION_EXTENDED", "TEMPORARY_ENTITLEMENT_GRANT", "REFUND_REVERSED",
})
_PAYMENT_EVENTS = frozenset({"INITIAL_PURCHASE", "RENEWAL", "NON_RENEWING_PURCHASE"})
_MAX_ID_LENGTH = 180


class RevenueCatEventError(ValueError):
    """The webhook body is not a usable RevenueCat event."""


@dataclass(frozen=True)
class SubscriptionUpdate:
    subscription_id: str
    user_id: str
    product_id: str
    status: str
    current_period_end: datetime | None
    event_at: datetime


@dataclass(frozen=True)
class PaymentUpdate:
    payment_id: str
    user_id: str
    product_id: str
    amount: int
    currency: str
    status: str
    event_at: datetime


@dataclass(frozen=True)
class BillingEvent:
    event_type: str
    subscription: SubscriptionUpdate | None
    payment: PaymentUpdate | None
    transfer_from: tuple[str, ...] = ()
    transfer_to: str | None = None
    ignored_reason: str | None = None


def webhook_secret(env: Mapping[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    return (env.get("REVENUECAT_WEBHOOK_SECRET") or "").strip()


def webhook_authorized(header: str | None, env: Mapping[str, str] | None = None) -> bool:
    secret = webhook_secret(env)
    # An unset secret keeps the endpoint closed instead of accepting anything.
    return bool(secret) and compare_digest((header or "").encode(), f"Bearer {secret}".encode())


def revenuecat_configured(env: Mapping[str, str] | None = None) -> bool:
    env = os.environ if env is None else env
    provider = (env.get("PAYMENT_PROVIDER") or "").strip().lower()
    return provider == PROVIDER and bool(webhook_secret(env))


def accept_sandbox(env: Mapping[str, str] | None = None) -> bool:
    env = os.environ if env is None else env
    return (env.get("REVENUECAT_ACCEPT_SANDBOX") or "").strip().lower() == "true"


def is_entitled(status: str, current_period_end: datetime | None, now: datetime) -> bool:
    return status in ENTITLED_STATUSES and current_period_end is not None and current_period_end > now


def parse_event(body: object, *, allow_sandbox: bool) -> BillingEvent:
    if not isinstance(body, dict) or not isinstance(body.get("event"), dict):
        raise RevenueCatEventError("event_missing")
    event = body["event"]
    event_type = _text(event.get("type"), "type")
    if event_type == "TEST":
        return BillingEvent(event_type, None, None, ignored_reason="test_event")
    if (event.get("environment") or "PRODUCTION") == "SANDBOX" and not allow_sandbox:
        return BillingEvent(event_type, None, None, ignored_reason="sandbox_disabled")
    event_at = _millis(event.get("event_timestamp_ms"), "event_timestamp_ms")

    if event_type == "TRANSFER":
        sources = tuple(_owned_ids(event.get("transferred_from")))
        targets = _owned_ids(event.get("transferred_to"))
        if not sources or not targets:
            return BillingEvent(event_type, None, None, ignored_reason="anonymous_transfer")
        return BillingEvent(event_type, None, None, transfer_from=sources, transfer_to=targets[0])

    user_id = _owned_user_id(event)
    if user_id is None:
        # Purchases are only offered after sign-in, so anonymous ids carry no account.
        return BillingEvent(event_type, None, None, ignored_reason="anonymous_user")
    product_id = _text(event.get("product_id"), "product_id")
    original_transaction = _optional_text(event.get("original_transaction_id")) or _optional_text(event.get("transaction_id"))
    expiration = _optional_millis(event.get("expiration_at_ms"))

    status: str | None = None
    if event_type in _ACTIVE_EVENTS:
        status = "trialing" if event.get("period_type") == "TRIAL" else "active"
    elif event_type == "CANCELLATION":
        status = "refunded" if event.get("cancel_reason") == "CUSTOMER_SUPPORT" else "canceled"
    elif event_type == "BILLING_ISSUE":
        status = "billing_issue"
    elif event_type == "SUBSCRIPTION_PAUSED":
        status = "paused"
    elif event_type == "EXPIRATION":
        status = "expired"

    subscription = None
    if status is not None and original_transaction and event_type != "NON_RENEWING_PURCHASE":
        subscription = SubscriptionUpdate(
            subscription_id=f"{PROVIDER}:{original_transaction}"[:_MAX_ID_LENGTH],
            user_id=user_id, product_id=product_id, status=status,
            current_period_end=expiration, event_at=event_at,
        )

    payment = None
    transaction = _optional_text(event.get("transaction_id"))
    if transaction and (event_type in _PAYMENT_EVENTS or status == "refunded"):
        currency = (_optional_text(event.get("currency")) or "KRW").upper()[:3]
        amount = event.get("price_in_purchased_currency")
        payment = PaymentUpdate(
            payment_id=f"{PROVIDER}:{transaction}"[:_MAX_ID_LENGTH],
            user_id=user_id, product_id=product_id,
            amount=max(0, round(amount)) if isinstance(amount, (int, float)) and not isinstance(amount, bool) else 0,
            currency=currency,
            status="refunded" if status == "refunded" else "paid",
            event_at=event_at,
        )
    if subscription is None and payment is None:
        return BillingEvent(event_type, None, None, ignored_reason="no_billing_change")
    return BillingEvent(event_type, subscription, payment)


def _owned_user_id(event: Mapping[str, object]) -> str | None:
    for key in ("app_user_id", "original_app_user_id"):
        ids = _owned_ids([event.get(key)])
        if ids:
            return ids[0]
    ids = _owned_ids(event.get("aliases"))
    return ids[0] if ids else None


def _owned_ids(values: object) -> list[str]:
    if not isinstance(values, list):
        return []
    return [value for value in values
            if isinstance(value, str) and value.strip() and not value.startswith("$RCAnonymousID:")
            and len(value) <= _MAX_ID_LENGTH]


def _text(value: object, field: str) -> str:
    text = _optional_text(value)
    if text is None:
        raise RevenueCatEventError(f"{field}_missing")
    return text


def _optional_text(value: object) -> str | None:
    if isinstance(value, str) and value.strip():
        return value.strip()[:_MAX_ID_LENGTH]
    return None


def _millis(value: object, field: str) -> datetime:
    parsed = _optional_millis(value)
    if parsed is None:
        raise RevenueCatEventError(f"{field}_missing")
    return parsed


def _optional_millis(value: object) -> datetime | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        return datetime.fromtimestamp(value / 1000, UTC)
    except (OverflowError, OSError, ValueError):
        return None
