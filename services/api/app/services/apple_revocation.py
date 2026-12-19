"""Revoke a user's Sign in with Apple grant when they delete their account.

App Store guideline 5.1.1(v): apps offering Sign in with Apple must revoke the user's
tokens through Apple's REST API on account deletion. The app re-authenticates with
Apple right before deletion and sends the fresh one-time authorization code; this
module exchanges it for a refresh token and revokes that token. Nothing is stored.

Server-only configuration (never in the app or the repository):
  APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY (the .p8 PEM text; literal "\\n" allowed),
  APPLE_CLIENT_ID (defaults to the app bundle ID).
Without it, revocation is skipped and account deletion continues.
"""

from __future__ import annotations

import os
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

import httpx
import jwt

APPLE_AUDIENCE = "https://appleid.apple.com"
APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token"
APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke"
DEFAULT_APPLE_CLIENT_ID = "com.trustfirstnutrition.app"
MAX_AUTHORIZATION_CODE_LENGTH = 1024


def valid_authorization_code(code: object) -> bool:
    return (
        isinstance(code, str)
        and 0 < len(code) <= MAX_AUTHORIZATION_CODE_LENGTH
        and code.isascii()
        and not any(char.isspace() for char in code)
    )


@dataclass(frozen=True)
class AppleSignInRevoker:
    team_id: str
    key_id: str
    client_id: str
    private_key: str = field(repr=False)

    @classmethod
    def from_environment(cls, environ: Mapping[str, str] | None = None) -> AppleSignInRevoker | None:
        env = os.environ if environ is None else environ
        team_id = env.get("APPLE_TEAM_ID", "").strip()
        key_id = env.get("APPLE_KEY_ID", "").strip()
        private_key = env.get("APPLE_PRIVATE_KEY", "").strip().replace("\\n", "\n")
        client_id = env.get("APPLE_CLIENT_ID", "").strip() or DEFAULT_APPLE_CLIENT_ID
        if not team_id or not key_id or "PRIVATE KEY" not in private_key:
            return None
        return cls(team_id=team_id, key_id=key_id, client_id=client_id, private_key=private_key)

    def client_secret(self, now: float | None = None) -> str:
        issued_at = int(time.time() if now is None else now)
        return jwt.encode(
            {"iss": self.team_id, "iat": issued_at, "exp": issued_at + 300, "aud": APPLE_AUDIENCE, "sub": self.client_id},
            self.private_key,
            algorithm="ES256",
            headers={"kid": self.key_id},
        )

    def revoke_authorization_code(
        self, code: str, client_factory: Callable[[], httpx.Client] | None = None
    ) -> bool:
        """Exchange the one-time code and revoke the grant. Never raises; returns success."""
        if not valid_authorization_code(code):
            return False
        factory = client_factory or (lambda: httpx.Client(timeout=httpx.Timeout(8.0, connect=3.0), follow_redirects=False))
        try:
            secret = self.client_secret()
            with factory() as client:
                exchanged = client.post(
                    APPLE_TOKEN_URL,
                    data={"client_id": self.client_id, "client_secret": secret, "code": code, "grant_type": "authorization_code"},
                )
                if exchanged.status_code != 200:
                    return False
                tokens = exchanged.json()
                if not isinstance(tokens, dict):
                    return False
                if isinstance(tokens.get("refresh_token"), str) and tokens["refresh_token"]:
                    token, hint = tokens["refresh_token"], "refresh_token"
                elif isinstance(tokens.get("access_token"), str) and tokens["access_token"]:
                    token, hint = tokens["access_token"], "access_token"
                else:
                    return False
                revoked = client.post(
                    APPLE_REVOKE_URL,
                    data={"client_id": self.client_id, "client_secret": secret, "token": token, "token_type_hint": hint},
                )
                return revoked.status_code == 200
        except (httpx.HTTPError, OSError, ValueError, jwt.PyJWTError):
            # No Apple response body, token, or key material leaves this function.
            return False


def revoke_apple_sign_in(code: str, environ: Mapping[str, str] | None = None) -> str:
    """Best effort. Returns "revoked", "failed", or "not_configured"."""
    revoker = AppleSignInRevoker.from_environment(environ)
    if revoker is None:
        return "not_configured"
    return "revoked" if revoker.revoke_authorization_code(code) else "failed"
