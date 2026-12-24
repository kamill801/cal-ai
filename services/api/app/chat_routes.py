from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse

from app.chat_schemas import AiTextConsentRequest, ChatMessageRequest, ChatStateResponse, MealEstimateRequest, MealEstimateResponse
from app.coach_routes import _error, _not_found, _persistence_error, authorized_coach_repository, meal_repository
from app.services import chat
from app.services.analysis_provider import AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError
from app.services.chat_provider import ChatProvider, get_chat_provider
from app.services.coach_common import CoachNotFoundError
from app.services.coach_repository import CoachRepository
from app.services.persistence import PersistenceError, PersistenceRepository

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
    except chat.AiConsentRequiredError as exc:
        raise _error(403, str(exc), "AI에 기록을 보내려면 먼저 동의가 필요해요.", False, "validation") from exc
    except chat.AnswerInProgressError as exc:
        raise _error(409, str(exc), "아직 앞의 답변을 쓰고 있어요. 잠시 후 다시 눌러 주세요.", True, "validation") from exc
    except chat.DailyLimitError as exc:
        raise _error(429, "ai_daily_limit_reached", limit_message.format(limit=exc.limit), False, "validation") from exc
    except (AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError) as exc:
        raise _error(503, "ai_unavailable", "AI가 응답하지 않아요. 잠시 후 다시 시도해 주세요.", True, "provider") from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/chat", response_model=ChatStateResponse)
def get_chat(profile_id: str, repository: CoachRepository = Depends(authorized_coach_repository)) -> ChatStateResponse:
    with chat_errors():
        return chat.chat_state(profile_id, repository=repository)


@router.put("/{profile_id}/chat/consent", response_model=ChatStateResponse)
def put_chat_consent(
    profile_id: str, payload: AiTextConsentRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> ChatStateResponse:
    with chat_errors():
        return chat.set_ai_text_consent(profile_id, payload, repository=repository)


@router.delete("/{profile_id}/chat", response_model=ChatStateResponse)
def delete_chat(profile_id: str, repository: CoachRepository = Depends(authorized_coach_repository)) -> ChatStateResponse:
    with chat_errors():
        return chat.clear_chat(profile_id, repository=repository)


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
