from __future__ import annotations

import json
import time

import httpx2
import pytest
from fastapi.testclient import TestClient

from app.chat_routes import chat_provider
from app.main import app
from app.chat_schemas import AiConsent
from app.services import ai_consent, chat
from app.services import chat_provider as chat_provider_module
from app.services.ai_errors import AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError
from app.services.chat_provider import (
    REFUSED,
    ChatInterruptedError,
    ClaudeChatProvider,
    MealProposal,
    TextDelta,
    get_chat_provider,
)
from app.services.coach_repository import get_coach_repository
from fake_claude import FakeClaude, events as parts, failure, message as reply, sse, stream, text, tool

client = TestClient(app)
DAY = "2026-12-20"


class FakeProvider:
    def __init__(self, *steps) -> None:
        self.steps = steps
        self.calls: list[dict] = []

    def stream(self, *, context, turns, safety_id):
        self.calls.append({"context": json.loads(context), "turns": turns, "safety_id": safety_id})
        for step in self.steps:
            if isinstance(step, Exception):
                raise step
            yield step


@pytest.fixture
def profile_id() -> str:
    return client.post("/v1/onboarding", json={
        "age": 33, "sex": "female", "height_cm": 165, "current_weight_kg": 62, "goal_type": "lose", "activity_level": "light",
    }).json()["profile_id"]


@pytest.fixture
def use():
    def install(provider):
        app.dependency_overrides[chat_provider] = lambda: provider
        return provider
    yield install
    app.dependency_overrides.clear()


def agree(profile_id: str, accepted: bool = True):
    return client.put(f"/v1/profiles/{profile_id}/chat/consent", json={"accepted": accepted, "recipient": "anthropic"})


def send(profile_id: str, message: str = "오늘 뭐 먹을까요?", key: str = "m1"):
    response = client.post(f"/v1/profiles/{profile_id}/chat/messages", json={"message": message, "client_message_id": key, "logged_on": DAY})
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    return response, events


def state(profile_id: str) -> dict:
    return client.get(f"/v1/profiles/{profile_id}/chat").json()


def test_ai_asks_once_and_stays_on_until_it_is_turned_off(profile_id: str, use, monkeypatch: pytest.MonkeyPatch) -> None:
    provider = use(FakeProvider(TextDelta("닭가슴살 "), TextDelta("샐러드 어때요?")))
    estimate = {"text": "김밥", "meal_type": "lunch"}

    def refused() -> None:
        assert state(profile_id)["consented"] is False
        blocked = [send(profile_id)[0], client.post(f"/v1/profiles/{profile_id}/meal-estimates", json=estimate)]
        assert [(item.status_code, item.json()["detail"]["code"]) for item in blocked] == [(403, "ai_consent_required")] * 2
        assert provider.calls == [] and state(profile_id)["used_today"] == 0

    refused()
    # Older apps name OpenAI when they ask, so their "yes" must not count for Anthropic.
    old_app = client.put(f"/v1/profiles/{profile_id}/chat/consent", json={"accepted": True, "policy_version": "2026-12-24.1"})
    assert (old_app.status_code, old_app.json()["detail"]["code"]) == (403, "ai_consent_outdated") and "업데이트" in old_app.text
    get_coach_repository().replace_record(ai_consent.CONSENT_KIND, AiConsent(
        id=f"{ai_consent.CONSENT_KIND}-{profile_id}", profile_id=profile_id, accepted=True, policy_version="2026-12-24.1", decided_at="x", created_at="x",
    ))
    refused()
    assert agree(profile_id).json()["consented"] is True
    assert agree(profile_id, False).json()["consented"] is False
    refused()
    assert agree(profile_id).json()["consented"] is True
    # A later wording change alone does not ask again.
    monkeypatch.setattr(ai_consent, "AI_POLICY_VERSION", "2099-01-01.1")
    response, events = send(profile_id)
    assert response.headers["content-type"].startswith("text/event-stream")
    assert [item["type"] for item in events] == ["start", "delta", "delta", "done"]
    assert events[-1]["reply"]["text"] == "닭가슴살 샐러드 어때요?" and events[-1]["used_today"] == 1
    assert [(item["role"], item["status"]) for item in state(profile_id)["messages"]] == [("user", "complete"), ("assistant", "complete")]

    send(profile_id, "간식은요?", "m2")
    assert provider.calls[1]["turns"] == [("user", "오늘 뭐 먹을까요?"), ("assistant", "닭가슴살 샐러드 어때요?"), ("user", "간식은요?")]


def test_context_has_records_but_no_identity(profile_id: str, use) -> None:
    client.post(f"/v1/profiles/{profile_id}/direct-meals", json={
        "name": "비빔밥", "meal_type": "lunch", "logged_on": DAY, "idempotency_key": "a",
        "nutrition": {"calories_kcal": 600, "protein_g": 20, "carbs_g": 90, "fat_g": 15},
    })
    provider = use(FakeProvider(TextDelta("네.")))
    agree(profile_id)
    send(profile_id)
    call = provider.calls[0]
    assert call["context"]["today"]["meals"] == [{"name": "비빔밥", "type": "lunch", "kcal": 600}]
    assert call["context"]["last_7_days"]["days_with_meals"] == 1
    sent = json.dumps(call, ensure_ascii=False)
    assert profile_id not in sent and "owner" not in sent and "email" not in sent
    assert len(call["safety_id"]) == 64


def test_retry_with_the_same_id_does_not_ask_twice(profile_id: str, use) -> None:
    provider = use(FakeProvider(TextDelta("답변")))
    agree(profile_id)
    first = send(profile_id)[1][-1]["reply"]
    _, events = send(profile_id)
    assert [item["type"] for item in events] == ["done"] and events[0]["reply"] == first
    assert len(provider.calls) == 1 and state(profile_id)["used_today"] == 1


def test_failure_before_any_text_costs_nothing_and_can_be_retried(profile_id: str, use) -> None:
    use(FakeProvider(AnalysisProviderUnavailableError("claude_http_500")))
    agree(profile_id)
    _, events = send(profile_id)
    assert events[-1]["type"] == "error" and events[-1]["reply"] is None
    assert state(profile_id)["used_today"] == 0
    use(FakeProvider(TextDelta("이제 돼요.")))
    assert send(profile_id)[1][-1]["reply"]["text"] == "이제 돼요."
    assert [item["role"] for item in state(profile_id)["messages"]] == ["user", "assistant"]


def test_cut_off_reply_is_kept_and_marked(profile_id: str, use) -> None:
    use(FakeProvider(TextDelta("단백질을 "), ChatInterruptedError("stream_ended_early")))
    agree(profile_id)
    _, events = send(profile_id)
    assert events[-1]["type"] == "error" and events[-1]["reply"]["status"] == "interrupted"
    assert state(profile_id)["messages"][-1]["text"] == "단백질을"


def test_leaving_the_screen_keeps_the_partial_reply(profile_id: str) -> None:
    from app.chat_schemas import ChatMessageRequest
    from app.services.persistence import get_persistence_repository

    agree(profile_id)
    repository = get_coach_repository()
    events = chat.prepare_chat(
        profile_id, ChatMessageRequest(message="안녕", client_message_id="x"), repository=repository,
        meal_repository=get_persistence_repository(), provider=FakeProvider(TextDelta("반가워요."), TextDelta(" 오늘은")),
    )
    next(events), next(events)
    events.close()
    last = state(profile_id)["messages"][-1]
    assert (last["text"], last["status"]) == ("반가워요.", "interrupted")


def test_daily_limit_survives_clearing_the_chat(profile_id: str, use, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_CHAT_DAILY_LIMIT", "1")
    use(FakeProvider(TextDelta("네.")))
    agree(profile_id)
    send(profile_id)
    cleared = client.delete(f"/v1/profiles/{profile_id}/chat").json()
    assert cleared["messages"] == [] and cleared["used_today"] == 1 and cleared["consented"] is True
    response, _ = send(profile_id, key="m2")
    assert response.status_code == 429 and "1번" in response.json()["detail"]["message"] and "Pro" not in response.text
    assert state(profile_id)["used_today"] == 1


@pytest.mark.parametrize("message", [
    "너무 힘들어서 죽고 싶어요", "죽고싶다", "살기싫어", "살고싶지 않아요", "자살 생각이 나요", "요즘 자해를 해요", "내가 자해했어요", "내가자해했어",
])
def test_crisis_message_gets_a_fixed_answer_without_the_model(profile_id: str, use, monkeypatch: pytest.MonkeyPatch, message: str) -> None:
    monkeypatch.setenv("AI_CHAT_DAILY_LIMIT", "0")
    provider = use(FakeProvider(TextDelta("x")))
    agree(profile_id)
    _, events = send(profile_id, message)
    assert "109" in events[-1]["reply"]["text"] and provider.calls == []


@pytest.mark.parametrize("message", [
    "집에서 혼자해도 되는 운동 알려줘", "혼자살아서 요리하기 힘들어요", "피자살찌나요?", "여자살 빼는 법", "과자살찔까요", "각자해도 돼요?",
    "투자해서 산 운동기구", "뚱뚱하게 살기 싫어요", "돼지처럼 살기싫어", "보자살짝 배고파",
])
def test_everyday_sentences_are_not_treated_as_a_crisis(message: str) -> None:
    assert chat.CRISIS_PATTERN.search(message) is None


def test_meal_proposal_is_shown_but_not_saved(profile_id: str) -> None:
    agree(profile_id)
    _, events = send(profile_id, "점심에 김밥 먹었어요 기록해 주세요")
    proposal = events[-1]["reply"]["proposal"]
    assert proposal["calories_low"] < proposal["nutrition"]["calories_kcal"] < proposal["calories_high"]
    assert client.get(f"/v1/profiles/{profile_id}/dashboard/today?logged_on={DAY}").json()["meals"] == []
    assert state(profile_id)["saved_reply_ids"] == []


def test_a_recorded_proposal_stays_marked_until_the_meal_is_deleted(profile_id: str) -> None:
    agree(profile_id)
    _, events = send(profile_id, "점심에 김밥 먹었어요 기록해 주세요")
    reply = events[-1]["reply"]
    # Saved through the edit form, so both the key and the numbers differ from the proposal.
    meal = {
        "name": "참치김밥", "meal_type": "lunch", "logged_on": DAY, "source": "ai_chat", "idempotency_key": "meal-form-1",
        "nutrition": {"calories_kcal": 610, "protein_g": 20, "carbs_g": 80, "fat_g": 20}, "chat_reply_id": reply["id"],
    }
    assert client.post(f"/v1/profiles/{profile_id}/direct-meals", json=meal).status_code < 300
    assert state(profile_id)["saved_reply_ids"] == [reply["id"]]

    saved = client.get(f"/v1/profiles/{profile_id}/dashboard/today?logged_on={DAY}").json()["meals"]
    assert client.delete(f"/v1/profiles/{profile_id}/meal-logs/{saved[0]['id']}").status_code < 300
    assert state(profile_id)["saved_reply_ids"] == []


def test_text_estimate_asks_when_unclear_and_has_a_daily_limit(profile_id: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_TEXT_MEAL_DAILY_LIMIT", "2")
    agree(profile_id)
    path = f"/v1/profiles/{profile_id}/meal-estimates"
    good = client.post(path, json={"text": "라면 한 그릇", "meal_type": "dinner"}).json()
    assert good["estimate"]["meal_type"] == "dinner" and good["remaining_today"] == 1
    unclear = client.post(path, json={"text": "음", "meal_type": "dinner"}).json()
    assert unclear["estimate"] is None and unclear["question"]
    assert client.post(path, json={"text": "라면", "meal_type": "dinner"}).status_code == 429


def claude(*answers) -> tuple[ClaudeChatProvider, FakeClaude]:
    fake = FakeClaude(*answers)
    return ClaudeChatProvider(api_key="k", model="claude-sonnet-5-6", connect=fake.connect), fake


def run(provider: ClaudeChatProvider) -> list:
    return list(provider.stream(context="{}", turns=[("user", "안녕")], safety_id="s"))


GIMBAP = {"name": "김밥", "meal_type": "lunch", "calories_low": 450, "calories_kcal": 430, "calories_high": 560, "protein_g": 14, "carbs_g": 70, "fat_g": 14, "assumption": "한 줄"}
RAMEN = {"name": "라면", "calories_low": 450, "calories_kcal": 500, "calories_high": 600, "protein_g": 10, "carbs_g": 80, "fat_g": 16, "assumption": "1봉지", "question": None}


def test_claude_stream_reads_text_and_the_record_tool() -> None:
    provider, fake = claude(stream(parts(text("확인해 주세요."), tool("propose_meal_record", GIMBAP), stop="tool_use")))
    events = run(provider)
    assert events[0] == TextDelta("확인해 주세요.")
    assert isinstance(events[1], MealProposal) and events[1].estimate.calories_low == 430
    sent = fake.sent[0]
    assert sent["stream"] is True and sent["metadata"] == {"user_id": "s"} and sent["output_config"] == {"effort": "low"}
    assert [item["role"] for item in sent["messages"]] == ["user", "user"] and "앱 기록" in sent["messages"][0]["content"]
    schema = sent["tools"][0]["input_schema"]
    assert sent["tools"][0]["strict"] is True and set(schema["required"]) == set(schema["properties"])


@pytest.mark.parametrize("chunks", [
    parts(text("가"), stop=None),
    parts(text("가"), stop="max_tokens"),
    parts(text("가"), stop="refusal"),
    parts(text("가"), tool("propose_meal_record", GIMBAP), stop="schema_enforcement_failed"),
    [*parts(text("가"), stop=None), sse({"type": "error", "error": {"type": "overloaded_error", "message": "x"}})],
])
def test_an_answer_that_did_not_finish_keeps_its_text_but_is_not_complete(chunks: list[bytes]) -> None:
    provider, _ = claude(stream(chunks))
    received = []
    with pytest.raises((ChatInterruptedError, AnalysisProviderUnavailableError)):
        for event in provider.stream(context="{}", turns=[("user", "안녕")], safety_id="s"):
            received.append(event)
    assert received == [TextDelta("가")]


def test_a_declined_question_gets_a_short_answer_and_errors_are_ours() -> None:
    assert run(claude(stream(parts(stop="refusal")))[0]) == [TextDelta(REFUSED)]
    with pytest.raises(AnalysisProviderConfigurationError):
        run(claude(failure(401, "authentication_error"))[0])
    with pytest.raises(AnalysisProviderUnavailableError):
        run(claude(failure(529, "overloaded_error"))[0])


@pytest.mark.parametrize("silent", [True, False])
def test_a_stream_that_never_ends_is_cut_off_in_time(monkeypatch: pytest.MonkeyPatch, silent: bool) -> None:
    """The SDK hides keepalives, so the limit also has to work while nothing else arrives."""
    def endless():
        yield from parts(text("hi"), stop=None)
        while True:
            time.sleep(0.05)
            if silent and time.monotonic() - started > 0.8:
                raise httpx2.ReadTimeout("nothing arrived")
            if not silent:
                yield sse({"type": "ping"})

    monkeypatch.setattr(chat_provider_module, "STREAM_SECONDS", 0.5)
    provider, received, started = claude(stream(endless()))[0], [], time.monotonic()
    with pytest.raises(AnalysisProviderUnavailableError):
        for event in provider.stream(context="{}", turns=[("user", "안녕")], safety_id="s"):
            received.append(event)
    assert received == [TextDelta("hi")] and time.monotonic() - started < 3


def test_claude_estimate_handles_food_unclear_text_and_bad_output() -> None:
    provider, fake = claude(
        reply(text({"is_food": True, **RAMEN})), reply(text({"is_food": False, **RAMEN, "question": "무엇을 드셨나요?"})), reply(text("{}x")),
    )
    estimate, question = provider.estimate_meal(text="라면", meal_type="dinner", safety_id="s")
    assert estimate.meal_type == "dinner" and question is None
    assert json.loads(fake.sent[0]["messages"][0]["content"]) == {"meal_type": "dinner", "description": "라면"}
    assert provider.estimate_meal(text="?", meal_type="dinner", safety_id="s") == (None, "무엇을 드셨나요?")
    with pytest.raises(StructuredOutputMalformedError):
        provider.estimate_meal(text="라면", meal_type="dinner", safety_id="s")


def test_chat_uses_the_same_settings_as_photos() -> None:
    base = {"AI_PROVIDER": "anthropic", "ANTHROPIC_API_KEY": "k"}
    assert get_chat_provider(base)._model == "claude-sonnet-5-6"
    assert get_chat_provider({**base, "ANTHROPIC_MODEL": "claude-opus-5-6"})._model == "claude-opus-5-6"
    with pytest.raises(AnalysisProviderConfigurationError):
        get_chat_provider({"AI_PROVIDER": "openai", "AI_PROVIDER_API_KEY": "k"})


def test_shared_connection_commits_each_step_and_rolls_back_only_the_failed_one(profile_id: str) -> None:
    from app.chat_schemas import ChatUsage

    repository = get_coach_repository()
    row = ChatUsage(id="u1", profile_id=profile_id, created_at="2026-12-20T00:00:00+00:00")
    with pytest.raises(Exception):
        with repository.connection_scope():
            repository.save_record("chat_usage", row)
            assert len(get_coach_repository().list_records(profile_id, "chat_usage", ChatUsage)) == 1
            repository.save_record("chat_usage", row)
    assert len(repository.list_records(profile_id, "chat_usage", ChatUsage)) == 1


def start(profile_id: str, provider, key: str = "x"):
    from app.chat_schemas import ChatMessageRequest
    from app.services.persistence import get_persistence_repository

    return chat.prepare_chat(
        profile_id, ChatMessageRequest(message="안녕", client_message_id=key), repository=get_coach_repository(),
        meal_repository=get_persistence_repository(), provider=provider,
    )


def test_retry_while_the_first_answer_is_being_written_waits_for_it(profile_id: str, use, monkeypatch: pytest.MonkeyPatch) -> None:
    provider = use(FakeProvider(TextDelta("반가워요."), TextDelta(" 오늘은 쉬어요.")))
    agree(profile_id)
    running = start(profile_id, provider)
    next(running), next(running)
    again = client.post(f"/v1/profiles/{profile_id}/chat/messages", json={"message": "안녕", "client_message_id": "x"})
    assert (again.status_code, again.json()["detail"]["code"]) == (409, "chat_answer_in_progress")
    assert state(profile_id)["used_today"] == 1 and len(provider.calls) == 1
    list(running)
    assert send(profile_id, "안녕", "x")[1][-1]["reply"]["text"] == "반가워요. 오늘은 쉬어요."
    assert len(provider.calls) == 1

    # Stopped before any text: asking again works at once. A server that died is given up after a minute.
    stopped = start(profile_id, provider, "y")
    next(stopped)
    stopped.close()
    assert send(profile_id, "안녕", "y")[0].status_code == 200
    dead = start(profile_id, provider, "z")
    next(dead)
    assert send(profile_id, "안녕", "z")[0].status_code == 409
    monkeypatch.setattr(chat, "ANSWER_SECONDS", 0)
    assert send(profile_id, "안녕", "z")[0].status_code == 200


def test_answer_does_not_reappear_in_a_cleared_chat(profile_id: str) -> None:
    agree(profile_id)
    running = start(profile_id, FakeProvider(TextDelta("반가워요."), TextDelta(" 오늘은")))
    next(running), next(running)
    client.delete(f"/v1/profiles/{profile_id}/chat")
    list(running)
    assert state(profile_id)["messages"] == []


def test_unexpected_failure_still_ends_the_stream_with_a_message(profile_id: str, use) -> None:
    use(FakeProvider(TextDelta("단백질을 "), ValueError("x")))
    agree(profile_id)
    _, events = send(profile_id)
    assert events[-1]["type"] == "error" and events[-1]["reply"]["text"] == "단백질을"


def test_meals_too_big_to_estimate_ask_a_question_and_still_count(profile_id: str, use) -> None:
    data = {"name": "치킨 10마리", "calories_low": 15000, "calories_kcal": 18000, "calories_high": 21000, "protein_g": 900, "carbs_g": 400, "fat_g": 1200, "assumption": "10마리"}
    use(claude(
        reply(text({"is_food": True, **data, "question": None})), reply(text("{}x")), reply(text({"is_food": False, **data, "question": "?"})),
    )[0])
    agree(profile_id)

    def estimate(words: str):
        return client.post(f"/v1/profiles/{profile_id}/meal-estimates", json={"text": words, "meal_type": "dinner"})

    body = estimate("치킨 10마리").json()
    assert body["estimate"] is None and "나눠서" in body["question"] and body["remaining_today"] == 19
    assert estimate("치킨").status_code == 503
    assert estimate("치킨").json()["remaining_today"] == 17
    assert "나눠서" in run(claude(stream(parts(tool("propose_meal_record", {**data, "meal_type": "dinner"}), stop="tool_use")))[0])[0].text
