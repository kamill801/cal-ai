from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse

from app.chat_schemas import (
    AiConsentRequest,
    ChatAnswerRequest,
    ChatMealRequest,
    ChatMessageRequest,
    ChatMoment,
    ChatStateResponse,
    MealEstimateRequest,
    MealEstimateResponse,
)
from app.coach_routes import _error, _not_found, _persistence_error, authorized_coach_repository, meal_repository
from app.services import chat, follow_up
from app.services.ai_consent import AiConsentOutdatedError, AiConsentRequiredError
from app.services.ai_errors import AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError
from app.services.chat_provider import ChatProvider, get_chat_provider
from app.services.coach import saved_meals
from app.services.coach_common import CoachNotFoundError
from app.services.coach_repository import CoachRepository
from app.services.persistence import PersistenceError, PersistenceRepository

AI_CONSENT_MESSAGE = "AI 기능을 쓰려면 먼저 안내를 확인하고 동의해 주세요. 안내가 보이지 않으면 앱을 최신 버전으로 업데이트해 주세요."
AI_CONSENT_OUTDATED_MESSAGE = "AI 기능 안내가 바뀌었어요. 앱을 최신 버전으로 업데이트한 뒤 다시 확인해 주세요."

router = APIRouter(prefix="/v1/profiles", tags=["chat"])


def chat_provider() -> ChatProvider:
    try:
        return get_chat_provider()
    except AnalysisProviderConfigurationError as exc:
        raise _error(503, "ai_unavailable", "지금은 AI 기능을 이용할 수 없어요. 잠시 후 다시 시도해 주세요.", True, "provider") from exc


@contextmanager
def chat_errors(limit_message: str = "") -> Iterator[None]:
    try:
        yield
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except AiConsentRequiredError as exc:
        raise _error(403, str(exc), AI_CONSENT_MESSAGE, False, "validation") from exc
    except AiConsentOutdatedError as exc:
        raise _error(403, str(exc), AI_CONSENT_OUTDATED_MESSAGE, False, "validation") from exc
    except chat.AnswerInProgressError as exc:
        raise _error(409, str(exc), "아직 앞의 답변을 쓰고 있어요. 잠시 후 다시 눌러 주세요.", True, "validation") from exc
    except follow_up.QuestionClosedError as exc:
        raise _error(409, str(exc), "이미 지나간 질문이에요. 하고 싶은 말을 적어 주세요.", False, "validation") from exc
    except chat.DailyLimitError as exc:
        raise _error(429, "ai_daily_limit_reached", limit_message.format(limit=exc.limit), False, "validation") from exc
    except (AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError) as exc:
        raise _error(503, "ai_unavailable", "AI가 응답하지 않아요. 잠시 후 다시 시도해 주세요.", True, "provider") from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/chat", response_model=ChatStateResponse)
def get_chat(
    profile_id: str,
    logged_on: date | None = None,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ChatStateResponse:
    with chat_errors():
        return chat.chat_state(profile_id, repository=repository, meal_repository=meals, today=logged_on)


# The app writes these messages itself, so they work without the AI notice and never count toward the daily limit.
@router.post("/{profile_id}/chat/check-in", response_model=ChatStateResponse)
def post_chat_check_in(
    profile_id: str,
    payload: ChatMoment,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ChatStateResponse:
    with chat_errors():
        follow_up.check_in(profile_id, today=payload.logged_on, hour=payload.hour, repository=repository, meal_repository=meals)
        return chat.chat_state(profile_id, repository=repository, meal_repository=meals, today=payload.logged_on)


@router.post("/{profile_id}/chat/answers", response_model=ChatStateResponse)
def post_chat_answer(
    profile_id: str,
    payload: ChatAnswerRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ChatStateResponse:
    with chat_errors():
        follow_up.answer(
            profile_id, question_id=payload.question_id, choice_id=payload.choice_id, today=payload.logged_on, hour=payload.hour,
            repository=repository, meal_repository=meals,
        )
        return chat.chat_state(profile_id, repository=repository, meal_repository=meals, today=payload.logged_on)


@router.post("/{profile_id}/chat/meals", response_model=ChatStateResponse)
def post_chat_meal(
    profile_id: str,
    payload: ChatMealRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ChatStateResponse:
    with chat_errors():
        meal = next(iter(saved_meals(profile_id, {payload.meal_id}, repository=repository, meal_repository=meals)), None)
        if meal is None:
            raise CoachNotFoundError("meal_log_not_found")
        follow_up.note_meal(
            profile_id, meal=meal, photo=payload.photo, today=payload.logged_on, hour=payload.hour, day_over=payload.day_over,
            repository=repository, meal_repository=meals,
        )
        return chat.chat_state(profile_id, repository=repository, meal_repository=meals, today=payload.logged_on)


@router.delete("/{profile_id}/chat/workout", response_model=ChatStateResponse)
def delete_chat_workout(
    profile_id: str,
    logged_on: date,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ChatStateResponse:
    with chat_errors():
        follow_up.cancel_workout(profile_id, today=logged_on, repository=repository)
        return chat.chat_state(profile_id, repository=repository, meal_repository=meals, today=logged_on)


@router.put("/{profile_id}/chat/consent", response_model=ChatStateResponse)
def put_chat_consent(
    profile_id: str,
    payload: AiConsentRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ChatStateResponse:
    with chat_errors():
        return chat.set_ai_consent(profile_id, payload, repository=repository, meal_repository=meals)


@router.delete("/{profile_id}/chat", response_model=ChatStateResponse)
def delete_chat(
    profile_id: str,
    logged_on: date | None = None,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
) -> ChatStateResponse:
    with chat_errors():
        return chat.clear_chat(profile_id, repository=repository, meal_repository=meals, today=logged_on)


@router.post("/{profile_id}/chat/messages")
def post_chat_message(
    profile_id: str,
    payload: ChatMessageRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    meals: PersistenceRepository = Depends(meal_repository),
    provider: ChatProvider = Depends(chat_provider),
) -> StreamingResponse:
    with chat_errors("오늘 AI 대화 {limit}번을 모두 썼어요. 내일 다시 이어서 이야기해요."):
        events = chat.prepare_chat(profile_id, payload, repository=repository, meal_repository=meals, provider=provider)
    return StreamingResponse(
        events,
        media_type="text/event-stream; charset=utf-8",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.post("/{profile_id}/meal-estimates", response_model=MealEstimateResponse)
def post_meal_estimate(
    profile_id: str,
    payload: MealEstimateRequest,
    repository: CoachRepository = Depends(authorized_coach_repository),
    provider: ChatProvider = Depends(chat_provider),
) -> MealEstimateResponse:
    with chat_errors("오늘 글로 계산하기 {limit}번을 모두 썼어요. 직접 입력은 계속 쓸 수 있어요."):
        return chat.estimate_meal(profile_id, payload, repository=repository, provider=provider)
