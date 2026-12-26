from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.chat_routes import chat_provider
from app.main import app
from app.services.chat_provider import TextDelta, WorkoutDecision
from app.services.exercise_catalog import find_by_name
from app.services.follow_up import WELCOME, with_ro
from app.services.part_workouts import PART_LABELS, part_exercises
from test_chat_api import FakeProvider, GIMBAP, agree, claude, parts, run, send, stream, text, tool

client = TestClient(app)
DAY = "2026-12-20"


@pytest.fixture
def profile_id() -> str:
    return client.post("/v1/onboarding", json={
        "age": 33, "sex": "female", "height_cm": 165, "current_weight_kg": 62, "goal_type": "lose", "activity_level": "light",
    }).json()["profile_id"]


@pytest.fixture(autouse=True)
def restore_provider():
    yield
    app.dependency_overrides.clear()


def visit(profile_id: str, hour: int, day: str = DAY) -> dict:
    response = client.post(f"/v1/profiles/{profile_id}/chat/check-in", json={"logged_on": day, "hour": hour})
    assert response.status_code == 200, response.text
    return response.json()


def choose(profile_id: str, state: dict, choice: str, hour: int = 8, day: str = DAY):
    return client.post(f"/v1/profiles/{profile_id}/chat/answers", json={
        "question_id": state["open_question_id"], "choice_id": choice, "logged_on": day, "hour": hour,
    })


def eat(profile_id: str, kind: str = "lunch", day: str = DAY, kcal: int = 600, name: str = "비빔밥") -> str:
    response = client.post(f"/v1/profiles/{profile_id}/direct-meals", json={
        "name": name, "meal_type": kind, "logged_on": day, "idempotency_key": f"{day}-{kind}-{name}",
        "nutrition": {"calories_kcal": kcal, "protein_g": 20, "carbs_g": 90, "fat_g": 15},
    }).json()
    return response["meal_log_id"]


def question(state: dict) -> dict | None:
    return next((item for item in state["messages"] if item["id"] == state["open_question_id"]), None)


def texts(state: dict) -> list[str]:
    return [item["text"] for item in state["messages"]]


def dashboard(profile_id: str, day: str = DAY) -> dict:
    return client.get(f"/v1/profiles/{profile_id}/dashboard/today?logged_on={day}").json()


def train(profile_id: str, day: str = DAY, title: str = "등 운동", name_id: str = "ex-back-03") -> dict:
    routines = client.get(f"/v1/profiles/{profile_id}/workout-routines").json()
    response = client.post(f"/v1/profiles/{profile_id}/workout-sessions", json={
        "plan_id": routines["plan_id"], "workout_day_id": "free", "performed_on": day, "duration_minutes": 40,
        "completed_exercise_ids": ["a"], "session_title": title,
        "session_exercises": [{"id": "a", "catalog_id": name_id, "sets": 1, "reps": "8-12회"}],
        "exercise_performance": [{"exercise_id": "a", "sets_completed": 1, "completed_sets": [{"set_number": 1, "reps_completed": 10, "load_kg": 40}]}],
    })
    assert response.status_code == 200, response.text
    return response.json()


def test_first_visit_says_hello_and_asks_one_thing_without_ai(profile_id: str) -> None:
    state = visit(profile_id, 8)
    assert state["consented"] is False and state["used_today"] == 0
    assert texts(state) == [WELCOME, "오늘 운동은 언제 가세요?"]
    assert [item["label"] for item in question(state)["choices"]] == ["오전", "오후", "저녁", "오늘은 쉴래요"]
    assert visit(profile_id, 9)["messages"] == state["messages"]
    # Later in the day only the times still ahead are offered.
    other = client.post("/v1/onboarding", json={
        "age": 33, "sex": "male", "height_cm": 175, "current_weight_kg": 72, "goal_type": "maintain", "activity_level": "light",
    }).json()["profile_id"]
    assert [item["id"] for item in question(visit(other, 18))["choices"]] == ["time:evening", "rest"]


def test_workout_answers_fill_todays_workout_and_can_be_undone(profile_id: str) -> None:
    state = choose(profile_id, visit(profile_id, 8), "time:evening").json()
    assert "전신 운동이 좋겠어요" in question(state)["text"] and question(state)["choices"][0]["label"] == "전신으로 할게요"
    assert dashboard(profile_id)["training"]["today"]["status"] == "undecided"

    state = choose(profile_id, state, "part:back").json()
    card = state["messages"][-1]
    assert card["id"] == state["workout_message_id"] and state["open_question_id"] is None
    assert card["workout"]["title"] == "등 운동" and card["text"] == f"등 운동, {len(card['workout']['exercises'])}종목을 오늘 운동에 넣어 뒀어요."
    today = dashboard(profile_id)["training"]["today"]
    assert (today["status"], today["time"], today["from_plan"]) == ("planned", "evening", False)
    assert [item["name"] for item in today["day"]["exercises"]] == card["workout"]["exercises"]
    assert all(item["body_part"] == "back" and item["catalog_id"] for item in today["day"]["exercises"])

    undone = client.delete(f"/v1/profiles/{profile_id}/chat/workout?logged_on={DAY}").json()
    assert undone["workout_message_id"] is None and dashboard(profile_id)["training"]["today"] is None
    # Undoing is an answer too, so the same day does not start over.
    assert visit(profile_id, 9)["open_question_id"] is None


def test_plan_choice_follows_the_regular_plan(profile_id: str) -> None:
    plan = client.post(f"/v1/profiles/{profile_id}/workout-plans/generate").json()
    state = choose(profile_id, visit(profile_id, 8), "time:morning").json()
    assert f"오늘은 {plan['days'][0]['title']} 차례예요" in question(state)["text"]
    state = choose(profile_id, state, "plan").json()
    today = dashboard(profile_id)["training"]["today"]
    assert today["from_plan"] is True and today["day"]["id"] == plan["days"][0]["id"]
    assert question(visit(profile_id, 12))["text"] == f"{plan['days'][0]['title']}, 다녀오셨어요?"


def test_clearing_the_conversation_does_not_silence_the_day(profile_id: str) -> None:
    visit(profile_id, 8)
    cleared = client.delete(f"/v1/profiles/{profile_id}/chat?logged_on={DAY}").json()
    assert cleared["messages"] == [] and cleared["open_question_id"] is None
    # What was asked today is not asked again, but the next question still comes.
    assert question(visit(profile_id, 14))["text"].startswith("점심은 드셨어요?")


def test_an_old_question_cannot_be_answered(profile_id: str) -> None:
    state = visit(profile_id, 8)
    assert choose(profile_id, state, "part:back").status_code == 409
    assert choose(profile_id, state, "rest").status_code == 200
    again = choose(profile_id, state, "time:evening")
    assert again.status_code == 409 and again.json()["detail"]["code"] == "chat_question_closed"
    assert dashboard(profile_id)["training"]["today"]["status"] == "rest"
    # Tomorrow yesterday's buttons are gone even before the app says anything.
    tomorrow = client.get(f"/v1/profiles/{profile_id}/chat?logged_on=2026-12-21").json()
    assert tomorrow["open_question_id"] is None and tomorrow["workout_message_id"] is None


def test_meals_are_asked_at_their_time_and_only_when_missing(profile_id: str) -> None:
    choose(profile_id, visit(profile_id, 8), "rest")
    state = visit(profile_id, 14)
    assert question(state)["text"].startswith("점심은 드셨어요?")
    assert [(item["id"], item["action"], item["meal_type"]) for item in question(state)["choices"]] == [("camera", "camera", "lunch"), ("album", "album", "lunch"), ("skip_meal", None, None)]
    eat(profile_id)
    assert visit(profile_id, 14)["open_question_id"] is None
    assert question(visit(profile_id, 19))["text"].startswith("저녁은 드셨어요?")
    # Breakfast is only asked of people who eat it.
    assert "breakfast" not in str(visit(profile_id, 9, "2026-12-21")["open_question_id"])
    for day in ("2026-12-22", "2026-12-23"):
        eat(profile_id, "breakfast", day)
    assert question(visit(profile_id, 9, "2026-12-24"))["text"].startswith("아침은 드셨어요?")


def test_a_fast_and_unused_meals_are_left_alone(profile_id: str) -> None:
    for day in ("2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"):
        eat(profile_id, "lunch", day)
    choose(profile_id, visit(profile_id, 8), "rest")
    assert visit(profile_id, 20)["open_question_id"] is None
    client.post(f"/v1/profiles/{profile_id}/fasting", json={"started_at": (datetime.now(UTC) - timedelta(hours=1)).isoformat(), "target_hours": 14}).raise_for_status()
    assert visit(profile_id, 14)["open_question_id"] is None


def test_hello_looks_back_at_yesterday(profile_id: str) -> None:
    target = dashboard(profile_id)["nutrition"]["target"]["calories_kcal"]
    eat(profile_id, "lunch", "2026-12-19", target // 2)
    assert texts(visit(profile_id, 8))[0] == "좋은 아침이에요."
    eat(profile_id, "dinner", "2026-12-20", target - 700)
    eat(profile_id, "lunch", "2026-12-20", 700)
    assert "거의 맞게" in texts(visit(profile_id, 8, "2026-12-21"))[-2]
    eat(profile_id, "lunch", "2026-12-21", target)
    eat(profile_id, "dinner", "2026-12-21", 500)
    assert "500kcal 정도 더 드셨어요" in texts(visit(profile_id, 8, "2026-12-22"))[-2]


def test_photo_meal_is_confirmed_with_what_is_left(profile_id: str) -> None:
    choose(profile_id, visit(profile_id, 8), "rest")
    meal_id = eat(profile_id)
    body = {"meal_id": meal_id, "photo": True, "logged_on": DAY, "hour": 13}
    state = client.post(f"/v1/profiles/{profile_id}/chat/meals", json=body).json()
    asked, told = state["messages"][-2:]
    left = dashboard(profile_id)["nutrition"]["remaining"]
    assert (asked["role"], asked["photo"], asked["meal_id"]) == ("user", True, meal_id)
    assert told["text"] == f"비빔밥으로 보여요. 점심에 추가해 뒀어요. 오늘 {left['calories_kcal']:,}kcal 남았어요. 단백질은 {left['protein_g']}g 더 드시면 돼요."
    assert [item["id"] for item in state["meals"]] == [meal_id]
    assert client.post(f"/v1/profiles/{profile_id}/chat/meals", json=body).json()["messages"] == state["messages"]
    client.delete(f"/v1/profiles/{profile_id}/meal-logs/{meal_id}")
    assert visit(profile_id, 13)["meals"] == []
    assert client.post(f"/v1/profiles/{profile_id}/chat/meals", json=body).status_code == 404


def test_eating_over_the_target_is_said_kindly(profile_id: str) -> None:
    meal_id = eat(profile_id, kcal=4000)
    state = client.post(f"/v1/profiles/{profile_id}/chat/meals", json={"meal_id": meal_id, "logged_on": DAY, "hour": 13}).json()
    told = next(item for item in state["messages"] if item["id"] == f"note-meal-{meal_id}")
    assert "kcal 많아요" in told["text"] and "괜찮아요" in told["text"] and told["meal_id"] is None


def test_finished_workout_is_noticed_and_names_the_chat_workout(profile_id: str) -> None:
    assert train(profile_id)["workout_title"] == "등 운동"
    assert dashboard(profile_id)["training"]["today"]["status"] == "done"
    state = visit(profile_id, 18)
    assert "오늘 등 운동, 40분 하셨네요." in " ".join(texts(state)) and state["open_question_id"] is None
    # The next day suggests a muscle group that rested, and says what the last workout was.
    state = choose(profile_id, visit(profile_id, 8, "2026-12-21"), "time:evening", day="2026-12-21").json()
    assert question(state)["text"].startswith("어제 등 운동 기록이 있어요. 오늘은 가슴 운동이 좋겠어요.")


def test_the_workout_card_can_be_done_and_saved_as_the_app_sends_it(profile_id: str) -> None:
    state = choose(profile_id, visit(profile_id, 8), "time:evening").json()
    choose(profile_id, state, "part:back")
    today = dashboard(profile_id)["training"]["today"]["day"]
    assert today["id"] == "free" and len(today["exercises"]) >= 3
    done = today["exercises"][:2]
    response = client.post(f"/v1/profiles/{profile_id}/workout-sessions", json={
        "plan_id": client.get(f"/v1/profiles/{profile_id}/workout-routines").json()["plan_id"],
        "workout_day_id": today["id"], "performed_on": DAY, "duration_minutes": 35, "session_title": today["title"],
        "completed_exercise_ids": [item["id"] for item in done],
        "session_exercises": [{key: item[key] for key in ("id", "catalog_id", "sets", "reps", "rest_seconds")} for item in done],
        "exercise_performance": [
            {"exercise_id": item["id"], "sets_completed": 1, "completed_sets": [{"set_number": 1, "reps_completed": 10}]} for item in done
        ],
    })
    assert response.status_code == 200, response.text
    assert response.json()["workout_title"] == today["title"]
    assert dashboard(profile_id)["training"]["today"]["status"] == "done"


def test_a_question_left_open_is_asked_again_after_the_more_useful_one(profile_id: str) -> None:
    visit(profile_id, 8)
    lunch = visit(profile_id, 13)
    assert question(lunch)["text"].startswith("점심은 드셨어요?")
    state = choose(profile_id, lunch, "skip_meal", 13).json()
    again = question(state)
    # The same question with the times that are left, now as the latest message.
    assert again["text"] == "오늘 운동은 언제 가세요?" and state["messages"][-1]["id"] == again["id"]
    assert [item["id"] for item in again["choices"]] == ["time:afternoon", "time:evening", "rest"]
    assert texts(state).count(again["text"]) == 1
    # Once answered or cleared away, it stays closed.
    assert question(choose(profile_id, state, "rest", 13).json()) is None
    assert question(visit(profile_id, 14)) is None
    client.delete(f"/v1/profiles/{profile_id}/chat?logged_on={DAY}")
    assert visit(profile_id, 15)["open_question_id"] is None


def test_the_same_answer_again_is_not_an_error(profile_id: str) -> None:
    first = visit(profile_id, 8)
    saved = choose(profile_id, first, "time:evening").json()
    repeated = choose(profile_id, first, "time:evening")
    assert repeated.status_code == 200 and repeated.json() == saved
    assert choose(profile_id, first, "rest").status_code == 409


def test_a_recorded_meal_keeps_its_day_and_a_finished_day_is_not_asked_about(profile_id: str) -> None:
    meal_id = eat(profile_id, day="2026-12-19", kind="snack")
    state = client.post(f"/v1/profiles/{profile_id}/chat/meals", json={
        "meal_id": meal_id, "photo": True, "logged_on": "2026-12-19", "hour": 0, "day_over": True,
    }).json()
    assert state["meals"][0]["id"] == meal_id and state["meals"][0]["logged_on"] == "2026-12-19"
    assert state["open_question_id"] is None and texts(state)[-1].endswith("간식에 추가해 뒀어요.")


def test_three_days_off_in_a_row_are_not_asked_about_again(profile_id: str) -> None:
    for day in ("2026-12-20", "2026-12-21", "2026-12-22"):
        choose(profile_id, visit(profile_id, 8, day), "rest", day=day)
    assert visit(profile_id, 8, "2026-12-23")["open_question_id"] is None
    assert question(visit(profile_id, 8, "2026-12-24"))["text"] == "오늘 운동은 언제 가세요?"


def test_own_words_set_the_workout_through_the_ai(profile_id: str) -> None:
    agree(profile_id)
    visit(profile_id, 8)
    provider = FakeProvider(TextDelta("등 운동으로 넣어 둘게요."), WorkoutDecision("back", "19:00"))
    app.dependency_overrides[chat_provider] = lambda: provider
    _, events = send(profile_id, "7시에 등 하러 갈게요")
    reply = events[-1]["reply"]
    assert reply["workout"]["title"] == "등 운동" and visit(profile_id, 9)["workout_message_id"] == reply["id"]
    assert events[-1]["records_changed"] is True
    assert dashboard(profile_id)["training"]["today"]["time"] == "19:00"
    assert visit(profile_id, 9)["open_question_id"] is None
    # The model sees what the app asked and what is planned.
    assert ("assistant", "오늘 운동은 언제 가세요?") in provider.calls[0]["turns"]
    # The same message again gets the saved answer, and the app reads its records again.
    assert send(profile_id, "7시에 등 하러 갈게요")[1][-1]["records_changed"] is True and len(provider.calls) == 1
    provider.steps = [TextDelta("등 운동이에요.")]
    assert send(profile_id, "뭐 하기로 했죠?", "m2")[1][-1]["records_changed"] is False
    assert provider.calls[1]["context"]["today"]["workout"]["title"] == "등 운동"
    assert "오늘 운동에 넣음: 등 운동" in str(provider.calls[1]["turns"])
    assert question(visit(profile_id, 21))["text"] == "등 운동, 다녀오셨어요?"


def test_a_cut_off_answer_changes_no_workout(profile_id: str) -> None:
    agree(profile_id)
    app.dependency_overrides[chat_provider] = lambda: FakeProvider(TextDelta("등 "), WorkoutDecision("back"), ValueError("x"))
    _, events = send(profile_id, "등 할게요")
    assert events[-1]["type"] == "error" and dashboard(profile_id)["training"]["today"] is None


def test_claude_workout_tool_is_read_and_checked() -> None:
    provider, fake = claude(stream(parts(text("넣어 둘게요."), tool("set_today_workout", {"choice": "back", "time": "19:30"}), stop="tool_use")))
    assert run(provider) == [TextDelta("넣어 둘게요."), WorkoutDecision("back", "19:30")]
    schema = next(item for item in fake.sent[0]["tools"] if item["name"] == "set_today_workout")["input_schema"]
    assert set(PART_LABELS) < set(schema["properties"]["choice"]["enum"])
    odd = claude(stream(parts(tool("set_today_workout", {"choice": "back", "time": "저녁"}), stop="tool_use")))[0]
    assert run(odd) == [WorkoutDecision("back", None)]
    broken = claude(stream(parts(tool("set_today_workout", {"choice": "neck", "time": None}), stop="tool_use")))[0]
    assert "부위" in run(broken)[0].text
    assert len(run(claude(stream(parts(text("확인해 주세요."), tool("propose_meal_record", GIMBAP), stop="tool_use")))[0])) == 2


def test_every_part_workout_uses_known_exercises_with_the_right_measure() -> None:
    units = {"reps": "회", "seconds": "초", "minutes": "분"}
    allowed = {"gym": None, "dumbbells": {"dumbbells", "bodyweight"}, "bodyweight": {"bodyweight"}}
    for mode, equipment in allowed.items():
        for part in PART_LABELS.keys() - {"full_body"}:
            rows = part_exercises(mode, part)
            assert len(rows) >= 3 and len({row[0] for row in rows}) == len(rows)
            for name, _, reps, _ in rows:
                known = find_by_name(name)
                assert known is not None and units[known.measure] in reps, (mode, part, name)
                assert equipment is None or known.equipment in equipment, (mode, part, name)


def test_korean_particle_fits_the_last_letter() -> None:
    assert [with_ro(word) for word in ("비빔밥", "라면", "샐러드", "팔", "등", "BLT")] == ["비빔밥으로", "라면으로", "샐러드로", "팔로", "등으로", "BLT로"]


def test_leaving_at_the_very_end_keeps_the_finished_answer(profile_id: str) -> None:
    from app.chat_schemas import ChatMessageRequest
    from app.services.chat import prepare_chat
    from app.services.coach_repository import get_coach_repository
    from app.services.persistence import get_persistence_repository

    agree(profile_id)
    stream_of_events = prepare_chat(
        profile_id, ChatMessageRequest(message="등 할게요", client_message_id="end", logged_on=DAY),
        repository=get_coach_repository(), meal_repository=get_persistence_repository(),
        provider=FakeProvider(TextDelta("넣어 둘게요."), WorkoutDecision("back", None)),
    )
    while '"done"' not in next(stream_of_events):
        pass
    stream_of_events.close()
    last = next(item for item in visit(profile_id, 8)["messages"] if item["id"].endswith("-reply"))
    assert last["status"] == "complete" and last["workout"]["title"] == "등 운동"
