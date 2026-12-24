"""Shared by the coach, training and chat services."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from uuid import NAMESPACE_URL, uuid4, uuid5
from zoneinfo import ZoneInfo

from app.coach_schemas import CoachProfile, WellnessCheckInResponse
from app.services.coach_repository import CoachRepository

KOREA = ZoneInfo("Asia/Seoul")
RECOVERY_DAYS = 3


class CoachNotFoundError(RuntimeError):
    pass


class CoachValidationError(ValueError):
    pass


def korea_today() -> date:
    return datetime.now(KOREA).date()


def require_profile(profile_id: str, repository: CoachRepository) -> CoachProfile:
    profile = repository.get_profile(profile_id)
    if profile is None:
        raise CoachNotFoundError("profile_not_found")
    return profile


def record_id(prefix: str, profile_id: str, idempotency_key: str | None) -> str:
    """The same key always gives the same id, so a retry after a lost answer cannot add a second record."""
    return f"{prefix}-{uuid5(NAMESPACE_URL, f'{profile_id}:{idempotency_key}') if idempotency_key else uuid4()}"


def recent_wellness(profile_id: str, repository: CoachRepository, today: date | None = None) -> WellnessCheckInResponse | None:
    """The latest check-in while it still describes the body; one tired day must not hold plans back for months."""
    latest = next(reversed(repository.list_wellness(profile_id)), None)
    oldest = ((today or korea_today()) - timedelta(days=RECOVERY_DAYS)).isoformat()
    return latest if latest is not None and latest.logged_on >= oldest else None


def needs_recovery_adjustment(wellness: WellnessCheckInResponse | None) -> bool:
    return bool(wellness and (wellness.energy <= 2 or wellness.sleep_quality <= 2 or wellness.soreness >= 4))
