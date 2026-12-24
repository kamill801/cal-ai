from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.coach_repository import get_coach_repository
from app.services.exercise_catalog import exercise_catalog, find_by_name
from app.services.training import _SPLITS, _split_day_specs, routines_plan_id
from app.training_schemas import REP_TARGET

client = TestClient(app)


@pytest.fixture
def profile_id() -> str:
    return client.post("/v1/onboarding", json={
        "age": 31, "sex": "male", "height_cm": 176, "current_weight_kg": 80, "goal_type": "gain", "activity_level": "moderate",
        "training_frequency": "3-4", "experience_level": "intermediate", "available_equipment": ["gym"], "session_minutes": 60,
    }).json()["profile_id"]


def url(profile_id: str, path: str) -> str:
    return f"/v1/profiles/{profile_id}/{path}"


def sets(load: float, reps: int, count: int = 3, warmups: int = 0) -> list[dict]:
    rows = [{"set_number": n + 1, "reps_completed": 5, "load_kg": 20, "set_type": "warmup"} for n in range(warmups)]
    return rows + [{"set_number": warmups + n + 1, "reps_completed": reps, "load_kg": load} for n in range(count)]


def log(profile_id: str, plan_id: str, day_id: str, work: dict[str, list[dict]], *, on: str = "2026-12-20", **extra):
    return client.post(url(profile_id, "workout-sessions"), json={
        "plan_id": plan_id, "workout_day_id": day_id, "performed_on": on, "duration_minutes": 50,
        "completed_exercise_ids": list(work),
        "exercise_performance": [
            {"exercise_id": key, "sets_completed": len(value), "completed_sets": value, "effort": "on_target"} for key, value in work.items()
        ],
        **extra,
    })


def plan_for(profile_id: str, **options) -> dict:
    return client.post(url(profile_id, "workout-plans/generate"), json=options).json()


def test_catalog_is_consistent_and_covers_every_plan() -> None:
    names = [item.name for item in exercise_catalog()]
    assert len(names) == len(set(names)) >= 100
    assert all(len(item.cues) == 2 for item in exercise_catalog())
    unit = {"reps": "회", "seconds": "초", "minutes": "분"}
    for mode in ("gym", "dumbbells", "bodyweight"):
        for split in ("full_body", *_SPLITS):
            for title, _, rows in _split_day_specs(mode, split):
                assert len({row[0] for row in rows}) == len(rows) == 5, title
                for name, _, reps, _ in rows:
                    item = find_by_name(name)
                    assert item is not None, name
                    assert re.match(REP_TARGET, reps) and unit[item.measure] in reps, (name, reps)
                    if mode == "bodyweight":
                        assert item.equipment == "bodyweight", name


@pytest.mark.parametrize(("split", "days", "titles"), [
    ("upper_lower", 4, ["상체 A", "하체 A", "상체 B", "하체 B"]),
    ("push_pull_legs", 6, ["밀기", "당기기", "하체", "밀기 2", "당기기 2", "하체 2"]),
])
def test_plan_options_choose_split_days_and_equipment(profile_id: str, split: str, days: int, titles: list[str]) -> None:
    plan = plan_for(profile_id, days_per_week=days, split=split, equipment="dumbbells", session_minutes=80)
    assert [day["title"] for day in plan["days"]] == titles
    assert plan["days_per_week"] == days and plan["session_minutes"] == 80
    assert all(item["catalog_id"] and item["body_part"] for day in plan["days"] for item in day["exercises"])
    assert client.post(url(profile_id, "workout-plans/generate")).json()["days_per_week"] == 3


def test_history_follows_the_exercise_into_a_new_plan(profile_id: str) -> None:
    plan = plan_for(profile_id)
    day = plan["days"][0]
    squat = next(item for item in day["exercises"] if item["name"] == "스쿼트")
    assert log(profile_id, plan["id"], day["id"], {squat["id"]: sets(80, 8)}).status_code == 200

    renewed = plan_for(profile_id, split="upper_lower", days_per_week=4)
    again = next(item for item in renewed["days"][1]["exercises"] if item["name"] == "스쿼트")
    assert again["id"] != squat["id"]
    assert again["last_performance"]["load_kg"] == 80
    assert (again["recommended_load_kg"], again["recommended_reps"]) == (80, 9)
    history = client.get(url(profile_id, "workout-history")).json()["sessions"][0]
    assert history["workout_title"] == "전신 A" and history["exercises"][0]["name"] == "스쿼트"


def test_records_without_names_are_named_before_the_plan_is_replaced(profile_id: str) -> None:
    plan = plan_for(profile_id)
    day = plan["days"][0]
    session = log(profile_id, plan["id"], day["id"], {day["exercises"][0]["id"]: sets(60, 8)}).json()
    repository = get_coach_repository()
    old = next(item for item in repository.list_workout_sessions(profile_id) if item.id == session["id"])
    repository.replace_record("workout", old.model_copy(update={
        "workout_title": None,
        "exercise_performance": [item.model_copy(update={"exercise_name": None, "body_part": None}) for item in old.exercise_performance],
    }))
    plan_for(profile_id)
    item = client.get(url(profile_id, "workout-history")).json()["sessions"][0]
    assert (item["workout_title"], item["exercises"][0]["name"]) == ("전신 A", "스쿼트")


def test_routine_can_be_built_reordered_logged_and_deleted(profile_id: str) -> None:
    custom = client.post(url(profile_id, "exercises"), json={"name": "랜드마인 프레스", "body_part": "shoulders", "equipment": "gym"}).json()
    assert custom["custom"] is True
    assert client.post(url(profile_id, "exercises"), json={"name": "스쿼트", "body_part": "legs"}).status_code == 422
    bench, squat = find_by_name("벤치프레스").id, find_by_name("스쿼트").id
    created = client.post(url(profile_id, "workout-routines"), json={"title": "내 루틴", "exercises": [
        {"catalog_id": bench, "sets": 3, "reps": "8-10회", "rest_seconds": 75, "note": "그립 넓게"},
        {"catalog_id": custom["id"], "sets": 3, "reps": "10-12회"},
        {"catalog_id": squat, "sets": 3, "reps": "8-10회"},
    ]}).json()
    routine = created["routines"][0]
    assert created["plan_id"] == routines_plan_id(profile_id)
    first, second, third = routine["exercises"]
    assert (first["rest_seconds"], first["note"]) == (75, "그립 넓게")

    saved = log(profile_id, created["plan_id"], routine["id"], {first["id"]: sets(60, 8)})
    assert saved.status_code == 200 and saved.json()["completed"] is False
    updated = client.put(url(profile_id, f"workout-routines/{routine['id']}"), json={"title": "내 루틴", "exercises": [
        {"id": third["id"], "catalog_id": squat, "sets": 4, "reps": "8-10회"},
        {"id": first["id"], "catalog_id": bench, "sets": 3, "reps": "8-10회", "rest_seconds": 0},
    ]}).json()["routines"][0]
    assert [item["id"] for item in updated["exercises"]] == [third["id"], first["id"]]
    assert updated["exercises"][1]["last_performance"]["load_kg"] == 60 and updated["exercises"][1]["rest_seconds"] == 0
    assert updated["last_performed_on"] == "2026-12-20"
    assert client.delete(url(profile_id, f"workout-routines/{routine['id']}")).json()["routines"] == []
    assert client.get(url(profile_id, "workout-history")).json()["sessions"][0]["workout_title"] == "내 루틴"


def test_routine_rejects_wrong_units_and_unknown_exercises(profile_id: str) -> None:
    plank = find_by_name("플랭크").id
    path = url(profile_id, "workout-routines")
    assert client.post(path, json={"title": "a", "exercises": [{"catalog_id": plank, "sets": 3, "reps": "10회"}]}).status_code == 422
    assert client.post(path, json={"title": "a", "exercises": [{"catalog_id": plank, "sets": 3, "reps": "적당히"}]}).status_code == 422
    assert client.post(path, json={"title": "a", "exercises": [{"catalog_id": "none", "sets": 3, "reps": "10회"}]}).status_code == 404


def test_free_session_and_swap_during_a_planned_day(profile_id: str) -> None:
    run, leg = find_by_name("달리기").id, find_by_name("레그프레스").id
    free = log(profile_id, routines_plan_id(profile_id), "free", {"added-1": [{"set_number": 1, "duration_seconds": 1800, "distance_km": 5}]},
               session_exercises=[{"id": "added-1", "catalog_id": run, "sets": 1, "reps": "30분"}])
    assert free.status_code == 200, free.text
    assert free.json()["workout_title"] == "자유 운동" and free.json()["completed"] is True

    plan = plan_for(profile_id)
    day = plan["days"][0]
    kept = day["exercises"][1:]
    work = {item["id"]: ([{"set_number": n + 1, "duration_seconds": 40} for n in range(item["sets"])] if "초" in item["reps"] else sets(40, 8, item["sets"])) for item in kept}
    work["swap-1"] = sets(100, 10)
    swapped = log(profile_id, plan["id"], day["id"], work, session_exercises=[{"id": "swap-1", "catalog_id": leg, "sets": 3, "reps": "10-15회"}])
    assert swapped.status_code == 200, swapped.text
    assert swapped.json()["completed"] is True
    assert client.get(url(profile_id, "workout-plan")).json()["days"][0]["exercises"][0]["name"] == "스쿼트"
    dashboard = client.get(url(profile_id, "dashboard/today?logged_on=2026-12-20")).json()["training"]
    assert dashboard["next_workout_title"] == "전신 B" and dashboard["completed_this_week"] == 2


def test_plan_day_can_be_edited_permanently(profile_id: str) -> None:
    plan = plan_for(profile_id)
    day = plan["days"][0]
    items = [{"id": item["id"], "catalog_id": item["catalog_id"], "sets": item["sets"], "reps": item["reps"], "rest_seconds": item["rest_seconds"]} for item in day["exercises"]]
    items[0] = {"id": items[0]["id"], "catalog_id": find_by_name("핵 스쿼트").id, "sets": 3, "reps": "8-12회"}
    changed = client.put(url(profile_id, f"workout-plan/days/{day['id']}"), json={"title": "전신 A", "exercises": items}).json()
    exercises = changed["days"][0]["exercises"]
    assert exercises[0]["name"] == "핵 스쿼트" and exercises[0]["id"] != items[0]["id"]
    assert exercises[1]["id"] == items[1]["id"] and exercises[1]["rationale"] == day["exercises"][1]["rationale"]


def test_warmups_do_not_count_and_retry_is_saved_once(profile_id: str) -> None:
    plan = plan_for(profile_id)
    day = plan["days"][0]
    bench = next(item for item in day["exercises"] if item["name"] == "벤치프레스")
    first = log(profile_id, plan["id"], day["id"], {bench["id"]: sets(60, 8, warmups=2)}, idempotency_key="save-1").json()
    again = log(profile_id, plan["id"], day["id"], {bench["id"]: sets(60, 8, warmups=2)}, idempotency_key="save-1").json()
    assert first["id"] == again["id"] and first["new_records"] == []
    history = client.get(url(profile_id, "workout-history")).json()
    assert history["total_sessions"] == 1
    assert (history["sessions"][0]["sets_completed"], history["sessions"][0]["total_volume_kg"]) == (3, 1440)
    energy = history["sessions"][0]["energy"]
    assert 0 < energy["low_kcal"] < energy["high_kcal"] < 400


def test_stats_show_records_body_parts_and_week_streak(profile_id: str) -> None:
    plan = plan_for(profile_id)
    day = plan["days"][0]
    bench = next(item for item in day["exercises"] if item["name"] == "벤치프레스")["id"]
    log(profile_id, plan["id"], day["id"], {bench: sets(60, 10)}, on="2026-12-11")
    better = log(profile_id, plan["id"], day["id"], {bench: sets(65, 10)}, on="2026-12-18").json()
    assert better["new_records"] == ["벤치프레스 1회 최대 약 86.7kg"]

    stats = client.get(url(profile_id, "training-stats?end=2026-12-20")).json()
    assert (stats["week_sessions"], stats["week_sets"], stats["week_volume_kg"], stats["previous_week_volume_kg"]) == (1, 3, 1950, 1800)
    assert stats["active_weeks_in_a_row"] == 2 and stats["trained_days"] == ["2026-12-11", "2026-12-18"]
    chest = stats["body_parts"][0]
    assert (chest["body_part"], chest["sets"], chest["last_trained_on"]) == ("chest", 3, "2026-12-18")
    record = stats["records"][0]
    assert (record["estimated_1rm_kg"], record["achieved_on"], len(record["history"])) == (86.7, "2026-12-18", 2)

    assert client.delete(url(profile_id, f"workout-sessions/{better['id']}")).status_code == 200
    renewed = client.get(url(profile_id, "workout-plan")).json()["days"][0]["exercises"]
    assert next(item for item in renewed if item["id"] == bench)["last_performance"]["load_kg"] == 60


def test_bodyweight_exercise_gets_a_repetition_goal(profile_id: str) -> None:
    plan = plan_for(profile_id, equipment="bodyweight")
    day = plan["days"][0]
    squat = day["exercises"][0]
    log(profile_id, plan["id"], day["id"], {squat["id"]: [{"set_number": n + 1, "reps_completed": 9} for n in range(squat["sets"])]})
    item = client.get(url(profile_id, "workout-plan")).json()["days"][0]["exercises"][0]
    assert (item["recommended_reps"], item["recommended_load_kg"]) == (10, None)
    assert "중량" not in item["recommendation_reason"]


def test_training_routes_need_an_existing_profile() -> None:
    for path in ("exercises", "workout-routines", "training-stats"):
        assert client.get(url("missing", path)).status_code == 404


def edit_goal(profile_id: str, plan: dict, reps: str):
    day = plan["days"][0]
    exercise = day["exercises"][0]
    return client.put(url(profile_id, f"workout-plan/days/{day['id']}"), json={
        "title": day["title"], "exercises": [{"id": exercise["id"], "catalog_id": exercise["catalog_id"], "sets": 3, "reps": reps, "rest_seconds": 60}],
    })


@pytest.mark.parametrize("reps", ["120회", "0회", "8-101회"])
def test_a_goal_that_cannot_be_logged_is_refused(profile_id: str, reps: str) -> None:
    assert edit_goal(profile_id, plan_for(profile_id), reps).status_code == 422


@pytest.mark.parametrize(("reps", "load", "done"), [("90-100회", 20, 30), ("5-8회", 499, 8), ("5-8회", 500, 8)])
def test_extreme_results_never_lock_the_user_out(profile_id: str, reps: str, load: float, done: int) -> None:
    plan = plan_for(profile_id)
    day, exercise = plan["days"][0], plan["days"][0]["exercises"][0]
    assert edit_goal(profile_id, plan, reps).status_code == 200
    for on in ("2026-12-18", "2026-12-19", "2026-12-20"):
        assert log(profile_id, plan["id"], day["id"], {exercise["id"]: sets(load, done)}, on=on, session_rpe=6).status_code == 200
    for path in ("workout-plan", "workout-history", "training-stats", "dashboard/today"):
        assert client.get(url(profile_id, path)).status_code == 200, path
    assert client.get(url(profile_id, "workout-plan")).json()["days"][0]["exercises"][0]["recommended_load_kg"] <= 500
    assert client.post(url(profile_id, "workout-plans/generate")).status_code == 200


def test_plans_already_saved_with_a_huge_goal_can_be_opened(profile_id: str) -> None:
    plan_for(profile_id)
    repository = get_coach_repository()
    plan = repository.get_workout_plan(profile_id)
    plan.days[0].exercises[0].recommended_reps = 120
    plan.days[0].exercises[0].recommended_load_kg = 511.5
    repository.save_workout_plan(plan)
    assert client.get(url(profile_id, "dashboard/today")).status_code == 200


def test_retry_after_a_lost_answer_keeps_the_sets_added_since(profile_id: str) -> None:
    plan = plan_for(profile_id)
    day = plan["days"][0]
    first, second = day["exercises"][0]["id"], day["exercises"][1]["id"]
    one = log(profile_id, plan["id"], day["id"], {first: sets(40, 8)}, idempotency_key="w1").json()
    assert log(profile_id, plan["id"], day["id"], {first: sets(40, 8)}, idempotency_key="w1").json() == one
    more = log(profile_id, plan["id"], day["id"], {first: sets(40, 8, 4), second: sets(30, 10)}, idempotency_key="w1").json()
    assert more["id"] == one["id"] and more["created_at"] == one["created_at"] and more["new_records"] == one["new_records"]
    history = client.get(url(profile_id, "workout-history")).json()
    assert history["total_sessions"] == 1 and [len(item["sets"]) for item in history["sessions"][0]["exercises"]] == [4, 3]


def test_late_entry_for_yesterday_does_not_move_the_plan_back(profile_id: str) -> None:
    plan = plan_for(profile_id, days_per_week=3)
    for index, on in ((1, "2026-12-20"), (0, "2026-12-19")):
        day = plan["days"][index]
        assert log(profile_id, plan["id"], day["id"], {item["id"]: sets(20, 8, item["sets"]) for item in day["exercises"] if "회" in item["reps"]}, on=on).status_code == 200
        repository = get_coach_repository()
        saved = repository.list_workout_sessions(profile_id)[-1]
        repository.replace_record("workout", saved.model_copy(update={"completed": True}))
    assert client.get(url(profile_id, "dashboard/today")).json()["training"]["next_workout_day_id"] == plan["days"][2]["id"]


def test_impossible_date_and_repeated_routine_requests(profile_id: str) -> None:
    plan = plan_for(profile_id)
    day = plan["days"][0]
    assert log(profile_id, plan["id"], day["id"], {day["exercises"][0]["id"]: sets(20, 8)}, on="2026-02-30").status_code == 422
    body = {"title": "가슴", "exercises": [{"catalog_id": day["exercises"][0]["catalog_id"], "sets": 3, "reps": "8회"}], "idempotency_key": "r1"}
    for title in ("가슴", "가슴 날"):
        saved = client.post(url(profile_id, "workout-routines"), json={**body, "title": title})
    assert [item["title"] for item in saved.json()["routines"]] == ["가슴 날"]
