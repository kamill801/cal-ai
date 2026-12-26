"""Daily photo analysis limit for signed-in users, per Korean calendar day.

While checkout is closed nobody can upgrade, so everyone shares one wider limit,
OPEN_ACCESS_DAILY_PHOTO_ANALYSES (default 5), which only caps the AI cost. Once
checkout opens (revenuecat_configured), free users get FREE_DAILY_PHOTO_ANALYSES
(default 2). Pro subscribers are unlimited. Failed analyses do not count.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from app.services.revenuecat import revenuecat_configured

DEFAULT_FREE_DAILY_PHOTO_ANALYSES = 2
DEFAULT_OPEN_ACCESS_DAILY_PHOTO_ANALYSES = 5
QUOTA_TIMEZONE = ZoneInfo("Asia/Seoul")
LIMIT_REACHED_CODE = "daily_analysis_limit_reached"


@dataclass(frozen=True)
class AnalysisQuota:
    """limit is None when the user is not limited (Pro, or the limit is off)."""

    limit: int | None
    used: int

    @property
    def remaining(self) -> int | None:
        return None if self.limit is None else max(0, self.limit - self.used)

    @property
    def exhausted(self) -> bool:
        return self.limit is not None and self.used >= self.limit


def daily_limit() -> int:
    if revenuecat_configured():
        return _limit("FREE_DAILY_PHOTO_ANALYSES", DEFAULT_FREE_DAILY_PHOTO_ANALYSES)
    return _limit("OPEN_ACCESS_DAILY_PHOTO_ANALYSES", DEFAULT_OPEN_ACCESS_DAILY_PHOTO_ANALYSES)


def _limit(name: str, default: int) -> int:
    try:
        return max(0, int((os.environ.get(name) or "").strip() or default))
    except ValueError:
        return default


def quota_exempt(owner_id: str | None) -> bool:
    """App Store / Play review accounts listed in ANALYSIS_QUOTA_EXEMPT_OWNER_IDS skip the free limit."""
    if not owner_id:
        return False
    raw = os.environ.get("ANALYSIS_QUOTA_EXEMPT_OWNER_IDS") or ""
    return owner_id in {item.strip() for item in raw.split(",") if item.strip()}


def day_start_utc_iso(now: datetime | None = None) -> str:
    """Start of today in Korea, as a UTC ISO string comparable with analysis_jobs.created_at."""
    local_now = (now or datetime.now(UTC)).astimezone(QUOTA_TIMEZONE)
    start = datetime.combine(local_now.date(), time.min, tzinfo=QUOTA_TIMEZONE)
    return start.astimezone(UTC).isoformat(timespec="seconds")


def next_reset_utc(now: datetime | None = None) -> datetime:
    local_now = (now or datetime.now(UTC)).astimezone(QUOTA_TIMEZONE)
    tomorrow = datetime.combine(local_now.date() + timedelta(days=1), time.min, tzinfo=QUOTA_TIMEZONE)
    return tomorrow.astimezone(UTC)


def analysis_quota(*, owner_id: str | None, entitled: bool, repository, now: datetime | None = None) -> AnalysisQuota:
    if not owner_id or entitled or quota_exempt(owner_id):
        return AnalysisQuota(limit=None, used=0)
    used = repository.count_owner_analysis_jobs_since(owner_id, day_start_utc_iso(now))
    return AnalysisQuota(limit=daily_limit(), used=used)


def limit_reached_message(limit: int) -> str:
    if not revenuecat_configured():
        return f"오늘 사진 분석 {limit}회를 모두 썼어요. 내일 0시부터 다시 분석할 수 있어요. 직접 입력은 계속 쓸 수 있어요."
    return f"오늘 무료 사진 분석 {limit}회를 모두 썼어요. 내일 다시 이용하거나 Pro로 제한 없이 분석할 수 있어요."
