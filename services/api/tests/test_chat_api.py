from __future__ import annotations

import json
import socket
import threading
import time
from http.client import HTTPConnection

import pytest
from fastapi.testclient import TestClient

from app.chat_routes import chat_provider
from app.chat_schemas import AI_TEXT_POLICY_VERSION
from app.main import app
from app.services import chat
from app.services import chat_provider as chat_provider_module
from app.services.analysis_provider import AnalysisProviderUnavailableError, StructuredOutputMalformedError
from app.services.chat_provider import (
    ChatInterruptedError,
    MealProposal,
    OpenAIChatProvider,
    TextDelta,
    get_chat_provider,
    read_events,
)
from app.services.coach_repository import get_coach_repository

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
    return client.put(f"/v1/profiles/{profile_id}/chat/consent", json={"accepted": accepted, "policy_version": AI_TEXT_POLICY_VERSION})


def send(profile_id: str, message: str = "오늘 뭐 먹을까요?", key: str = "m1"):
    response = client.post(f"/v1/profiles/{profile_id}/chat/messages", json={"message": message, "client_message_id": key, "logged_on": DAY})
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    return response, events


def state(profile_id: str) -> dict:
    return client.get(f"/v1/profiles/{profile_id}/chat").json()


def test_nothing_is_sent_before_consent_and_consent_can_be_withdrawn(profile_id: str, use) -> None:
    provider = use(FakeProvider(TextDelta("안녕하세요.")))
    response, _ = send(profile_id)
    assert (response.status_code, response.json()["detail"]["code"]) == (403, "ai_text_consent_required")
    estimate = client.post(f"/v1/profiles/{profile_id}/meal-estimates", json={"text": "김밥", "meal_type": "lunch"})
    assert estimate.status_code == 403
    assert provider.calls == [] and state(profile_id)["messages"] == [] and state(profile_id)["used_today"] == 0

    old = client.put(f"/v1/profiles/{profile_id}/chat/consent", json={"accepted": True, "policy_version": "old"})
    assert old.json()["detail"]["code"] == "ai_text_policy_changed"
    assert agree(profile_id).json()["consented"] is True
    assert send(profile_id)[0].status_code == 200
    assert agree(profile_id, False).json()["consented"] is False
    assert send(profile_id, key="m2")[0].status_code == 403


def test_reply_streams_in_parts_and_is_saved(profile_id: str, use) -> None:
    provider = use(FakeProvider(TextDelta("닭가슴살 "), TextDelta("샐러드 어때요?")))
    agree(profile_id)
    response, events = send(profile_id)
    assert response.headers["content-type"].startswith("text/event-stream")
    assert "no-transform" in response.headers["cache-control"]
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
    use(FakeProvider(AnalysisProviderUnavailableError("openai_http_500")))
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


def sse(*events: dict) -> list[bytes]:
    return [line for event in events for line in (f"event: {event['type']}\n".encode(), f"data: {json.dumps(event, ensure_ascii=False)}\n".encode(), b"\n")]


def openai(lines: list[bytes], sent: list | None = None, **extra) -> OpenAIChatProvider:
    def open_stream(payload, key):
        if sent is not None:
            sent.append((payload, key))
        return lines
    return OpenAIChatProvider(api_key="k", model="chat-model", estimate_model="text-model", open_stream=open_stream, **extra)


def run(provider: OpenAIChatProvider) -> list:
    return list(provider.stream(context="{}", turns=[("user", "안녕")], safety_id="s"))


def test_openai_stream_reads_text_and_the_record_tool() -> None:
    arguments = {"name": "김밥", "meal_type": "lunch", "calories_low": 450, "calories_kcal": 430, "calories_high": 560, "protein_g": 14, "carbs_g": 70, "fat_g": 14, "assumption": "한 줄"}
    sent: list = []
    events = run(openai(sse(
        {"type": "response.created"},
        {"type": "response.output_text.delta", "delta": "확인해 "},
        {"type": "response.output_text.delta", "delta": "주세요."},
        {"type": "response.output_item.done", "item": {"type": "function_call", "name": "propose_meal_record", "arguments": json.dumps(arguments)}},
        {"type": "response.completed"},
    ), sent))
    assert events[:2] == [TextDelta("확인해 "), TextDelta("주세요.")]
    assert isinstance(events[2], MealProposal) and events[2].estimate.calories_low == 430
    payload = sent[0][0]
    assert payload["store"] is False and payload["stream"] is True and payload["model"] == "chat-model" and "reasoning" not in payload
    tool = payload["tools"][0]
    assert tool["strict"] is True and set(tool["parameters"]["required"]) == set(tool["parameters"]["properties"])


@pytest.mark.parametrize("tail", [[], [{"type": "response.incomplete"}], [{"type": "error", "message": "x"}]])
def test_openai_stream_without_completion_is_interrupted(tail: list[dict]) -> None:
    with pytest.raises(ChatInterruptedError):
        run(openai(sse({"type": "response.output_text.delta", "delta": "가"}, *tail)))


def test_event_reader_skips_broken_and_final_unterminated_lines() -> None:
    assert list(read_events([b"data: {broken\n", b"\n", b": ping\n", b'data: {"type":"a"}\r\n', b"\r\n", b'data: {"type":"b"}'])) == [{"type": "a"}, {"type": "b"}]


def test_openai_estimate_handles_food_unclear_text_and_bad_output() -> None:
    base = {"name": "라면", "calories_low": 450, "calories_kcal": 500, "calories_high": 600, "protein_g": 10, "carbs_g": 80, "fat_g": 16, "assumption": "1봉지", "question": None}
    provider = OpenAIChatProvider(api_key="k", model="c", estimate_model="t", responses_call=lambda payload, key: json.dumps({"is_food": True, **base}))
    estimate, question = provider.estimate_meal(text="라면", meal_type="dinner", safety_id="s")
    assert estimate.meal_type == "dinner" and question is None
    unclear = OpenAIChatProvider(api_key="k", model="c", estimate_model="t", responses_call=lambda payload, key: json.dumps({"is_food": False, **base, "question": "무엇을 드셨나요?"}))
    assert unclear.estimate_meal(text="?", meal_type="dinner", safety_id="s") == (None, "무엇을 드셨나요?")
    broken = OpenAIChatProvider(api_key="k", model="c", estimate_model="t", responses_call=lambda payload, key: "{}x")
    with pytest.raises(StructuredOutputMalformedError):
        broken.estimate_meal(text="라면", meal_type="dinner", safety_id="s")


def test_chat_model_setting_falls_back_to_the_existing_models() -> None:
    base = {"AI_PROVIDER": "openai", "AI_PROVIDER_API_KEY": "k", "AI_MODEL_VISION": "v"}
    assert get_chat_provider(base)._model == "v"
    assert get_chat_provider({**base, "AI_MODEL_TEXT": "t"})._model == "t"
    assert get_chat_provider({**base, "AI_MODEL_TEXT": "t", "AI_MODEL_CHAT": "c"})._model == "c"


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
    data = {"name": "치킨 10마리", "calories_low": 15000, "calories_kcal": 18000, "calories_high": 21000, "protein_g": 900, "carbs_g": 400, "fat_g": 1200, "assumption": "10마리", "question": None}
    provider = use(OpenAIChatProvider(api_key="k", model="c", estimate_model="t", responses_call=lambda payload, key: json.dumps({"is_food": True, **data})))
    agree(profile_id)
    body = client.post(f"/v1/profiles/{profile_id}/meal-estimates", json={"text": "치킨 10마리", "meal_type": "dinner"}).json()
    assert body["estimate"] is None and "나눠서" in body["question"] and body["remaining_today"] == 19
    provider._responses_call = lambda payload, key: "{}x"
    assert client.post(f"/v1/profiles/{profile_id}/meal-estimates", json={"text": "치킨", "meal_type": "dinner"}).status_code == 503
    provider._responses_call = lambda payload, key: json.dumps({"is_food": False, **data, "question": "?"})
    assert client.post(f"/v1/profiles/{profile_id}/meal-estimates", json={"text": "치킨", "meal_type": "dinner"}).json()["remaining_today"] == 17

    call = {"type": "response.output_item.done", "item": {"type": "function_call", "name": "propose_meal_record", "arguments": json.dumps({**data, "meal_type": "dinner"})}}
    assert "나눠서" in run(openai(sse(call, {"type": "response.completed"})))[0].text


class _Server:
    """A local stand-in for the provider that sends some bytes, then hangs or drops the connection."""

    def __init__(self, body: bytes, hang: bool) -> None:
        self.socket = socket.create_server(("127.0.0.1", 0))
        self.port = self.socket.getsockname()[1]
        self.stop = threading.Event()
        threading.Thread(target=self._serve, args=(body, hang), daemon=True).start()

    def _serve(self, body: bytes, hang: bool) -> None:
        connection, _ = self.socket.accept()
        with connection:
            connection.recv(65536)
            connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n" + body)
            if hang:
                self.stop.wait(10)


@pytest.mark.parametrize(("hang", "limit"), [(True, 3), (False, 3)])
def test_silent_or_dropped_connection_ends_in_time_as_an_interruption(monkeypatch: pytest.MonkeyPatch, hang: bool, limit: int) -> None:
    line = b'data: {"type":"response.output_text.delta","delta":"hi"}\n\n'
    server = _Server(b"%x\r\n%s\r\n" % (len(line), line) + (b"" if hang else b"40\r\ndata: {"), hang)
    monkeypatch.setattr(chat_provider_module, "HTTPSConnection", lambda host, timeout: HTTPConnection("127.0.0.1", server.port, timeout=timeout))
    monkeypatch.setattr(chat_provider_module, "STREAM_SECONDS", 0.6)
    provider = OpenAIChatProvider(api_key="k", model="c", estimate_model="t")
    received, started = [], time.monotonic()
    with pytest.raises((ChatInterruptedError, AnalysisProviderUnavailableError)):
        for event in provider.stream(context="{}", turns=[("user", "안녕")], safety_id="s"):
            received.append(event)
    server.stop.set()
    assert received == [TextDelta("hi")] and time.monotonic() - started < limit
