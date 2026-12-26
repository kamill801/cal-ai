from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from collections.abc import Iterator
from contextlib import suppress
from datetime import UTC, date, datetime, timedelta
from uuid import NAMESPACE_URL, uuid4, uuid5

from app.chat_schemas import (
    AiConsentRequest,
    ChatMessage,
    ChatMessageRequest,
    ChatStateResponse,
    ChatUsage,
    MealEstimate,
    MealEstimateRequest,
    MealEstimateResponse,
    WorkoutNote,
)
from app.coach_schemas import CoachProfile
from app.services.ai_consent import ai_allowed, require_ai_consent, save_ai_consent
from app.services.ai_errors import AnalysisProviderConfigurationError, AnalysisProviderUnavailableError
from app.services.analysis_quota import day_start_utc_iso
from app.services.chat_provider import ChatInterruptedError, ChatProvider, MealProposal, TextDelta, Turn, WorkoutDecision
from app.services.coach import dashboard_today, meal_facts, saved_meals
from app.services.coach_common import korea_today, require_profile
from app.services.coach_repository import CoachRepository, now_iso, one_connection
from app.services.day_plan import decide_workout, load_day_plan, save_day_plan
from app.services.diary import list_direct_meals, nutrition_trend, profile_meal_records
from app.services.follow_up import MESSAGE_KIND, workout_note
from app.services.persistence import PersistenceError, PersistenceRepository
from app.services.training import current_plan, training_stats, workout_history

logger = logging.getLogger(__name__)

CHAT_USAGE_KIND = "chat_usage"
ESTIMATE_USAGE_KIND = "meal_estimate_usage"
VISIBLE_MESSAGES = 60
# The app's own questions and confirmations are part of the conversation too.
HISTORY_TURNS = 20
MAX_CONTEXT_MEALS = 30
# The hosting function never runs longer than this, so an older unfinished answer is dead.
ANSWER_SECONDS = 60
# "혼자해도", "혼자살아서", "피자살" and "뚱뚱하게 살기 싫어요" are everyday sentences in this app, not a crisis.
CRISIS_PATTERN = re.compile(
    r"(?<![혼여남감피과각])자살(?!짝)|(?<![가-힣])자해|(?<![혼각투하먹])자해\s?(?:하고\s?싶|했|충동|를)"
    r"|죽고\s?싶|죽어\s?버리|목숨을\s?끊"
    r"|(?<!하게)(?<!하게 )(?<!처럼)(?<!처럼 )(?:살기\s?싫|살고\s?싶지\s?않)"
)
CRISIS_REPLY = (
    "많이 힘든 상황 같아요. 저는 앱 안의 AI라 직접 도와드릴 수 없지만, 지금 바로 이야기할 수 있는 곳이 있어요. "
    "자살예방 상담전화 109는 24시간 무료예요. 당장 위험하다면 119나 112에 전화해 주세요. 가까운 사람에게도 지금 상태를 꼭 알려 주세요."
)
PROPOSAL_FALLBACK = "아래 내용이 맞는지 확인해 주세요. 저장 전에 고칠 수 있어요."
WORKOUT_FALLBACK = "알겠어요. 오늘 계획에 반영해 뒀어요."


class AnswerInProgressError(RuntimeError):
    """The first request with this message is still being answered."""


class DailyLimitError(RuntimeError):
    def __init__(self, limit: int) -> None:
        super().__init__("daily_limit_reached")
        self.limit = limit


def _limit(name: str, default: int) -> int:
    try:
        return max(0, int((os.environ.get(name) or "").strip() or default))
    except ValueError:
        return default


def chat_daily_limit() -> int:
    return _limit("AI_CHAT_DAILY_LIMIT", 30)


def estimate_daily_limit() -> int:
    return _limit("AI_TEXT_MEAL_DAILY_LIMIT", 20)


@one_connection
def set_ai_consent(
    profile_id: str, payload: AiConsentRequest, *, repository: CoachRepository, meal_repository: PersistenceRepository,
) -> ChatStateResponse:
    save_ai_consent(profile_id, payload, repository)
    return chat_state(profile_id, repository=repository, meal_repository=meal_repository)


@one_connection
def chat_state(
    profile_id: str, *, repository: CoachRepository, meal_repository: PersistenceRepository, today: date | None = None,
) -> ChatStateResponse:
    profile = require_profile(profile_id, repository)
    messages = repository.list_records(profile_id, MESSAGE_KIND, ChatMessage, latest=VISIBLE_MESSAGES)
    proposed = {message.id for message in messages if message.proposal}
    saved = {meal.chat_reply_id for meal in list_direct_meals(profile_id, repository)} if proposed else set()
    # Yesterday's question and workout are only history.
    day = load_day_plan(profile_id, today or korea_today(), repository)
    return ChatStateResponse(
        consented=ai_allowed(profile_id, repository),
        daily_limit=chat_daily_limit(),
        used_today=_used_today(profile, CHAT_USAGE_KIND, repository),
        messages=messages,
        saved_reply_ids=sorted(proposed & saved),
        meals=saved_meals(
            profile_id, {message.meal_id for message in messages if message.meal_id}, repository=repository, meal_repository=meal_repository,
        ),
        open_question_id=day.open_question_id,
        workout_message_id=day.workout_message_id,
    )


@one_connection
def clear_chat(
    profile_id: str, *, repository: CoachRepository, meal_repository: PersistenceRepository, today: date | None = None,
) -> ChatStateResponse:
    require_profile(profile_id, repository)
    # Usage stays, otherwise clearing the conversation would reset the daily limit.
    repository.delete_records(profile_id, MESSAGE_KIND)
    day = load_day_plan(profile_id, today or korea_today(), repository)
    if day.open_question_id or day.workout_message_id:
        # Its question is gone, so it must not keep the next one waiting. The workout itself stays.
        save_day_plan(day.model_copy(update={"open_question_id": None, "workout_message_id": None}), repository)
    return chat_state(profile_id, repository=repository, meal_repository=meal_repository, today=today)


def _used_today(profile: CoachProfile, kind: str, repository: CoachRepository) -> int:
    profiles = repository.list_profiles_for_owner(profile.owner_id) if profile.owner_id else [profile]
    return repository.count_records_since([item.profile_id for item in profiles], kind, day_start_utc_iso())


def _spend(profile: CoachProfile, kind: str, limit: int, repository: CoachRepository, message_id: str | None = None) -> tuple[ChatUsage, int]:
    usage = repository.save_record(kind, ChatUsage(id=f"{kind}-{uuid4()}", profile_id=profile.profile_id, created_at=now_iso(), message_id=message_id))
    if message_id is not None:
        # Written first, then compared, so of two requests at once exactly one goes on.
        alive = (datetime.now(UTC) - timedelta(seconds=ANSWER_SECONDS)).isoformat(timespec="microseconds")
        recent = repository.list_records(profile.profile_id, kind, ChatUsage, latest=10)
        if any(
            item.message_id == message_id and not item.finished and item.created_at >= alive and (item.created_at, item.id) < (usage.created_at, usage.id)
            for item in recent
        ):
            repository.delete_record(profile.profile_id, kind, usage.id)
            raise AnswerInProgressError("chat_answer_in_progress")
    # Count after writing so two requests at once cannot both take the last use.
    used = _used_today(profile, kind, repository)
    if used > limit:
        repository.delete_record(profile.profile_id, kind, usage.id)
        raise DailyLimitError(limit)
    return usage, used


def _safety_id(profile: CoachProfile) -> str:
    return hashlib.sha256(f"malcha:{profile.owner_id or profile.profile_id}".encode()).hexdigest()


@one_connection
def prepare_chat(
    profile_id: str, payload: ChatMessageRequest, *, repository: CoachRepository, meal_repository: PersistenceRepository, provider: ChatProvider,
) -> Iterator[str]:
    """Checks and reads everything first, so failures are normal HTTP errors rather than broken streams."""
    profile = require_profile(profile_id, repository)
    require_ai_consent(profile_id, repository)
    message_id = f"chat-{uuid5(NAMESPACE_URL, f'{profile_id}:{payload.client_message_id}')}"
    reply_id = f"{message_id}-reply"
    question = repository.get_record(profile_id, MESSAGE_KIND, message_id, ChatMessage)
    answered = repository.get_record(profile_id, MESSAGE_KIND, reply_id, ChatMessage)
    if question is not None and answered is not None and answered.status == "complete":
        # The app did not get this answer the first time, so it may not know about a workout set with it.
        return iter([_done(answered, _used_today(profile, CHAT_USAGE_KIND, repository), records_changed=True)])
    text = question.text if question else payload.message
    if CRISIS_PATTERN.search(text):
        # A fixed answer: this must not depend on the model, the limit or the network.
        _save_question(question, message_id, profile_id, text, repository)
        return iter([_done(_save_reply(reply_id, message_id, profile_id, CRISIS_REPLY, "complete", None, repository), _used_today(profile, CHAT_USAGE_KIND, repository))])
    usage, used = _spend(profile, CHAT_USAGE_KIND, chat_daily_limit(), repository, message_id)
    try:
        today = payload.logged_on or korea_today()
        context = chat_context(profile, repository=repository, meal_repository=meal_repository, today=today)
        turns = _turns(profile_id, {message_id, reply_id}, repository)
        _save_question(question, message_id, profile_id, text, repository)
    except Exception:
        repository.delete_record(profile_id, CHAT_USAGE_KIND, usage.id)
        raise
    return _stream(
        profile, provider, context=context, turns=[*turns, ("user", text)], message_id=message_id, reply_id=reply_id,
        usage=usage, used=used, today=today, repository=repository,
    )


def _stream(
    profile: CoachProfile, provider: ChatProvider, *, context: str, turns: list[Turn], message_id: str, reply_id: str,
    usage: ChatUsage, used: int, today: date, repository: CoachRepository,
) -> Iterator[str]:
    parts: list[str] = []
    proposal = None
    decision: WorkoutDecision | None = None
    completed = False

    def finish(status: str) -> ChatMessage:
        workout = None
        if decision is not None and status == "complete":
            with repository.connection_scope():
                plan, decided = decide_workout(
                    profile, load_day_plan(profile.profile_id, today, repository), choice=decision.choice, time=decision.time,
                    message_id=reply_id, repository=repository,
                )
            # Only a chosen workout has something to show; a time or a rest day is just confirmed in words.
            workout = workout_note(plan, decided) if decision.choice not in ("rest", "undecided") else None
        text = "".join(parts).strip() or (WORKOUT_FALLBACK if decision else PROPOSAL_FALLBACK)
        return _save_reply(reply_id, message_id, profile.profile_id, text, status, proposal, repository, workout)

    def release() -> None:
        # Lets the user ask again at once instead of waiting for the unfinished answer to expire.
        with suppress(PersistenceError):
            repository.replace_record(CHAT_USAGE_KIND, usage.model_copy(update={"finished": True}))

    try:
        yield _event({"type": "start", "message_id": message_id, "reply_id": reply_id})
        for event in provider.stream(context=context, turns=turns, safety_id=_safety_id(profile)):
            if isinstance(event, TextDelta):
                parts.append(event.text)
                yield _event({"type": "delta", "text": event.text})
            elif isinstance(event, MealProposal):
                proposal = event.estimate
            elif isinstance(event, WorkoutDecision):
                decision = event
        if not "".join(parts).strip() and proposal is None and decision is None:
            raise ChatInterruptedError("empty_reply")
        reply = finish("complete")
        completed = True
        yield _done(reply, used, records_changed=decision is not None)
    except GeneratorExit:
        # The user left the screen or pressed stop; keep what they already saw.
        if parts and not completed:
            finish("interrupted")
        release()
        raise
    except PersistenceError:
        logger.exception("chat reply could not be saved")
        release()
        yield _event({"type": "error", "message": "답변을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.", "reply": None, "used_today": used})
    except Exception as exc:
        if isinstance(exc, (ChatInterruptedError, AnalysisProviderConfigurationError, AnalysisProviderUnavailableError)):
            logger.warning("chat stream stopped: %s", exc)
        else:
            logger.exception("chat stream failed")
        if parts:
            release()
            yield _event({"type": "error", "message": "답변이 중간에 끊겼어요. 다시 물어봐 주세요.", "reply": finish("interrupted").model_dump(mode="json"), "used_today": used})
            return
        # Nothing was answered, so it does not use up the day's limit.
        repository.delete_record(profile.profile_id, CHAT_USAGE_KIND, usage.id)
        yield _event({"type": "error", "message": "지금은 답변을 가져오지 못했어요. 잠시 후 다시 시도해 주세요.", "reply": None, "used_today": max(0, used - 1)})


def _event(value: dict[str, object]) -> str:
    return f"data: {json.dumps(value, ensure_ascii=False)}\n\n"


def _done(reply: ChatMessage, used: int, *, records_changed: bool = False) -> str:
    return _event({"type": "done", "reply": reply.model_dump(mode="json"), "used_today": used, "records_changed": records_changed})


def _save_question(existing: ChatMessage | None, message_id: str, profile_id: str, text: str, repository: CoachRepository) -> None:
    if existing is None:
        repository.save_record(MESSAGE_KIND, ChatMessage(id=message_id, profile_id=profile_id, role="user", text=text, created_at=now_iso()))


def _save_reply(
    reply_id: str, message_id: str, profile_id: str, text: str, status: str, proposal: MealEstimate | None, repository: CoachRepository,
    workout: WorkoutNote | None = None,
) -> ChatMessage:
    reply = ChatMessage(
        id=reply_id, profile_id=profile_id, role="assistant", text=text, status=status, reply_to=message_id, proposal=proposal, workout=workout,
        created_at=now_iso(),
    )
    if repository.get_record(profile_id, MESSAGE_KIND, message_id, ChatMessage) is None:
        # The user cleared the conversation while this was being written; an answer must not reappear in it.
        return reply
    return repository.replace_record(MESSAGE_KIND, reply)


def _turns(profile_id: str, skip: set[str], repository: CoachRepository) -> list[Turn]:
    messages = [item for item in repository.list_records(profile_id, MESSAGE_KIND, ChatMessage, latest=HISTORY_TURNS + 2) if item.id not in skip]
    return [(item.role, item.text + _card_text(item)) for item in messages[-HISTORY_TURNS:]]


def _card_text(message: ChatMessage) -> str:
    """What the user saw under the message, in words."""
    if message.proposal:
        return f"\n(기록 제안: {message.proposal.name}, 약 {message.proposal.nutrition.calories_kcal}kcal)"
    if message.workout:
        return f"\n(오늘 운동에 넣음: {message.workout.title} - {', '.join(message.workout.exercises)})"
    return ""


def chat_context(profile: CoachProfile, *, repository: CoachRepository, meal_repository: PersistenceRepository, today: date) -> str:
    """Only what the coach needs. No name, email, account id or photo is ever included."""
    profile_id = profile.profile_id
    meals = profile_meal_records(profile_id, repository, meal_repository)
    dashboard = dashboard_today(profile_id, repository=repository, meal_repository=meal_repository, logged_on=today, meal_records=meals)
    trend = nutrition_trend(
        profile, repository=repository, end=today, days=7,
        records=meal_facts(profile_id, repository=repository, meal_repository=meal_repository, records=meals),
    )
    stats = training_stats(profile_id, repository=repository, end=today)
    history = workout_history(profile_id, repository=repository, limit=4)
    plan = current_plan(profile_id, repository=repository)
    weights = repository.list_weight_logs(profile_id)[-6:]
    wellness = repository.list_wellness(profile_id)[-1:]
    onboarding = profile.onboarding
    fasting = dashboard.fasting
    decided = dashboard.training.today
    return json.dumps({
        "today_date": today.isoformat(),
        "profile": {
            "age": onboarding.age, "sex": onboarding.sex, "height_cm": onboarding.height_cm, "goal": onboarding.goal_type,
            "start_weight_kg": onboarding.current_weight_kg, "target_weight_kg": onboarding.target_weight_kg,
            "activity": onboarding.activity_level, "experience": onboarding.experience_level, "equipment": onboarding.available_equipment,
        },
        "today": {
            "target": dashboard.nutrition.target.model_dump(),
            "eaten": dashboard.nutrition.consumed.model_dump(),
            "remaining": dashboard.nutrition.remaining.model_dump(),
            "meals": [{"name": item.name, "type": item.meal_type, "kcal": item.calories_kcal} for item in dashboard.meals[-MAX_CONTEXT_MEALS:]],
            "water_ml": dashboard.water.total_ml,
            "fasting": {"started_at": fasting.started_at, "target_hours": fasting.target_hours} if fasting else None,
            "workout": {
                "status": decided.status, "time": decided.time, "title": decided.day.title if decided.day else None,
                "exercises": [item.name for item in decided.day.exercises] if decided.day else [],
            } if decided else None,
        },
        "last_7_days": {
            "days_with_meals": trend.days_logged,
            "average": trend.average.model_dump() if trend.average else None,
            "daily_kcal": {item.logged_on.isoformat(): item.nutrition.calories_kcal for item in trend.days if item.meals_logged},
        },
        "weights_kg": [{"date": item.logged_on, "kg": item.weight_kg} for item in weights],
        "latest_condition": [{"date": item.logged_on, "energy": item.energy, "sleep": item.sleep_quality, "soreness": item.soreness} for item in wellness],
        "workouts": {
            "sessions_last_7_days": stats.week_sessions,
            "sets_by_part_last_7_days": {item.body_part: item.sets for item in stats.body_parts if item.sets},
            "recent": [
                {"date": item.performed_on, "title": item.workout_title, "minutes": item.duration_minutes, "exercises": [entry.name for entry in item.exercises]}
                for item in history.sessions
            ],
            "best_estimated_1rm_kg": {item.name: item.estimated_1rm_kg for item in stats.records[:6]},
            "next_planned": dashboard.training.next_workout_title,
            "plan": [{"title": day.title, "exercises": [f"{item.name} {item.sets}x{item.reps}" for item in day.exercises]} for day in plan.days] if plan else None,
        },
    }, ensure_ascii=False)


def estimate_meal(profile_id: str, payload: MealEstimateRequest, *, repository: CoachRepository, provider: ChatProvider) -> MealEstimateResponse:
    profile = require_profile(profile_id, repository)
    require_ai_consent(profile_id, repository)
    limit = estimate_daily_limit()
    usage, used = _spend(profile, ESTIMATE_USAGE_KIND, limit, repository)
    try:
        estimate, question = provider.estimate_meal(text=payload.text, meal_type=payload.meal_type, safety_id=_safety_id(profile))
    except (AnalysisProviderConfigurationError, AnalysisProviderUnavailableError):
        # An answer that arrived but could not be read was still paid for, so only a missing one is given back.
        repository.delete_record(profile_id, ESTIMATE_USAGE_KIND, usage.id)
        raise
    return MealEstimateResponse(estimate=estimate, question=question, remaining_today=max(0, limit - used))
