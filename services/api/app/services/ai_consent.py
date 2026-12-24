"""One agreement for every AI feature: it is asked before the first use and never again unless the recipient changes."""

from __future__ import annotations

from app.chat_schemas import AI_POLICY_VERSION, AI_RECIPIENT, AiConsent, AiConsentRequest
from app.services.coach_common import require_profile
from app.services.coach_repository import CoachRepository, now_iso

# Stored under its first name, from when only chat and text estimates asked.
CONSENT_KIND = "ai_text_consent"


class AiConsentRequiredError(RuntimeError):
    pass


class AiConsentOutdatedError(RuntimeError):
    """The app that asked named another company, so its answer does not cover this one."""


def ai_allowed(profile_id: str, repository: CoachRepository) -> bool:
    saved = repository.get_record(profile_id, CONSENT_KIND, f"{CONSENT_KIND}-{profile_id}", AiConsent)
    return saved is not None and saved.accepted and saved.recipient == AI_RECIPIENT


def require_ai_consent(profile_id: str, repository: CoachRepository) -> None:
    if not ai_allowed(profile_id, repository):
        raise AiConsentRequiredError("ai_consent_required")


def save_ai_consent(profile_id: str, payload: AiConsentRequest, repository: CoachRepository) -> None:
    require_profile(profile_id, repository)
    if payload.accepted and payload.recipient != AI_RECIPIENT:
        raise AiConsentOutdatedError("ai_consent_outdated")
    repository.replace_record(CONSENT_KIND, AiConsent(
        id=f"{CONSENT_KIND}-{profile_id}", profile_id=profile_id, accepted=payload.accepted, recipient=AI_RECIPIENT,
        policy_version=AI_POLICY_VERSION, decided_at=now_iso(), created_at=now_iso(),
    ))
