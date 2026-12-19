from __future__ import annotations

from urllib.parse import parse_qs

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from app import account_routes, main
from app.services.apple_revocation import (
    APPLE_REVOKE_URL,
    APPLE_TOKEN_URL,
    AppleSignInRevoker,
    revoke_apple_sign_in,
)
from app.services.account_deletion import AccountDeletionError
from app.services.auth import AuthenticatedUser, AuthenticationError

OWNER = "apple-revocation-owner"


@pytest.fixture(scope="module")
def key_pair():
    private = ec.generate_private_key(ec.SECP256R1())
    pem = private.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    return pem, private.public_key()


@pytest.fixture
def apple_env(key_pair):
    pem, _ = key_pair
    return {"APPLE_TEAM_ID": "TEAM123456", "APPLE_KEY_ID": "KEY1234567", "APPLE_PRIVATE_KEY": pem.replace("\n", "\\n")}


def recording_factory(responses):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        form = {key: values[0] for key, values in parse_qs(request.content.decode()).items()}
        calls.append((str(request.url), form))
        return responses[str(request.url)]

    return calls, (lambda: httpx.Client(transport=httpx.MockTransport(handler)))


def test_not_configured_without_team_key_or_private_key(apple_env):
    assert AppleSignInRevoker.from_environment({}) is None
    for missing in apple_env:
        partial = {k: v for k, v in apple_env.items() if k != missing}
        assert AppleSignInRevoker.from_environment(partial) is None
    assert revoke_apple_sign_in("code", {}) == "not_configured"


def test_client_secret_is_es256_jwt_for_the_bundle_id(apple_env, key_pair):
    revoker = AppleSignInRevoker.from_environment(apple_env)
    assert revoker is not None and revoker.client_id == "com.trustfirstnutrition.app"
    assert "PRIVATE" not in repr(revoker)
    token = revoker.client_secret(now=1_800_000_000)
    assert jwt.get_unverified_header(token) == {"alg": "ES256", "kid": "KEY1234567", "typ": "JWT"}
    claims = jwt.decode(
        token, key_pair[1], algorithms=["ES256"], audience="https://appleid.apple.com",
        options={"verify_exp": False, "verify_iat": False},
    )
    assert claims == {
        "iss": "TEAM123456", "iat": 1_800_000_000, "exp": 1_800_000_300,
        "aud": "https://appleid.apple.com", "sub": "com.trustfirstnutrition.app",
    }


def test_exchanges_code_then_revokes_refresh_token(apple_env):
    revoker = AppleSignInRevoker.from_environment(apple_env)
    calls, factory = recording_factory({
        APPLE_TOKEN_URL: httpx.Response(200, json={"access_token": "a", "refresh_token": "r", "id_token": "i"}),
        APPLE_REVOKE_URL: httpx.Response(200),
    })
    assert revoker.revoke_authorization_code("one-time-code", factory) is True
    (token_url, token_form), (revoke_url, revoke_form) = calls
    assert token_url == APPLE_TOKEN_URL and revoke_url == APPLE_REVOKE_URL
    assert token_form["grant_type"] == "authorization_code" and token_form["code"] == "one-time-code"
    assert token_form["client_id"] == revoke_form["client_id"] == "com.trustfirstnutrition.app"
    assert revoke_form["token"] == "r" and revoke_form["token_type_hint"] == "refresh_token"
    assert revoke_form["client_secret"] == token_form["client_secret"]


def test_falls_back_to_access_token_and_reports_failures(apple_env):
    revoker = AppleSignInRevoker.from_environment(apple_env)
    calls, factory = recording_factory({
        APPLE_TOKEN_URL: httpx.Response(200, json={"access_token": "a"}),
        APPLE_REVOKE_URL: httpx.Response(200),
    })
    assert revoker.revoke_authorization_code("code", factory) is True
    assert calls[1][1]["token"] == "a" and calls[1][1]["token_type_hint"] == "access_token"

    for token_response, revoke_status in (
        (httpx.Response(400, json={"error": "invalid_grant"}), 200),
        (httpx.Response(200, json={}), 200),
        (httpx.Response(200, text="not json"), 200),
        (httpx.Response(200, json={"refresh_token": "r"}), 400),
    ):
        calls, factory = recording_factory({APPLE_TOKEN_URL: token_response, APPLE_REVOKE_URL: httpx.Response(revoke_status)})
        assert revoker.revoke_authorization_code("code", factory) is False

    def broken():
        raise httpx.ConnectError("offline")

    assert revoker.revoke_authorization_code("code", lambda: httpx.Client(transport=httpx.MockTransport(lambda r: broken()))) is False
    for bad in ("", "with space", "x" * 1025, "코드"):
        assert revoker.revoke_authorization_code(bad, factory) is False


@pytest.fixture
def client(monkeypatch):
    def authenticate(authorization):
        if not authorization or not authorization.startswith("Bearer "):
            raise AuthenticationError("fixture_missing_token")
        return AuthenticatedUser(user_id=authorization.removeprefix("Bearer "), provider="apple")

    monkeypatch.setattr(main, "authenticate_bearer_token", authenticate)
    monkeypatch.setenv("STORAGE_PROVIDER", "local")
    monkeypatch.setenv("ACCOUNT_DELETION_ENABLED", "false")
    monkeypatch.setenv("ACCOUNT_DELETION_WORKER_ENABLED", "false")
    with TestClient(main.app) as result:
        result.headers["Authorization"] = f"Bearer {OWNER}"
        yield result


def test_account_deletion_revokes_apple_grant_after_deletion_is_accepted(client, monkeypatch):
    order = []
    monkeypatch.setattr(account_routes, "revoke_apple_sign_in", lambda code: order.append(("revoke", code)) or "revoked")
    monkeypatch.setattr(account_routes, "delete_account", lambda owner: order.append(("delete", owner)) or "pending")
    response = client.request("DELETE", "/v1/account", json={"confirm": True, "apple_authorization_code": "fresh-code"})
    assert response.status_code == 202
    assert order == [("delete", OWNER), ("revoke", "fresh-code")]


def test_refused_deletion_keeps_the_apple_grant(client, monkeypatch):
    revoked = []

    def refuse(owner):
        raise AccountDeletionError("account_deletion_disabled")

    monkeypatch.setattr(account_routes, "revoke_apple_sign_in", lambda code: revoked.append(code) or "revoked")
    monkeypatch.setattr(account_routes, "delete_account", refuse)
    response = client.request("DELETE", "/v1/account", json={"confirm": True, "apple_authorization_code": "fresh-code"})
    assert response.status_code == 503
    assert revoked == []


def test_account_deletion_without_code_or_with_failed_revocation_still_deletes(client, monkeypatch):
    revoked, deleted = [], []
    monkeypatch.setattr(account_routes, "revoke_apple_sign_in", lambda code: revoked.append(code) or "failed")
    monkeypatch.setattr(account_routes, "delete_account", lambda owner: deleted.append(owner) or "deleted")
    assert client.request("DELETE", "/v1/account", json={"confirm": True}).status_code == 200
    assert revoked == [] and deleted == [OWNER]
    assert client.request("DELETE", "/v1/account", json={"confirm": True, "apple_authorization_code": "c"}).status_code == 200
    assert revoked == ["c"] and deleted == [OWNER, OWNER]


@pytest.mark.parametrize("code", ["", "has space", "x" * 1025, 123])
def test_account_deletion_rejects_malformed_apple_code(client, monkeypatch, code):
    called = []
    monkeypatch.setattr(account_routes, "revoke_apple_sign_in", lambda c: called.append(c) or "revoked")
    monkeypatch.setattr(account_routes, "delete_account", lambda owner: called.append(owner) or "deleted")
    response = client.request("DELETE", "/v1/account", json={"confirm": True, "apple_authorization_code": code})
    assert response.status_code == 422 and called == []
