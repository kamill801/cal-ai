"""What the app says first in the conversation: fixed rules over the user's own records, never the AI.

One question at a time, each answered at most once a day, and only while it still makes sense.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from app.chat_schemas import ChatChoice, ChatMessage, WorkoutNote
from app.coach_schemas import CoachDashboardResponse, CoachProfile, DayPlan, TodayWorkout, WorkoutPlanResponse, WorkoutSessionResponse
from app.schemas import DashboardMeal
from app.services.coach import dashboard_today, meal_facts, meal_kinds
from app.services.coach_common import require_profile
from app.services.coach_repository import CoachRepository, now_iso, one_connection
from app.services.day_plan import DAY_PLAN_KIND, decide_workout, load_day_plan, save_day_plan, today_workout, undo_workout
from app.services.diary import profile_meal_records
from app.services.part_workouts import PART_LABELS
from app.services.persistence import PersistenceRepository
from app.services.training import current_plan, next_workout_day, training_stats

MESSAGE_KIND = "chat_message"
MEAL_LABELS = {"breakfast": "아침", "lunch": "점심", "dinner": "저녁", "snack": "간식"}
# (first hour, last hour) in which asking about the meal is useful.
MEAL_HOURS = {"breakfast": (9, 11), "lunch": (13, 16), "dinner": (19, 23)}
TIME_LABELS = {"morning": "오전", "afternoon": "오후", "evening": "저녁"}
# The hour from which each part of the day is over, both for offering it and for asking how it went.
TIME_ENDS = {"morning": 12, "afternoon": 18, "evening": 21}
PART_CHOICES = ("chest", "back", "shoulders", "legs", "arms", "full_body")
REST = ChatChoice(id="rest", label="오늘은 쉴래요")
WELCOME = "안녕하세요. 식단과 운동을 같이 챙겨 드릴게요. 음식 사진을 보내거나 먹은 걸 적어 주시면 기록하고, 오늘 얼마나 남았는지 알려 드려요."
MIN_PROTEIN_HINT_G = 20


class QuestionClosedError(RuntimeError):
    """The question was already answered or no longer fits; the app should reload the conversation."""


@dataclass(frozen=True)
class Note:
    """Something to say; with choices it is a question."""

    key: str
    text: str
    choices: tuple[ChatChoice, ...] = ()


@dataclass(frozen=True)
class Day:
    profile: CoachProfile
    today: date
    hour: int
    dashboard: CoachDashboardResponse
    # Meal kinds and calories for each earlier day that has records.
    kinds: dict[date, list[str]]
    kcal: dict[date, int]
    earlier: list[DayPlan]
    workout_plan: WorkoutPlanResponse | None
    sessions: list[WorkoutSessionResponse]
    trained: dict[str, date]


@one_connection
def check_in(profile_id: str, *, today: date, hour: int, repository: CoachRepository, meal_repository: PersistenceRepository) -> None:
    """Adds the next message when there is one; calling it again changes nothing."""
    _advance(_read_day(profile_id, today, hour, repository, meal_repository), load_day_plan(profile_id, today, repository), repository)


@one_connection
def answer(
    profile_id: str, *, question_id: str, choice_id: str, today: date, hour: int, repository: CoachRepository, meal_repository: PersistenceRepository,
) -> None:
    profile = require_profile(profile_id, repository)
    plan = load_day_plan(profile_id, today, repository)
    question = repository.get_record(profile_id, MESSAGE_KIND, question_id, ChatMessage)
    choice = next((item for item in question.choices if item.id == choice_id and item.action is None), None) if question else None
    if choice is None:
        raise QuestionClosedError("chat_question_closed")
    if plan.open_question_id != question_id:
        given = repository.get_record(profile_id, MESSAGE_KIND, f"{question_id}-answer", ChatMessage)
        if given is not None and given.text == choice.label:
            # The same answer again: the first one was saved, only its response was lost.
            return
        raise QuestionClosedError("chat_question_closed")
    _say(profile_id, f"{question_id}-answer", choice.label, repository, role="user")
    reply_id = f"{question_id}-reply"
    plan = plan.model_copy(update={"open_question_id": None})
    if choice_id == "rest":
        decide_workout(profile, plan, choice="rest", repository=repository)
        _say(profile_id, reply_id, "좋아요. 오늘은 푹 쉬어요. 마음이 바뀌면 말해 주세요.", repository)
    elif choice_id.startswith("time:"):
        decide_workout(profile, plan, choice="undecided", time=choice_id.removeprefix("time:"), repository=repository)
    elif choice_id == "plan" or choice_id.startswith("part:"):
        plan, workout = decide_workout(profile, plan, choice=choice_id.removeprefix("part:"), message_id=reply_id, repository=repository)
        note = workout_note(plan, workout)
        if note is not None:
            _say(profile_id, reply_id, f"{note.title}, {len(note.exercises)}종목을 오늘 운동에 넣어 뒀어요.", repository, workout=note)
    elif choice_id == "later":
        save_day_plan(plan, repository)
        _say(profile_id, reply_id, "알겠어요. 다녀오시면 운동 탭에서 기록해 주세요.", repository)
    else:
        save_day_plan(plan, repository)
        _say(profile_id, reply_id, "알겠어요. 나중에 드시면 알려 주세요.", repository)
    # Read again after the slow part, so a workout changed on another device meanwhile is kept.
    day = _read_day(profile_id, today, hour, repository, meal_repository)
    _advance(day, load_day_plan(profile_id, today, repository), repository)


@one_connection
def note_meal(
    profile_id: str, *, meal: DashboardMeal, photo: bool, today: date, hour: int, day_over: bool = False,
    repository: CoachRepository, meal_repository: PersistenceRepository,
) -> None:
    """Confirms a meal recorded from the conversation, with what is left for the day unless that day is over."""
    day = _read_day(profile_id, today, hour, repository, meal_repository)
    message_id = f"note-meal-{meal.id}"
    if repository.get_record(profile_id, MESSAGE_KIND, message_id, ChatMessage) is None:
        saved = f"{MEAL_LABELS[meal.meal_type]}에 추가해 뒀어요."
        if photo:
            _say(profile_id, f"note-photo-{meal.id}", "음식 사진을 보냈어요.", repository, role="user", photo=True, meal_id=meal.id)
            saved = f"{with_ro(meal.name)} 보여요. {saved}"
        text = saved if day_over else f"{saved} {_left_today(day.dashboard)}"
        _say(profile_id, message_id, text, repository, meal_id=meal.id if photo else None)
    if day_over:
        return
    _advance(day, load_day_plan(profile_id, today, repository), repository)


@one_connection
def cancel_workout(profile_id: str, *, today: date, repository: CoachRepository) -> None:
    require_profile(profile_id, repository)
    undo_workout(load_day_plan(profile_id, today, repository), repository)


def workout_note(plan: DayPlan, workout: TodayWorkout | None) -> WorkoutNote | None:
    if workout is None or workout.day is None:
        return None
    return WorkoutNote(date=plan.date, title=workout.day.title, exercises=[item.name for item in workout.day.exercises])


def _advance(day: Day, plan: DayPlan, repository: CoachRepository) -> None:
    profile_id = day.profile.profile_id
    before = plan
    for note in _notes(day, plan):
        message_id = f"note-{plan.id}-{note.key}"
        if message_id == plan.open_question_id:
            # Still waiting for this answer, so nothing new is asked.
            break
        asked = note.key in plan.asked
        if asked and not (note.choices and _unanswered(profile_id, message_id, repository)):
            continue
        if asked:
            # A more useful question took its place before it was answered. Ask again below, with the choices that still fit.
            repository.delete_record(profile_id, MESSAGE_KIND, message_id)
        _say(profile_id, message_id, note.text, repository, choices=list(note.choices))
        plan = plan.model_copy(update={
            "asked": plan.asked if asked else [*plan.asked, note.key], "open_question_id": message_id if note.choices else plan.open_question_id,
        })
        if note.choices:
            break
    else:
        plan = plan.model_copy(update={"open_question_id": None})
    if plan != before:
        save_day_plan(plan, repository)


def _unanswered(profile_id: str, message_id: str, repository: CoachRepository) -> bool:
    """After the conversation is cleared nothing is known about old answers, so those questions stay closed."""
    return (
        repository.get_record(profile_id, MESSAGE_KIND, message_id, ChatMessage) is not None
        and repository.get_record(profile_id, MESSAGE_KIND, f"{message_id}-answer", ChatMessage) is None
    )


def _notes(day: Day, plan: DayPlan) -> list[Note]:
    """Everything that fits right now, most useful first."""
    notes = [_hello(day)] if "hello" not in plan.asked else []
    workout = today_workout(plan, day.workout_plan)
    done = next((item for item in reversed(day.sessions) if item.performed_on == day.today.isoformat()), None)
    if done is not None:
        notes.append(_workout_done(day, done))
    elif workout is not None and workout.status == "undecided":
        notes.append(_which_workout(day))
    elif workout is not None and workout.day is not None and day.hour >= _finished_hour(workout.time):
        notes.append(Note("workout_check", f"{workout.day.title}, 다녀오셨어요?", (
            ChatChoice(id="record", label="기록할게요", action="open_workout"), ChatChoice(id="later", label="아직이에요"), REST,
        )))
    meal = _missing_meal(day)
    if meal is not None:
        notes.append(Note(meal, f"{MEAL_LABELS[meal]}은 드셨어요? 사진을 보내거나 적어 주시면 기록할게요.", (
            ChatChoice(id="camera", label="사진 찍기", action="camera", meal_type=meal), ChatChoice(id="album", label="앨범에서 고르기", action="album", meal_type=meal),
            ChatChoice(id="skip_meal", label="안 먹었어요"),
        )))
    if done is None and workout is None and day.hour < TIME_ENDS["evening"] and not _mostly_resting(day.earlier):
        times = [ChatChoice(id=f"time:{key}", label=label) for key, label in TIME_LABELS.items() if day.hour < TIME_ENDS[key]]
        notes.append(Note("workout_time", "오늘 운동은 언제 가세요?", (*times, REST)))
    return notes


def _hello(day: Day) -> Note:
    if not day.earlier and not day.kcal and not day.sessions:
        return Note("hello", WELCOME)
    text = "좋은 아침이에요." if 5 <= day.hour < 11 else "안녕하세요."
    yesterday = day.today - timedelta(days=1)
    # One recorded meal says too little about a whole day.
    if len(day.kinds.get(yesterday, [])) >= 2:
        difference = day.kcal[yesterday] - day.dashboard.nutrition.target.calories_kcal
        amount = f"{round(abs(difference), -1):,}kcal"
        if abs(difference) <= day.dashboard.nutrition.target.calories_kcal * 0.1:
            text += " 어제는 목표에 거의 맞게 드셨어요."
        elif difference > 0:
            text += f" 어제는 목표보다 {amount} 정도 더 드셨어요. 오늘은 평소대로 드시면 돼요."
        else:
            text += f" 어제 기록은 목표보다 {amount} 정도 적었어요. 빠뜨린 식사가 있으면 알려 주세요."
    return Note("hello", text)


def _workout_done(day: Day, session: WorkoutSessionResponse) -> Note:
    text = f"오늘 {session.workout_title or '운동'}, {session.duration_minutes}분 하셨네요. 수고하셨어요."
    protein = day.dashboard.nutrition.remaining.protein_g
    if protein >= MIN_PROTEIN_HINT_G:
        text += f" 단백질이 {protein}g 남았으니 다음 식사에서 챙겨 보세요."
    return Note("workout_done", text)


def _which_workout(day: Day) -> Note:
    last = day.sessions[-1] if day.sessions else None
    text = ""
    if last is not None:
        days = (day.today - date.fromisoformat(last.performed_on)).days
        when = {1: "어제", 2: "그저께"}.get(days, f"{days}일 전")
        text = f"{when} {last.workout_title or '운동'} 기록이 있어요. "
    next_day = next_workout_day(day.workout_plan, day.sessions)
    if next_day is not None:
        return Note("workout_part", f"{text}계획대로면 오늘은 {next_day.title} 차례예요. 어떻게 할까요?", (
            ChatChoice(id="plan", label="계획대로 할게요"), *_part_choices(PART_CHOICES), REST,
        ))
    part = _rested_part(day.trained)
    rest = [item for item in PART_CHOICES if item != part]
    return Note("workout_part", f"{text}오늘은 {PART_LABELS[part]} 운동이 좋겠어요. 어떻게 할까요?", (
        ChatChoice(id=f"part:{part}", label=f"{with_ro(PART_LABELS[part])} 할게요"), *_part_choices(rest), REST,
    ))


def _part_choices(parts) -> list[ChatChoice]:
    return [ChatChoice(id=f"part:{part}", label=PART_LABELS[part]) for part in parts]


def _rested_part(trained: dict[str, date]) -> str:
    """The big muscle group trained longest ago; full body until there is something to compare."""
    if not trained:
        return "full_body"
    last = {
        "back": trained.get("back"), "chest": trained.get("chest"), "legs": max((trained[key] for key in ("legs", "glutes") if key in trained), default=None),
    }
    return min(last, key=lambda part: last[part] or date.min)


def _missing_meal(day: Day) -> str | None:
    if day.dashboard.fasting is not None:
        return None
    meal = next((kind for kind, (first, final) in MEAL_HOURS.items() if first <= day.hour <= final), None)
    if meal is None or any(item.meal_type == meal for item in day.dashboard.meals):
        return None
    recent = [kinds for logged_on, kinds in day.kinds.items() if 1 <= (day.today - logged_on).days <= 7]
    had = sum(meal in kinds for kinds in recent)
    # Many people never eat breakfast, so it is only asked once it has become a habit.
    if meal == "breakfast":
        return meal if had >= 2 else None
    return None if len(recent) >= 4 and had == 0 else meal


def _mostly_resting(earlier: list[DayPlan]) -> bool:
    """Three days off in a row: leave the next day alone instead of asking again."""
    return len(earlier) >= 3 and all(item.resting for item in earlier[-3:])


def _finished_hour(time: str | None) -> int:
    if time is None:
        return TIME_ENDS["evening"]
    return TIME_ENDS.get(time) or min(23, int(time.split(":")[0]) + 2)


def _left_today(dashboard: CoachDashboardResponse) -> str:
    nutrition = dashboard.nutrition
    over = nutrition.consumed.calories_kcal - nutrition.target.calories_kcal
    if over > 0:
        return f"오늘 목표보다 {over:,}kcal 많아요. 다음 식사부터 평소대로 드시면 괜찮아요."
    text = f"오늘 {nutrition.remaining.calories_kcal:,}kcal 남았어요."
    return f"{text} 단백질은 {nutrition.remaining.protein_g}g 더 드시면 돼요." if nutrition.remaining.protein_g >= MIN_PROTEIN_HINT_G else text


def with_ro(word: str) -> str:
    code = ord(word[-1]) - 0xAC00 if word else -1
    final = code % 28 if 0 <= code <= 11171 else 0
    return f"{word}{'로' if final in (0, 8) else '으로'}"


def _say(profile_id: str, message_id: str, text: str, repository: CoachRepository, *, role: str = "assistant", **extra: object) -> None:
    repository.replace_record(MESSAGE_KIND, ChatMessage(
        id=message_id, profile_id=profile_id, role=role, text=text, from_app=True, created_at=now_iso(), **extra,
    ))


def _read_day(profile_id: str, today: date, hour: int, repository: CoachRepository, meal_repository: PersistenceRepository) -> Day:
    profile = require_profile(profile_id, repository)
    records = profile_meal_records(profile_id, repository, meal_repository)
    kcal: dict[date, int] = {}
    for _, nutrition, logged_on in meal_facts(profile_id, repository=repository, meal_repository=meal_repository, records=records):
        kcal[logged_on] = kcal.get(logged_on, 0) + nutrition.calories_kcal
    stats = training_stats(profile_id, repository=repository, end=today)
    return Day(
        profile=profile, today=today, hour=hour,
        dashboard=dashboard_today(profile_id, repository=repository, meal_repository=meal_repository, logged_on=today, meal_records=records),
        kinds=meal_kinds(records), kcal=kcal,
        earlier=[item for item in repository.list_records(profile_id, DAY_PLAN_KIND, DayPlan, latest=5) if item.date < today.isoformat()],
        workout_plan=current_plan(profile_id, repository=repository),
        sessions=sorted(
            (item for item in repository.list_workout_sessions(profile_id) if item.performed_on <= today.isoformat()),
            key=lambda item: (item.performed_on, item.created_at),
        ),
        trained={item.body_part: item.last_trained_on for item in stats.body_parts if item.last_trained_on},
    )
