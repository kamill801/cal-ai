from __future__ import annotations

import json
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app import main
from app.services import apple_notifications
from app.services.apple_notifications import AppleNotificationError, parse_apple_notification

BUNDLE_ID = "com.trustfirstnutrition.app"


@pytest.fixture(scope="module")
def apple_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def signed(key, *, events, aud=BUNDLE_ID, iss="https://appleid.apple.com", events_as_string=True):
    claims = {"iss": iss, "aud": aud, "iat": int(time.time()), "jti": "j1",
              "events": json.dumps(events) if events_as_string else events}
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test"})


def resolver_for(key):
    return lambda token: key.public_key()


@pytest.mark.parametrize("event_type", ["email-disabled", "email-enabled", "consent-revoked", "account-delete"])
def test_verified_events_are_parsed_without_keeping_the_apple_id(apple_key, event_type):
    token = signed(apple_key, events={"type": event_type, "sub": "001234.apple.user", "email": "x@privaterelay.appleid.com"})
    note = parse_apple_notification(token, key_resolver=resolver_for(apple_key), environ={})
    assert note.event_type == event_type
    assert len(note.subject_hash) == 16 and "apple.user" not in note.subject_hash


def test_object_events_claim_is_accepted(apple_key):
    token = signed(apple_key, events={"type": "consent-revoked", "sub": "s"}, events_as_string=False)
    assert parse_apple_notification(token, key_resolver=resolver_for(apple_key), environ={}).event_type == "consent-revoked"


def test_rejects_wrong_signer_audience_issuer_and_events(apple_key):
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ok_events = {"type": "account-delete", "sub": "s"}
    bad = [
        signed(other, events=ok_events),
        signed(apple_key, events=ok_events, aud="com.example.other"),
        signed(apple_key, events=ok_events, iss="https://evil.example"),
        signed(apple_key, events={"type": "unknown", "sub": "s"}),
        signed(apple_key, events={"type": "account-delete"}),
        "not-a-jwt",
        "",
        None,
    ]
    for token in bad:
        with pytest.raises(AppleNotificationError):
            parse_apple_notification(token, key_resolver=resolver_for(apple_key), environ={})


def test_endpoint_accepts_verified_and_rejects_forged(apple_key, monkeypatch, caplog):
    monkeypatch.setattr(apple_notifications, "_default_key_resolver", resolver_for(apple_key))
    monkeypatch.delenv("APPLE_CLIENT_ID", raising=False)
    client = TestClient(main.app)
    token = signed(apple_key, events={"type": "account-delete", "sub": "001234.apple.user", "email": "x@example.com"})
    with caplog.at_level("WARNING"):
        ok = client.post("/webhooks/apple-sign-in", json={"payload": token})
        form = client.post("/webhooks/apple-sign-in", data={"payload": token})
    assert ok.status_code == 200 and ok.json() == {"received": True}
    assert form.status_code == 200
    assert "apple_sign_in_notification_account-delete" in caplog.text
    assert "x@example.com" not in caplog.text and "001234.apple.user" not in caplog.text
    assert client.post("/webhooks/apple-sign-in", json={"payload": "forged"}).status_code == 400
    assert client.post("/webhooks/apple-sign-in", content=b"{not json", headers={"content-type": "application/json"}).status_code == 400
