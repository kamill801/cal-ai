"""Sign in with Apple server-to-server notifications.

Apple requires developers based in Korea to register an endpoint that receives these
notifications (from 2026-01-01). Apple POSTs {"payload": "<JWT>"} signed with its
public keys; the JWT's "events" claim says that a user turned email forwarding on or
off, stopped using Sign in with Apple for this app (consent-revoked), or deleted their
Apple Account (account-delete).

The endpoint verifies the signature, issuer and audience, then records the event type
and a hash of the Apple user identifier for the operator. It never logs email addresses.
Apple may deliver the same event more than once, so handling must stay idempotent.
"""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass

import jwt

from app.services.apple_revocation import APPLE_AUDIENCE, DEFAULT_APPLE_CLIENT_ID

APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys"
KNOWN_EVENT_TYPES = frozenset({"email-disabled", "email-enabled", "consent-revoked", "account-delete"})
MAX_PAYLOAD_LENGTH = 16_384

_jwk_client: jwt.PyJWKClient | None = None


class AppleNotificationError(ValueError):
    pass


@dataclass(frozen=True)
class AppleNotification:
    event_type: str
    subject_hash: str


def _default_key_resolver(token: str):
    global _jwk_client
    if _jwk_client is None:
        _jwk_client = jwt.PyJWKClient(APPLE_KEYS_URL, cache_keys=True, timeout=5)
    return _jwk_client.get_signing_key_from_jwt(token).key


def apple_client_id(environ: Mapping[str, str] | None = None) -> str:
    env = os.environ if environ is None else environ
    return (env.get("APPLE_CLIENT_ID") or "").strip() or DEFAULT_APPLE_CLIENT_ID


def parse_apple_notification(
    payload: object,
    *,
    key_resolver: Callable[[str], object] | None = None,
    environ: Mapping[str, str] | None = None,
) -> AppleNotification:
    if not isinstance(payload, str) or not 0 < len(payload) <= MAX_PAYLOAD_LENGTH:
        raise AppleNotificationError("invalid_payload")
    resolver = key_resolver or _default_key_resolver
    try:
        key = resolver(payload)
        claims = jwt.decode(
            payload,
            key=key,
            algorithms=["RS256"],
            audience=apple_client_id(environ),
            issuer=APPLE_AUDIENCE,
            options={"require": ["iss", "aud", "iat", "events"]},
        )
    except AppleNotificationError:
        raise
    except Exception:  # signature, claims, key fetch: all mean "not a verified Apple notification"
        raise AppleNotificationError("invalid_signature") from None
    events = claims.get("events")
    if isinstance(events, str):
        try:
            events = json.loads(events)
        except ValueError:
            raise AppleNotificationError("invalid_events") from None
    if not isinstance(events, dict):
        raise AppleNotificationError("invalid_events")
    event_type = events.get("type")
    subject = events.get("sub")
    if event_type not in KNOWN_EVENT_TYPES or not isinstance(subject, str) or not subject:
        raise AppleNotificationError("invalid_events")
    return AppleNotification(
        event_type=event_type,
        subject_hash=hashlib.sha256(subject.encode()).hexdigest()[:16],
    )
