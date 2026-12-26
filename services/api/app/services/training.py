"""Workout plans, the user's own routines, session logging, history and statistics."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Iterable
from datetime import date, timedelta
from uuid import NAMESPACE_URL, uuid4, uuid5

from app.coach_schemas import (
    CoachProfile,
    ExercisePerformance,
    ExercisePerformanceSnapshot,
    WorkoutDay,
    WorkoutExercise,
    WorkoutHistoryExercise,
    WorkoutHistoryItem,
    WorkoutHistoryResponse,
    WorkoutPlanResponse,
    WorkoutRoutine,
    WorkoutRoutinesResponse,
    WorkoutSessionRequest,
    WorkoutSessionResponse,
    WorkoutSetLog,
)
from app.services.coach_common import (
    CoachNotFoundError,
    CoachValidationError,
    korea_today,
    needs_recovery_adjustment,
    recent_wellness,
    record_id,
    require_profile,
)
from app.services.coach_repository import CoachRepository, now_iso, one_connection
from app.services.exercise_catalog import exercise_catalog, find_by_id, find_by_name
from app.services.part_workouts import PART_LABELS, part_exercises
from app.training_schemas import (
    REP_TARGET,
    BodyPart,
    BodyPartVolume,
    CatalogExercise,
    CustomExercise,
    CustomExerciseRequest,
    ExerciseLibraryResponse,
    ExerciseRecord,
    RoutineExerciseInput,
    RoutineRequest,
    StrengthPoint,
    TrainingEnergyRange,
    TrainingStatsResponse,
    WorkoutPlanOptions,
)

ROUTINE_KIND = "workout_routine"
CUSTOM_EXERCISE_KIND = "custom_exercise"
SESSION_KIND = "workout"
FREE_SESSION_DAY = "free"
MAX_ROUTINES = 20
MAX_CUSTOM_EXERCISES = 100
BODY_PARTS: tuple[BodyPart, ...] = ("chest", "back", "shoulders", "arms", "legs", "glutes", "core", "cardio", "other")
STATS_NOTE = "1회 최대 무게는 기록한 무게와 횟수로 계산한 추정치예요. 웜업 세트는 모든 합계에서 빼요."


def routines_plan_id(profile_id: str) -> str:
    return f"routines-{profile_id}"


def exercise_library(profile_id: str, *, repository: CoachRepository) -> ExerciseLibraryResponse:
    require_profile(profile_id, repository)
    custom = repository.list_records(profile_id, CUSTOM_EXERCISE_KIND, CustomExercise)
    return ExerciseLibraryResponse(exercises=[*(CatalogExercise(**item.model_dump(include=set(CatalogExercise.model_fields))) for item in custom), *exercise_catalog()])


def add_custom_exercise(profile_id: str, payload: CustomExerciseRequest, *, repository: CoachRepository) -> CatalogExercise:
    require_profile(profile_id, repository)
    existing = repository.list_records(profile_id, CUSTOM_EXERCISE_KIND, CustomExercise)
    # History is matched by name, so two exercises must never share one.
    if find_by_name(payload.name) or any(item.name == payload.name for item in existing):
        raise CoachValidationError("exercise_name_taken")
    if len(existing) >= MAX_CUSTOM_EXERCISES:
        raise CoachValidationError("custom_exercise_limit_reached")
    return repository.save_record(
        CUSTOM_EXERCISE_KIND,
        CustomExercise(id=f"custom-{uuid4()}", profile_id=profile_id, custom=True, created_at=now_iso(), **payload.model_dump()),
    )


def delete_custom_exercise(profile_id: str, exercise_id: str, *, repository: CoachRepository) -> None:
    require_profile(profile_id, repository)
    if not repository.delete_record(profile_id, CUSTOM_EXERCISE_KIND, exercise_id):
        raise CoachNotFoundError("exercise_not_found")


def current_plan(profile_id: str, *, repository: CoachRepository) -> WorkoutPlanResponse | None:
    plan = repository.get_workout_plan(profile_id)
    if plan is None:
        return None
    return plan.model_copy(update={"days": [day.model_copy(update={"exercises": [_with_catalog(item) for item in day.exercises]}) for day in plan.days]})


def _with_catalog(exercise: WorkoutExercise) -> WorkoutExercise:
    """Plans saved before the exercise library have no catalogue link and may use a free-text rep goal."""
    known = find_by_name(exercise.name)
    return exercise.model_copy(update={
        "catalog_id": exercise.catalog_id or (known.id if known else None),
        "body_part": exercise.body_part or (known.body_part if known else None),
        "reps": exercise.reps if re.match(REP_TARGET, exercise.reps) else "8-15회",
    })


@one_connection
def generate_workout_plan(
    profile_id: str, *, repository: CoachRepository, options: WorkoutPlanOptions | None = None,
) -> WorkoutPlanResponse:
    profile = require_profile(profile_id, repository)
    options = options or WorkoutPlanOptions()
    onboarding = profile.onboarding
    # Exercise ids change with every plan, so name the old records before the old plan is replaced.
    _remember_exercise_names(profile_id, repository)
    sessions = _sessions(profile_id, repository)
    body_check_ins = repository.list_body_check_ins(profile_id)
    latest_body_focus = body_check_ins[-1].analysis.training_focus if body_check_ins else []
    latest_wellness = recent_wellness(profile_id, repository)
    recovery_adjusted = needs_recovery_adjustment(latest_wellness)
    days_per_week = options.days_per_week or {"none": 2, "1-2": 2, "3-4": 3, "5+": 5}.get(onboarding.training_frequency or "none", 2)
    session_minutes = options.session_minutes or onboarding.session_minutes
    equipment = [options.equipment] if options.equipment else list(onboarding.available_equipment)
    equipment_mode = _equipment_mode(equipment)
    exercise_limit = _exercise_limit(session_minutes, recovery_adjusted)
    body_focus_exercise = _body_focus_exercise(equipment_mode, latest_body_focus)
    specs = _split_day_specs(equipment_mode, options.split)
    plan_id = f"plan-{uuid4()}"
    days: list[WorkoutDay] = []
    for index in range(days_per_week):
        title, focus, exercises = specs[index % len(specs)]
        repeat = index // len(specs) + 1
        selected_exercises = list(exercises[:exercise_limit])
        if index == 0 and body_focus_exercise:
            body_focus_name = body_focus_exercise[0]
            if all(item[0] != body_focus_name for item in selected_exercises):
                selected_exercises[-1] = body_focus_exercise
        days.append(
            WorkoutDay(
                id=f"{plan_id}-day-{index + 1}",
                title=title if repeat == 1 else f"{title} {repeat}",
                focus=f"{focus} · 회복 조절" if recovery_adjusted else focus,
                exercises=_planned_exercises(
                    f"{plan_id}-exercise-{index + 1}", selected_exercises, onboarding.experience_level, session_minutes, recovery_adjusted, sessions,
                ),
            )
        )

    personalization_basis = [
        f"목표: {_goal_label(onboarding.goal_type)}",
        f"주당 가능 빈도: {days_per_week}회",
        f"운동 경력: {_experience_label(onboarding.experience_level)}",
        f"사용 장비: {_equipment_label(equipment)}",
        f"세션 시간: {session_minutes}분",
    ]
    if options.split != "full_body":
        personalization_basis.append(f"운동 나누기: {'상체·하체' if options.split == 'upper_lower' else '밀기·당기기·하체'}")
    if recovery_adjusted and latest_wellness:
        personalization_basis.append(
            "최근 회복 상태에 따른 회복 조절: "
            f"에너지 {latest_wellness.energy}/5, 수면 {latest_wellness.sleep_quality}/5, 근육통 {latest_wellness.soreness}/5"
        )
    if latest_body_focus:
        personalization_basis.append(f"몸 체크인 초점: 최근 관찰 {len(latest_body_focus)}개를 운동 선택에 반영")
        personalization_basis.extend(latest_body_focus)

    return repository.save_workout_plan(
        WorkoutPlanResponse(
            id=plan_id,
            profile_id=profile_id,
            goal_type=onboarding.goal_type,
            days_per_week=days_per_week,
            session_minutes=session_minutes,
            days=days,
            personalization_basis=personalization_basis,
            progression_rule=_progression_rule(onboarding.experience_level, recovery_adjusted),
            safety_note="통증이 생기면 해당 동작을 중단하고, 부상이나 질환이 있다면 전문가에게 운동 가능 범위를 확인해 주세요.",
            generated_at=now_iso(),
        )
    )


def _planned_exercises(
    id_prefix: str, specs: list[tuple[str, int, str, str]], experience_level: str, session_minutes: int, recovery_adjusted: bool,
    sessions: list[WorkoutSessionResponse],
) -> list[WorkoutExercise]:
    adjustment = _sets_adjustment(experience_level, session_minutes, recovery_adjusted)
    return [
        _seed_from_history(
            _with_catalog(WorkoutExercise(
                id=f"{id_prefix}-{index}", name=name, reps=reps,
                # Cardio is one block of minutes, not sets.
                sets=sets if "분" in reps else min(6, max(2, sets + adjustment)),
                target_rir=_target_rir(experience_level, recovery_adjusted), rest_seconds=_rest_seconds(experience_level, recovery_adjusted),
                rationale=rationale,
            )),
            sessions,
            recovery_adjusted,
        )
        for index, (name, sets, reps, rationale) in enumerate(specs, start=1)
    ]


def part_workout(profile: CoachProfile, part: str, *, repository: CoachRepository, today: date) -> WorkoutDay:
    """One workout for the chosen body part, from fixed lists and the user's own records; no AI is involved."""
    onboarding = profile.onboarding
    sessions = _sessions(profile.profile_id, repository)
    recovery_adjusted = needs_recovery_adjustment(recent_wellness(profile.profile_id, repository, today))
    mode = _equipment_mode(list(onboarding.available_equipment))
    if part == "full_body":
        # Three full-body days take turns, so two in a row are not the same.
        _, focus, specs = _workout_day_specs(mode)[len(sessions) % 3]
    else:
        focus, specs = "", part_exercises(mode, part)
    limit = _exercise_limit(onboarding.session_minutes, recovery_adjusted)
    return WorkoutDay(
        id=FREE_SESSION_DAY,
        title=f"{PART_LABELS[part]} 운동",
        focus=focus,
        exercises=_planned_exercises(
            f"chat-{today.isoformat()}-{part}", specs[:limit], onboarding.experience_level, onboarding.session_minutes, recovery_adjusted, sessions,
        ),
    )


@one_connection
def update_plan_day(profile_id: str, day_id: str, payload: RoutineRequest, *, repository: CoachRepository) -> WorkoutPlanResponse:
    require_profile(profile_id, repository)
    plan = current_plan(profile_id, repository=repository)
    if plan is None:
        raise CoachNotFoundError("workout_plan_not_found")
    day = next((item for item in plan.days if item.id == day_id), None)
    if day is None:
        raise CoachNotFoundError("workout_day_not_found")
    _remember_exercise_names(profile_id, repository)
    exercises = _build_exercises(profile_id, payload.exercises, day.exercises, repository=repository)
    changed = day.model_copy(update={"title": payload.title, "exercises": exercises})
    return repository.save_workout_plan(plan.model_copy(update={"days": [changed if item.id == day_id else item for item in plan.days]}))


@one_connection
def list_routines(profile_id: str, *, repository: CoachRepository) -> WorkoutRoutinesResponse:
    require_profile(profile_id, repository)
    return WorkoutRoutinesResponse(
        plan_id=routines_plan_id(profile_id),
        routines=repository.list_records(profile_id, ROUTINE_KIND, WorkoutRoutine),
    )


@one_connection
def save_routine(profile_id: str, payload: RoutineRequest, *, repository: CoachRepository, routine_id: str | None = None) -> WorkoutRoutinesResponse:
    require_profile(profile_id, repository)
    if routine_id is None:
        new_id = record_id("routine", profile_id, payload.idempotency_key)
        if repository.get_record(profile_id, ROUTINE_KIND, new_id, WorkoutRoutine) is not None:
            return save_routine(profile_id, payload, repository=repository, routine_id=new_id)
        if len(repository.list_records(profile_id, ROUTINE_KIND, WorkoutRoutine)) >= MAX_ROUTINES:
            raise CoachValidationError("routine_limit_reached")
        repository.replace_record(
            ROUTINE_KIND,
            WorkoutRoutine(
                id=new_id, profile_id=profile_id, title=payload.title,
                exercises=_build_exercises(profile_id, payload.exercises, [], repository=repository), created_at=now_iso(),
            ),
        )
        return list_routines(profile_id, repository=repository)
    existing = repository.get_record(profile_id, ROUTINE_KIND, routine_id, WorkoutRoutine)
    if existing is None:
        raise CoachNotFoundError("routine_not_found")
    repository.replace_record(
        ROUTINE_KIND,
        existing.model_copy(update={
            "title": payload.title,
            "exercises": _build_exercises(profile_id, payload.exercises, existing.exercises, repository=repository),
        }),
    )
    return list_routines(profile_id, repository=repository)


def delete_routine(profile_id: str, routine_id: str, *, repository: CoachRepository) -> WorkoutRoutinesResponse:
    require_profile(profile_id, repository)
    if not repository.delete_record(profile_id, ROUTINE_KIND, routine_id):
        raise CoachNotFoundError("routine_not_found")
    return list_routines(profile_id, repository=repository)


def _build_exercises(
    profile_id: str, items: list[RoutineExerciseInput], existing: list[WorkoutExercise], *, repository: CoachRepository, keep_ids: bool = False,
) -> list[WorkoutExercise]:
    profile = require_profile(profile_id, repository)
    recovery_adjusted = needs_recovery_adjustment(recent_wellness(profile_id, repository))
    sessions = _sessions(profile_id, repository)
    known = {item.id: item for item in existing}
    custom = {item.id: item for item in repository.list_records(profile_id, CUSTOM_EXERCISE_KIND, CustomExercise)}
    built: list[WorkoutExercise] = []
    for item in items:
        previous = known.pop(item.id, None) if item.id else None
        same = previous is not None and previous.catalog_id == item.catalog_id
        source = find_by_id(item.catalog_id) or custom.get(item.catalog_id)
        if source is None and not same:
            raise CoachNotFoundError("exercise_not_found")
        measure = source.measure if source else None
        unit = {"reps": "회", "seconds": "초", "minutes": "분"}.get(measure or "")
        if unit and unit not in item.reps:
            raise CoachValidationError("exercise_measure_mismatch")
        built.append(_seed_from_history(
            WorkoutExercise(
                id=previous.id if same else item.id if keep_ids and item.id else f"exercise-{uuid4()}",
                name=source.name if source else previous.name,
                sets=item.sets,
                reps=item.reps,
                target_rir=previous.target_rir if same else _target_rir(profile.onboarding.experience_level, recovery_adjusted),
                rest_seconds=item.rest_seconds,
                rationale=previous.rationale if same else "직접 고른 운동",
                catalog_id=item.catalog_id,
                body_part=source.body_part if source else previous.body_part,
                note=item.note,
            ),
            sessions,
            recovery_adjusted,
        ))
    return built


@one_connection
def log_workout_session(profile_id: str, payload: WorkoutSessionRequest, *, repository: CoachRepository) -> WorkoutSessionResponse:
    session_id = f"session-{uuid5(NAMESPACE_URL, f'{profile_id}:{payload.idempotency_key}')}" if payload.idempotency_key else f"session-{uuid4()}"
    saved = repository.get_record(profile_id, SESSION_KIND, session_id, WorkoutSessionResponse) if payload.idempotency_key else None
    if saved is not None and _logged_work(saved) == _logged_work(payload):
        return saved
    try:
        date.fromisoformat(payload.performed_on)
    except ValueError as exc:
        raise CoachValidationError("workout_date_invalid") from exc
    title, planned = _session_source(profile_id, payload, repository)
    added = _build_exercises(profile_id, payload.session_exercises, [], repository=repository, keep_ids=True)
    exercises_by_id = {exercise.id: exercise for exercise in [*planned, *added]}
    if len(exercises_by_id) != len(planned) + len(added) or any(not item.id for item in payload.session_exercises):
        raise CoachValidationError("workout_performance_duplicate")
    completed_ids = set(payload.completed_exercise_ids)
    performance_ids = {item.exercise_id for item in payload.exercise_performance}
    if not completed_ids.issubset(exercises_by_id) or not performance_ids.issubset(exercises_by_id):
        raise CoachNotFoundError("workout_exercise_not_found")
    if not performance_ids.issubset(completed_ids):
        raise CoachValidationError("workout_performance_not_completed")
    if len(performance_ids) != len(payload.exercise_performance) or len(completed_ids) != len(payload.completed_exercise_ids):
        raise CoachValidationError("workout_performance_duplicate")
    performance = [_summarize_sets(item, exercises_by_id[item.exercise_id]) for item in payload.exercise_performance]
    payload = payload.model_copy(update={"exercise_performance": performance})
    # A swapped exercise still finishes the day, so compare counts rather than exact ids.
    completed = bool(completed_ids) and len(completed_ids) >= len(planned) and all(
        item.completed_sets is None or len(_working_sets(item)) >= exercises_by_id[item.exercise_id].sets
        for item in performance
    )
    if completed and payload.session_rpe is not None and payload.session_rpe >= 9:
        feedback = "계획을 마쳤지만 체감 강도가 높았어요. 다음 운동은 증량보다 회복과 동작 품질을 먼저 확인해요."
    elif completed:
        feedback = "오늘 계획을 완료했어요. 기록한 중량과 반복을 기준으로 다음 증량 여부를 판단할 수 있어요."
    else:
        feedback = "오늘 완료한 세트를 기록했어요. 계획 전체를 완료한 것으로 표시하지는 않아요."
    _remember_exercise_names(profile_id, repository)
    # The same key with more sets means the first answer was lost and the user kept training, so update that record.
    saved_session = repository.replace_record(
        SESSION_KIND,
        WorkoutSessionResponse(
            id=session_id,
            profile_id=profile_id,
            completed=completed,
            feedback=feedback,
            created_at=saved.created_at if saved else now_iso(),
            workout_title=title,
            new_records=_new_records(performance, [item for item in _sessions(profile_id, repository) if item.id != session_id]),
            energy=_energy_range(profile_id, payload, repository),
            **payload.model_dump(),
        ),
    )
    names = {item.exercise_name for item in [*performance, *(saved.exercise_performance if saved else [])]}
    _refresh_targets(profile_id, names, repository)
    return saved_session


def _logged_work(session: WorkoutSessionRequest) -> tuple[object, ...]:
    """What the user entered, without the summaries the server adds."""
    return (
        session.performed_on, session.duration_minutes, session.session_rpe, session.note, sorted(session.completed_exercise_ids),
        sorted(
            (item.exercise_id, item.effort or "", item.note or "", item.sets_completed, json.dumps(
                sorted((entry.model_dump() for entry in item.completed_sets), key=lambda entry: entry["set_number"]),
            ) if item.completed_sets else f"{item.reps_completed}/{item.load_kg}")
            for item in session.exercise_performance
        ),
    )


@one_connection
def delete_workout_session(profile_id: str, session_id: str, *, repository: CoachRepository) -> None:
    require_profile(profile_id, repository)
    _remember_exercise_names(profile_id, repository)
    session = repository.get_record(profile_id, SESSION_KIND, session_id, WorkoutSessionResponse)
    if session is None or not repository.delete_record(profile_id, SESSION_KIND, session_id):
        raise CoachNotFoundError("workout_session_not_found")
    _refresh_targets(profile_id, {item.exercise_name for item in session.exercise_performance}, repository)


def _session_source(profile_id: str, payload: WorkoutSessionRequest, repository: CoachRepository) -> tuple[str, list[WorkoutExercise]]:
    if payload.plan_id == routines_plan_id(profile_id):
        if payload.workout_day_id == FREE_SESSION_DAY:
            require_profile(profile_id, repository)
            return payload.session_title or "자유 운동", []
        routine = repository.get_record(profile_id, ROUTINE_KIND, payload.workout_day_id, WorkoutRoutine)
        if routine is None:
            raise CoachNotFoundError("workout_day_not_found")
        return routine.title, routine.exercises
    plan = current_plan(profile_id, repository=repository)
    if plan is None or plan.id != payload.plan_id:
        raise CoachNotFoundError("workout_plan_not_found")
    day = next((item for item in plan.days if item.id == payload.workout_day_id), None)
    if day is None:
        raise CoachNotFoundError("workout_day_not_found")
    return day.title, day.exercises


def _summarize_sets(item: ExercisePerformance, exercise: WorkoutExercise) -> ExercisePerformance:
    named = item.model_copy(update={"exercise_name": exercise.name, "body_part": exercise.body_part})
    if item.completed_sets is None:
        return named
    sets = sorted(item.completed_sets, key=lambda value: value.set_number)
    timed = "초" in exercise.reps or "분" in exercise.reps
    if any((value.reps_completed if timed else value.duration_seconds) is not None for value in sets):
        raise CoachValidationError("workout_set_measure_invalid")
    working = [value for value in sets if value.set_type != "warmup"]
    loads = {value.load_kg for value in working}
    reps = [value.reps_completed for value in working if value.reps_completed is not None]
    # A single heavy set or a partial entry should not set the load for an entire exercise.
    return named.model_copy(update={
        "completed_sets": sets,
        "load_kg": next(iter(loads)) if len(loads) == 1 else None,
        "reps_completed": min(reps) if working and len(reps) == len(working) else None,
    })


def _working_sets(item: ExercisePerformance) -> list[WorkoutSetLog]:
    if item.completed_sets is not None:
        return [value for value in item.completed_sets if value.set_type != "warmup"]
    # Records from before per-set logging keep one summary for every set.
    return [
        WorkoutSetLog(set_number=number, reps_completed=item.reps_completed or None, load_kg=item.load_kg)
        for number in range(1, item.sets_completed + 1)
    ]


def _workout_volume(item: ExercisePerformance) -> float:
    return sum((value.reps_completed or 0) * (value.load_kg or 0) for value in _working_sets(item))


def _energy_range(profile_id: str, payload: WorkoutSessionRequest, repository: CoachRepository) -> TrainingEnergyRange:
    weights = repository.list_weight_logs(profile_id)
    weight = weights[-1].weight_kg if weights else require_profile(profile_id, repository).onboarding.current_weight_kg
    cardio_minutes = min(payload.duration_minutes, sum(
        (value.duration_seconds or 0) / 60
        for item in payload.exercise_performance if item.body_part == "cardio" for value in _working_sets(item)
    ))
    lifting_minutes = payload.duration_minutes - cardio_minutes
    # MET ranges from light to vigorous effort, for lifting (rest included) and steady cardio.
    low = weight * (lifting_minutes * 3.0 + cardio_minutes * 3.5) / 60
    high = weight * (lifting_minutes * 5.0 + cardio_minutes * 8.0) / 60
    return TrainingEnergyRange(low_kcal=int(low // 10 * 10), high_kcal=int(math.ceil(high / 10) * 10))


def _sessions(profile_id: str, repository: CoachRepository) -> list[WorkoutSessionResponse]:
    """Oldest first by workout day, so a late entry for last week does not count as the latest result."""
    return sorted(repository.list_workout_sessions(profile_id), key=lambda item: (item.performed_on, item.created_at))


def _remember_exercise_names(profile_id: str, repository: CoachRepository) -> None:
    """Older sessions only stored plan ids; copy the names while that plan still exists."""
    plan = current_plan(profile_id, repository=repository)
    if plan is None:
        return
    days = {day.id: day for day in plan.days}
    for session in repository.list_workout_sessions(profile_id):
        day = days.get(session.workout_day_id)
        if day is None or session.workout_title and all(item.exercise_name for item in session.exercise_performance):
            continue
        exercises = {item.id: item for item in day.exercises}
        repository.replace_record(SESSION_KIND, session.model_copy(update={
            "workout_title": session.workout_title or day.title,
            "exercise_performance": [
                item if item.exercise_name or item.exercise_id not in exercises else item.model_copy(update={
                    "exercise_name": exercises[item.exercise_id].name, "body_part": exercises[item.exercise_id].body_part,
                })
                for item in session.exercise_performance
            ],
        }))


def _refresh_targets(profile_id: str, names: Iterable[str | None], repository: CoachRepository) -> None:
    changed = {name for name in names if name}
    if not changed:
        return
    recovery_adjusted = needs_recovery_adjustment(recent_wellness(profile_id, repository))
    sessions = _sessions(profile_id, repository)

    def refreshed(exercises: list[WorkoutExercise]) -> list[WorkoutExercise]:
        return [_seed_from_history(item, sessions, recovery_adjusted) if item.name in changed else item for item in exercises]

    plan = current_plan(profile_id, repository=repository)
    if plan is not None:
        repository.save_workout_plan(plan.model_copy(update={"days": [day.model_copy(update={"exercises": refreshed(day.exercises)}) for day in plan.days]}))
    for routine in repository.list_records(profile_id, ROUTINE_KIND, WorkoutRoutine):
        performed = [item.performed_on for item in sessions if item.workout_day_id == routine.id]
        repository.replace_record(ROUTINE_KIND, routine.model_copy(update={
            "exercises": refreshed(routine.exercises), "last_performed_on": performed[-1] if performed else None,
        }))


def _seed_from_history(exercise: WorkoutExercise, sessions: list[WorkoutSessionResponse], recovery_adjusted: bool) -> WorkoutExercise:
    for index in range(len(sessions) - 1, -1, -1):
        session = sessions[index]
        performance = next((item for item in session.exercise_performance if item.exercise_name == exercise.name), None)
        if performance is None:
            continue
        action, load, reps, reason = _next_exercise_target(
            exercise, performance, session_rpe=session.session_rpe, prior_sessions=sessions[:index], recovery_adjusted=recovery_adjusted,
        )
        return exercise.model_copy(update={
            "last_performance": ExercisePerformanceSnapshot(
                sets_completed=performance.sets_completed,
                reps_completed=performance.reps_completed,
                load_kg=performance.load_kg,
                effort=performance.effort,
                completed_sets=performance.completed_sets,
                performed_on=session.performed_on,
            ),
            "progression_action": action,
            "recommended_load_kg": None if load is None else min(load, 500),
            "recommended_reps": None if reps is None else max(1, min(reps, 100)),
            "recommendation_reason": reason,
        })
    fields = WorkoutExercise.model_fields
    return exercise.model_copy(update={
        key: fields[key].default
        for key in ("last_performance", "progression_action", "recommended_load_kg", "recommended_reps", "recommendation_reason")
    })


def _has_prior_top_set(exercise_name: str, upper_reps: int, sessions: list[WorkoutSessionResponse], load: float | None) -> bool:
    for session in reversed(sessions):
        for item in session.exercise_performance:
            if item.exercise_name == exercise_name:
                return bool(
                    item.reps_completed is not None and item.reps_completed >= upper_reps and item.effort != "hard"
                    and (load is None or item.load_kg == load)
                    and (session.session_rpe is None or session.session_rpe < 9)
                )
    return False


@one_connection
def workout_history(profile_id: str, *, repository: CoachRepository, limit: int = 6) -> WorkoutHistoryResponse:
    require_profile(profile_id, repository)
    _remember_exercise_names(profile_id, repository)
    sessions = _sessions(profile_id, repository)
    items = [
        WorkoutHistoryItem(
            session_id=session.id,
            performed_on=session.performed_on,
            workout_title=session.workout_title or "운동 세션",
            duration_minutes=session.duration_minutes,
            session_rpe=session.session_rpe,
            completed=session.completed,
            exercise_count=len(session.completed_exercise_ids),
            sets_completed=sum(len(_working_sets(item)) for item in session.exercise_performance),
            total_volume_kg=round(sum(_workout_volume(item) for item in session.exercise_performance), 1),
            exercises=[
                WorkoutHistoryExercise(name=item.exercise_name or "운동", sets=item.completed_sets or _working_sets(item), note=item.note)
                for item in session.exercise_performance
            ],
            note=session.note,
            energy=session.energy,
        )
        for session in reversed(sessions[-limit:])
    ]
    summary = "첫 운동을 기록하면 최근 수행과 볼륨 변화가 여기에 쌓여요."
    if items:
        summary = f"최근 {len(items)}회 운동을 기록했어요."
    return WorkoutHistoryResponse(profile_id=profile_id, total_sessions=len(sessions), sessions=items, summary=summary)


def estimated_1rm(item: ExercisePerformance) -> tuple[float, WorkoutSetLog] | None:
    """Epley, only up to 12 repetitions: longer sets say little about maximum strength."""
    best: tuple[float, WorkoutSetLog] | None = None
    for value in _working_sets(item):
        if not value.load_kg or not value.reps_completed or value.reps_completed > 12:
            continue
        estimate = value.load_kg if value.reps_completed == 1 else value.load_kg * (1 + value.reps_completed / 30)
        if best is None or estimate > best[0]:
            best = (round(estimate, 1), value)
    return best


def _new_records(performance: list[ExercisePerformance], prior: list[WorkoutSessionResponse]) -> list[str]:
    records: list[str] = []
    for item in performance:
        now = estimated_1rm(item)
        before = [
            value[0] for session in prior for old in session.exercise_performance
            if old.exercise_name == item.exercise_name and (value := estimated_1rm(old)) is not None
        ]
        # The first result is a starting point, not a record.
        if now is not None and before and now[0] > max(before):
            records.append(f"{item.exercise_name} 1회 최대 약 {now[0]:g}kg")
    return records


@one_connection
def training_stats(profile_id: str, *, repository: CoachRepository, end: date | None = None) -> TrainingStatsResponse:
    require_profile(profile_id, repository)
    _remember_exercise_names(profile_id, repository)
    end = end or korea_today()
    sessions = [item for item in _sessions(profile_id, repository) if item.performed_on <= end.isoformat()]

    def between(days_back: int) -> list[WorkoutSessionResponse]:
        first, last = end - timedelta(days=days_back + 6), end - timedelta(days=days_back)
        return [item for item in sessions if first.isoformat() <= item.performed_on <= last.isoformat()]

    week = between(0)
    parts: dict[BodyPart, BodyPartVolume] = {}
    for session in sessions:
        in_week = session in week
        for item in session.exercise_performance:
            part = _body_part(item)
            current = parts.get(part) or BodyPartVolume(body_part=part, sets=0, volume_kg=0)
            parts[part] = current.model_copy(update={
                "sets": current.sets + (len(_working_sets(item)) if in_week else 0),
                "volume_kg": round(current.volume_kg + (_workout_volume(item) if in_week else 0), 1),
                "last_trained_on": date.fromisoformat(session.performed_on),
            })
    streak = 0
    while between(streak * 7):
        streak += 1
    return TrainingStatsResponse(
        profile_id=profile_id,
        week_sessions=len(week),
        week_minutes=sum(item.duration_minutes for item in week),
        week_sets=sum(len(_working_sets(item)) for session in week for item in session.exercise_performance),
        week_volume_kg=_volume(week),
        previous_week_volume_kg=_volume(between(7)),
        active_weeks_in_a_row=streak,
        body_parts=[parts[part] for part in BODY_PARTS if part in parts],
        records=_exercise_records(sessions),
        trained_days=sorted({date.fromisoformat(item.performed_on) for item in sessions}),
        note=STATS_NOTE,
    )


def _volume(sessions: list[WorkoutSessionResponse]) -> float:
    return round(sum(_workout_volume(item) for session in sessions for item in session.exercise_performance), 1)


def _body_part(item: ExercisePerformance) -> BodyPart:
    known = find_by_name(item.exercise_name or "")
    return item.body_part or (known.body_part if known else "other")


def _exercise_records(sessions: list[WorkoutSessionResponse]) -> list[ExerciseRecord]:
    records: dict[str, ExerciseRecord] = {}
    for session in sessions:
        performed_on = date.fromisoformat(session.performed_on)
        for item in session.exercise_performance:
            best = estimated_1rm(item)
            if best is None or not item.exercise_name:
                continue
            estimate, best_set = best
            point = StrengthPoint(performed_on=performed_on, estimated_1rm_kg=estimate)
            old = records.get(item.exercise_name)
            if old is None:
                records[item.exercise_name] = ExerciseRecord(
                    name=item.exercise_name, body_part=_body_part(item), best_load_kg=best_set.load_kg, best_reps=best_set.reps_completed,
                    estimated_1rm_kg=estimate, achieved_on=performed_on, last_performed_on=performed_on, history=[point],
                )
                continue
            improved = estimate > old.estimated_1rm_kg
            records[item.exercise_name] = old.model_copy(update={
                "history": [*old.history, point][-20:],
                "last_performed_on": performed_on,
                **({"best_load_kg": best_set.load_kg, "best_reps": best_set.reps_completed, "estimated_1rm_kg": estimate, "achieved_on": performed_on} if improved else {}),
            })
    return sorted(records.values(), key=lambda item: item.last_performed_on, reverse=True)


def _equipment_mode(available_equipment: list[str]) -> str:
    if "gym" in available_equipment:
        return "gym"
    if "dumbbells" in available_equipment:
        return "dumbbells"
    return "bodyweight"


def _equipment_label(available_equipment: list[str]) -> str:
    labels = {"bodyweight": "맨몸", "dumbbells": "덤벨", "gym": "헬스장"}
    return ", ".join(labels[item] for item in available_equipment)


def _experience_label(experience_level: str) -> str:
    return {"beginner": "입문", "intermediate": "중급", "advanced": "숙련"}.get(experience_level, "입문")


def _exercise_limit(session_minutes: int, recovery_adjusted: bool) -> int:
    limit = 3 if session_minutes <= 35 else 4 if session_minutes < 80 else 5
    return max(3, limit - 1) if recovery_adjusted else limit


def _sets_adjustment(experience_level: str, session_minutes: int, recovery_adjusted: bool) -> int:
    adjustment = {"beginner": -1, "intermediate": 0, "advanced": 1}.get(experience_level, -1)
    if session_minutes <= 35:
        adjustment -= 1
    elif session_minutes >= 80:
        adjustment += 1
    if recovery_adjusted:
        adjustment -= 1
    return adjustment


def _target_rir(experience_level: str, recovery_adjusted: bool) -> int:
    target = {"beginner": 3, "intermediate": 2, "advanced": 1}.get(experience_level, 3)
    return min(4, target + 1) if recovery_adjusted else target


def _rest_seconds(experience_level: str, recovery_adjusted: bool) -> int:
    rest = {"beginner": 90, "intermediate": 120, "advanced": 150}.get(experience_level, 90)
    return min(180, rest + 30) if recovery_adjusted else rest


def _progression_rule(experience_level: str, recovery_adjusted: bool) -> str:
    if recovery_adjusted:
        return "최근 회복 기록이 낮아 이번 계획에서는 증량하지 않아요. 회복 신호가 돌아온 뒤 목표 반복 상단을 여유 있게 달성하면 중량을 2.5% 이내로 올려요."
    if experience_level == "beginner":
        return "같은 동작을 2회 연속 안정적으로 마치고 목표 반복 상단에서 3회 정도 여유가 남으면 가장 작은 단위로 중량을 올려요."
    if experience_level == "advanced":
        return "모든 세트에서 목표 반복 상단을 여유 1회로 달성하면 다음 운동에서 중량을 2.5-5% 올리고, 수행이 무너지면 이전 중량을 유지해요."
    return "모든 세트에서 목표 반복 상단을 여유 2회로 달성하면 다음 운동에서 중량을 2.5-5% 올려요."


def _goal_label(goal_type: str) -> str:
    return {
        "lose": "체지방 감량",
        "maintain": "현재 상태 유지",
        "gain": "근육량 증가",
        "recomp": "체성분 개선",
    }.get(goal_type, "개인 목표")


def _workout_day_specs(equipment_mode: str) -> list[tuple[str, str, list[tuple[str, int, str, str]]]]:
    if equipment_mode == "bodyweight":
        return [
            ("전신 A", "무릎 우세와 수평 밀기", [("템포 스쿼트", 3, "8-12회", "천천히 내려가 하체 동작 품질 확보"), ("인클라인 푸시업", 3, "8-15회", "난도를 조절할 수 있는 상체 밀기"), ("글루트 브리지", 3, "10-15회", "둔근과 골반 안정"), ("데드버그", 2, "8-10회/측", "허리에 부담을 낮춘 몸통 안정"), ("카프 레이즈", 2, "12-20회", "종아리 기초 볼륨")]),
            ("전신 B", "한쪽 하체와 등 뒤쪽", [("리버스 런지", 3, "8-12회/측", "좌우 하체 균형"), ("파이크 푸시업", 3, "6-12회", "맨몸 수직 밀기"), ("프론 Y-T 레이즈", 3, "8-12회", "등 상부와 견갑 움직임"), ("사이드 플랭크", 2, "20-40초/측", "측면 몸통 안정"), ("싱글 레그 브리지", 2, "8-12회/측", "둔근 좌우 조절")]),
            ("전신 C", "하체 볼륨과 밀기 조절", [("스플릿 스쿼트", 3, "8-12회/측", "기구 없이 하체 자극 확보"), ("푸시업", 3, "8-15회", "여유 2-3회를 남기는 상체 밀기"), ("힙 힌지 연습", 3, "10-15회", "등을 중립으로 유지하는 힌지 학습"), ("버드독", 2, "8-10회/측", "몸통과 골반 제어"), ("월싯", 2, "30-45초", "하체 등척성 지구력")]),
            ("상체 보완", "어깨와 견갑의 낮은 피로 볼륨", [("니 푸시업", 3, "10-15회", "부담을 낮춘 상체 밀기"), ("리버스 스노우 엔젤", 3, "10-15회", "후면 어깨와 등 상부"), ("스캡 푸시업", 3, "10-15회", "견갑 움직임 연습"), ("할로우 홀드", 2, "20-40초", "앞쪽 몸통 안정"), ("숄더 탭", 2, "8-12회/측", "어깨와 몸통 협응")]),
            ("기술과 회복", "낮은 피로의 전신 반복", [("박스 스쿼트", 3, "10-15회", "깊이를 통제하는 스쿼트"), ("월 푸시업", 3, "12-20회", "낮은 부담의 밀기"), ("프론 W 레이즈", 3, "10-15회", "등 상부 동작 품질"), ("글루트 브리지 홀드", 2, "20-40초", "둔근 등척성 제어"), ("호흡 데드버그", 2, "6-8회/측", "호흡과 몸통 안정")]),
        ]
    if equipment_mode == "dumbbells":
        return [
            ("전신 A", "스쿼트와 수평 밀기", [("고블릿 스쿼트", 3, "8-12회", "덤벨 한 개로 안전하게 하체 훈련"), ("덤벨 플로어 프레스", 3, "8-12회", "바닥에서 범위를 통제하는 가슴 운동"), ("원암 덤벨 로우", 3, "8-12회/측", "등 좌우 균형"), ("덤벨 루마니안 데드리프트", 2, "8-12회", "둔근과 햄스트링"), ("데드버그", 2, "8-10회/측", "몸통 안정")]),
            ("전신 B", "힌지와 수직 밀기", [("덤벨 루마니안 데드리프트", 3, "8-12회", "둔근과 햄스트링 강화"), ("덤벨 숄더프레스", 3, "8-12회", "어깨와 상체 밀기"), ("리버스 런지", 3, "8-10회/측", "좌우 하체 균형"), ("덤벨 풀오버", 2, "10-15회", "등과 몸통 협응"), ("수트케이스 홀드", 2, "30-45초/측", "측면 몸통 안정")]),
            ("전신 C", "하체 볼륨과 상체 균형", [("덤벨 스플릿 스쿼트", 3, "8-12회/측", "하체 좌우 볼륨"), ("인클라인 덤벨프레스", 3, "8-12회", "상부 가슴과 어깨"), ("체스트 서포티드 덤벨 로우", 3, "8-12회", "허리 부담을 낮춘 등 운동"), ("덤벨 레터럴 레이즈", 2, "12-20회", "측면 어깨 보완"), ("덤벨 카프 레이즈", 2, "12-20회", "종아리 볼륨")]),
            ("상체 보완", "등과 팔의 낮은 피로 볼륨", [("덤벨 플로어 프레스", 3, "10-15회", "통제된 상체 밀기"), ("덤벨 리버스 플라이", 3, "12-20회", "후면 어깨와 등 상부"), ("덤벨 컬", 2, "10-15회", "팔 굽힘 보완"), ("덤벨 트라이셉스 익스텐션", 2, "10-15회", "팔 폄 보완"), ("파머 캐리", 2, "30-60초", "그립과 몸통 안정")]),
            ("기술과 회복", "낮은 피로의 전신 반복", [("덤벨 박스 스쿼트", 3, "10-15회", "깊이를 통제하는 하체 운동"), ("뉴트럴 그립 플로어 프레스", 3, "10-15회", "어깨 부담을 낮춘 밀기"), ("덤벨 로우 정지 반복", 3, "8-12회/측", "등 수축 위치 제어"), ("덤벨 힙 브리지", 2, "10-15회", "둔근 반복 품질"), ("수트케이스 캐리", 2, "30-45초/측", "몸통 안정")]),
        ]
    return [
        ("전신 A", "스쿼트와 수평 밀기", [("스쿼트", 3, "6-10회", "하체 힘과 근육의 기본 동작"), ("벤치프레스", 3, "6-10회", "가슴과 삼두의 기본 밀기"), ("시티드 로우", 3, "8-12회", "등과 후면 어깨 균형"), ("플랭크", 2, "30-45초", "몸통 안정성"), ("레그 컬", 2, "10-15회", "햄스트링 보완")]),
        ("전신 B", "힌지와 수직 당기기", [("루마니안 데드리프트", 3, "6-10회", "둔근과 햄스트링 강화"), ("랫풀다운", 3, "8-12회", "등 너비와 견갑 움직임"), ("덤벨 숄더프레스", 3, "8-12회", "어깨와 상체 밀기"), ("불가리안 스플릿 스쿼트", 2, "8-10회/측", "좌우 하체 균형"), ("팔로프 프레스", 2, "10-12회/측", "회전에 저항하는 몸통 안정")]),
        ("전신 C", "하체 볼륨과 상체 균형", [("레그프레스", 3, "10-15회", "안정적인 하체 볼륨"), ("인클라인 덤벨프레스", 3, "8-12회", "상부 가슴과 어깨"), ("케이블 로우", 3, "8-12회", "등 중앙부와 자세 유지"), ("레터럴 레이즈", 2, "12-20회", "측면 어깨 보완"), ("스탠딩 카프 레이즈", 2, "12-20회", "종아리 볼륨")]),
        ("상체 보완", "약점 보완과 낮은 피로", [("푸시업", 3, "8-15회", "여유 2회를 남기는 상체 밀기"), ("케이블 하이 로우", 3, "10-15회", "등 상부와 견갑 제어"), ("케이블 컬", 2, "10-15회", "팔 굽힘 보완"), ("트라이셉스 프레스다운", 2, "10-15회", "팔 폄 보완"), ("케이블 외회전", 2, "12-20회", "어깨 회전근 보완")]),
        ("기술과 회복", "낮은 피로의 전신 반복", [("핵 스쿼트", 3, "10-15회", "안정적인 하체 반복"), ("체스트 프레스 머신", 3, "10-15회", "통제된 상체 밀기"), ("체스트 서포티드 로우", 3, "10-15회", "허리 부담을 낮춘 등 운동"), ("힙 쓰러스트", 2, "8-12회", "둔근 수축 제어"), ("케이블 데드버그", 2, "8-10회/측", "몸통 안정")]),
    ]


def _body_focus_exercise(equipment_mode: str, body_focus: list[str]) -> tuple[str, int, str, str] | None:
    focus_text = " ".join(body_focus)
    if not focus_text:
        return None
    if any(keyword in focus_text for keyword in ("등", "후면", "견갑")):
        return {
            "bodyweight": ("프론 Y-T 레이즈", 2, "8-12회", "최근 몸 체크인의 등·후면 어깨 훈련 초점 반영"),
            "dumbbells": ("덤벨 리버스 플라이", 2, "12-20회", "최근 몸 체크인의 등·후면 어깨 훈련 초점 반영"),
            "gym": ("리버스 펙덱", 2, "12-20회", "최근 몸 체크인의 등·후면 어깨 훈련 초점 반영"),
        }[equipment_mode]
    if any(keyword in focus_text for keyword in ("하체", "스쿼트", "둔근")):
        return {
            "bodyweight": ("스플릿 스쿼트", 2, "8-12회/측", "최근 몸 체크인의 하체 훈련 초점 반영"),
            "dumbbells": ("덤벨 스플릿 스쿼트", 2, "8-12회/측", "최근 몸 체크인의 하체 훈련 초점 반영"),
            "gym": ("레그프레스", 2, "10-15회", "최근 몸 체크인의 하체 훈련 초점 반영"),
        }[equipment_mode]
    if any(keyword in focus_text for keyword in ("코어", "몸통", "안정")):
        return {
            "bodyweight": ("데드버그", 2, "8-10회/측", "최근 몸 체크인의 몸통 안정 초점 반영"),
            "dumbbells": ("수트케이스 홀드", 2, "30-45초/측", "최근 몸 체크인의 몸통 안정 초점 반영"),
            "gym": ("팔로프 프레스", 2, "10-12회/측", "최근 몸 체크인의 몸통 안정 초점 반영"),
        }[equipment_mode]
    return None


def _next_exercise_target(
    exercise: WorkoutExercise,
    performance: ExercisePerformance,
    *,
    session_rpe: int | None,
    prior_sessions: list[WorkoutSessionResponse],
    recovery_adjusted: bool,
) -> tuple[str, float | None, int | None, str]:
    load = performance.load_kg
    reps = performance.reps_completed
    rep_range = _parse_rep_range(exercise.reps)
    known = find_by_name(exercise.name)
    if known and known.equipment == "bodyweight" and not load and reps and rep_range is not None:
        if reps < rep_range[1] and not recovery_adjusted and performance.effort != "hard":
            return "hold", None, max(rep_range[0], reps + 1), "맨몸 운동은 다음에 1회만 더 해 봐요."
        return "hold", None, max(rep_range[0], min(rep_range[1], reps)), (
            "목표 횟수를 채웠어요. 더 천천히 내려가거나 한 단계 어려운 동작으로 바꿔도 좋아요."
            if reps >= rep_range[1] and performance.effort != "hard" and not recovery_adjusted
            else "이번에는 같은 횟수를 편안하게 채우는 데 집중해요."
        )
    if load is None or load <= 0 or reps is None or rep_range is None:
        return (
            "collect_baseline",
            load,
            reps,
            "중량과 반복을 한 번 더 기록하면 수행 범위에 맞춘 다음 목표를 계산해요.",
        )

    lower, upper = rep_range
    if recovery_adjusted:
        return (
            "hold",
            load,
            min(upper, max(lower, reps)),
            "최근 회복 기록이 낮아 이번에는 증량하지 않고 같은 강도에서 동작 품질을 확인해요.",
        )

    if performance.effort == "hard" or (session_rpe is not None and session_rpe >= 9) or reps < lower:
        if performance.effort == "hard" and reps < lower:
            increment = _load_increment_kg(exercise.name)
            reduction = _round_up_to_increment(max(increment, load * 0.05), increment)
            reduced = max(0, round(load - reduction, 1))
            return (
                "reduce",
                reduced,
                lower,
                "목표 반복에 못 미쳤고 체감 난도가 높아 다음 세션은 가능한 중량 한 단계만 낮춰요.",
            )
        return (
            "hold",
            load,
            max(lower, min(upper, reps)),
            "오늘 체감 강도가 높아 중량을 유지하고 같은 범위를 더 안정적으로 완성해요.",
        )

    reached_top = len(_working_sets(performance)) >= exercise.sets and reps >= upper
    prior_top = _has_prior_top_set(exercise.name, upper, prior_sessions, load if performance.completed_sets is not None else None)
    if reached_top and (performance.effort == "easy" or prior_top):
        increment = _load_increment_kg(exercise.name)
        increase = _round_up_to_increment(max(increment, load * 0.025), increment)
        if increase / load > 0.15:
            return (
                "hold",
                load,
                upper,
                "사용 가능한 다음 중량의 증가 폭이 커서 이번에는 같은 중량과 반복을 한 번 더 확인해요.",
            )
        increased = round(load + increase, 1)
        return (
            "increase",
            increased,
            lower,
            "목표 반복 상단을 안정적으로 달성해 다음 세션은 가장 작은 단계로 증량해요.",
        )

    next_reps = min(upper, max(lower, reps + 1))
    return (
        "hold",
        load,
        next_reps,
        "중량은 유지하고 다음 세션에서 같은 동작의 반복을 1회 늘려요.",
    )


def _parse_rep_range(value: str) -> tuple[int, int] | None:
    match = re.match(r"^\s*(\d+)(?:-(\d+))?회", value)
    if match is None:
        return None
    lower = int(match.group(1))
    upper = int(match.group(2) or match.group(1))
    return lower, upper


def _load_increment_kg(exercise_name: str) -> float:
    if "덤벨" in exercise_name:
        return 2.0
    if any(keyword in exercise_name for keyword in ("스쿼트", "벤치프레스", "데드리프트", "프레스", "로우", "풀다운", "레그")):
        return 2.5
    return 1.0


def _round_up_to_increment(value: float, increment: float) -> float:
    return round(math.ceil(value / increment) * increment, 1)


def next_workout_day(plan: WorkoutPlanResponse | None, sessions: list[WorkoutSessionResponse]) -> WorkoutDay | None:
    """The plan day after the last one the user completed; own routines do not move the plan forward."""
    if not plan or not plan.days:
        return None
    positions = {day.id: index for index, day in enumerate(plan.days)}
    # By workout day, so entering yesterday's workout late does not move the plan back.
    ordered = sorted(sessions, key=lambda item: (item.performed_on, item.created_at))
    last = next((item for item in reversed(ordered) if item.completed and item.workout_day_id in positions), None)
    return plan.days[0] if last is None else plan.days[(positions[last.workout_day_id] + 1) % len(plan.days)]


_SPLITS: dict[str, dict[str, list[tuple[str, str, str]]]] = {
    "upper_lower": {
        "gym": [
            ("상체 A", "가슴과 등의 기본 동작", "벤치프레스|3|6-10회|가슴과 삼두의 기본 밀기;시티드 로우|3|8-12회|등과 후면 어깨 균형;덤벨 숄더프레스|3|8-12회|어깨와 상체 밀기;랫풀다운|3|8-12회|등 너비와 견갑 움직임;덤벨 컬|2|10-15회|팔 굽힘 보완"),
            ("하체 A", "스쿼트와 햄스트링", "스쿼트|3|6-10회|하체 힘의 기본 동작;루마니안 데드리프트|3|8-12회|둔근과 햄스트링;레그 컬|3|10-15회|햄스트링 보완;스탠딩 카프 레이즈|2|12-20회|종아리 볼륨;플랭크|2|30-45초|몸통 안정"),
            ("상체 B", "상부 가슴과 등 중앙", "인클라인 덤벨프레스|3|8-12회|상부 가슴과 어깨;케이블 로우|3|8-12회|등 중앙부;레터럴 레이즈|3|12-20회|측면 어깨;페이스 풀|2|12-20회|후면 어깨;트라이셉스 프레스다운|2|10-15회|팔 폄 보완"),
            ("하체 B", "둔근과 한쪽 다리", "레그프레스|3|10-15회|안정적인 하체 볼륨;힙 쓰러스트|3|8-12회|둔근 강화;불가리안 스플릿 스쿼트|2|8-10회/측|좌우 균형;레그 익스텐션|2|10-15회|허벅지 앞쪽 보완;팔로프 프레스|2|10-12회/측|몸통 안정"),
        ],
        "dumbbells": [
            ("상체 A", "수평 밀기와 당기기", "덤벨 플로어 프레스|3|8-12회|바닥에서 범위를 통제하는 가슴 운동;원암 덤벨 로우|3|8-12회/측|등 좌우 균형;덤벨 숄더프레스|3|8-12회|어깨와 상체 밀기;덤벨 리버스 플라이|2|12-20회|후면 어깨;덤벨 컬|2|10-15회|팔 굽힘 보완"),
            ("하체 A", "스쿼트와 힌지", "고블릿 스쿼트|3|8-12회|하체 기본 동작;덤벨 루마니안 데드리프트|3|8-12회|둔근과 햄스트링;리버스 런지|2|8-10회/측|좌우 균형;덤벨 카프 레이즈|2|12-20회|종아리 볼륨;데드버그|2|8-10회/측|몸통 안정"),
            ("상체 B", "상부 가슴과 어깨", "인클라인 덤벨프레스|3|8-12회|상부 가슴과 어깨;체스트 서포티드 덤벨 로우|3|8-12회|허리 부담을 낮춘 등 운동;덤벨 레터럴 레이즈|3|12-20회|측면 어깨;덤벨 풀오버|2|10-15회|등과 몸통 협응;덤벨 트라이셉스 익스텐션|2|10-15회|팔 폄 보완"),
            ("하체 B", "둔근과 한쪽 다리", "덤벨 스플릿 스쿼트|3|8-12회/측|하체 좌우 볼륨;덤벨 힙 브리지|3|10-15회|둔근 강화;덤벨 박스 스쿼트|2|10-15회|깊이를 통제하는 하체 운동;덤벨 카프 레이즈|2|12-20회|종아리 볼륨;수트케이스 홀드|2|30-45초/측|측면 몸통 안정"),
        ],
        "bodyweight": [
            ("상체 A", "수평 밀기와 등", "푸시업|3|8-15회|상체 밀기 기본;프론 Y-T 레이즈|3|8-12회|등 상부와 견갑;파이크 푸시업|3|6-12회|맨몸 수직 밀기;리버스 스노우 엔젤|2|10-15회|후면 어깨;플랭크|2|30-45초|몸통 안정"),
            ("하체 A", "스쿼트와 둔근", "템포 스쿼트|3|8-12회|천천히 내려가는 하체 운동;글루트 브리지|3|10-15회|둔근과 골반 안정;리버스 런지|3|8-12회/측|좌우 균형;카프 레이즈|2|12-20회|종아리 볼륨;데드버그|2|8-10회/측|몸통 안정"),
            ("상체 B", "좁은 밀기와 견갑", "클로즈그립 푸시업|3|6-12회|팔과 가슴;프론 W 레이즈|3|10-15회|등 상부 동작;숄더 탭|2|8-12회/측|어깨와 몸통 협응;스캡 푸시업|2|10-15회|견갑 움직임;할로우 홀드|2|20-40초|앞쪽 몸통"),
            ("하체 B", "한쪽 다리와 버티기", "스플릿 스쿼트|3|8-12회/측|하체 좌우 볼륨;싱글 레그 브리지|3|8-12회/측|둔근 좌우 조절;힙 힌지 연습|2|10-15회|등을 곧게 유지하는 힌지;월싯|2|30-45초|하체 버티기;사이드 플랭크|2|20-40초/측|측면 몸통"),
        ],
    },
    "push_pull_legs": {
        "gym": [
            ("밀기", "가슴·어깨·삼두", "벤치프레스|3|6-10회|가슴의 기본 밀기;덤벨 숄더프레스|3|8-12회|어깨 밀기;인클라인 덤벨프레스|3|8-12회|상부 가슴;레터럴 레이즈|2|12-20회|측면 어깨;트라이셉스 프레스다운|2|10-15회|팔 폄 보완"),
            ("당기기", "등·후면 어깨·이두", "랫풀다운|3|8-12회|등 너비;시티드 로우|3|8-12회|등 중앙부;원암 덤벨 로우|2|8-12회/측|등 좌우 균형;페이스 풀|2|12-20회|후면 어깨;바벨 컬|2|10-15회|팔 굽힘 보완"),
            ("하체", "허벅지·둔근·종아리", "스쿼트|3|6-10회|하체 기본 동작;루마니안 데드리프트|3|8-12회|둔근과 햄스트링;레그프레스|2|10-15회|안정적인 하체 볼륨;레그 컬|2|10-15회|햄스트링 보완;스탠딩 카프 레이즈|2|12-20회|종아리 볼륨"),
        ],
        "dumbbells": [
            ("밀기", "가슴·어깨·삼두", "덤벨 플로어 프레스|3|8-12회|가슴 밀기;덤벨 숄더프레스|3|8-12회|어깨 밀기;인클라인 덤벨프레스|2|8-12회|상부 가슴;덤벨 레터럴 레이즈|2|12-20회|측면 어깨;덤벨 트라이셉스 익스텐션|2|10-15회|팔 폄 보완"),
            ("당기기", "등·후면 어깨·이두", "원암 덤벨 로우|3|8-12회/측|등 좌우 균형;체스트 서포티드 덤벨 로우|3|8-12회|허리 부담을 낮춘 등 운동;덤벨 풀오버|2|10-15회|등과 몸통 협응;덤벨 리버스 플라이|2|12-20회|후면 어깨;해머 컬|2|10-15회|팔 굽힘 보완"),
            ("하체", "허벅지·둔근·종아리", "고블릿 스쿼트|3|8-12회|하체 기본 동작;덤벨 루마니안 데드리프트|3|8-12회|둔근과 햄스트링;덤벨 스플릿 스쿼트|2|8-12회/측|좌우 균형;덤벨 힙 브리지|2|10-15회|둔근 강화;덤벨 카프 레이즈|2|12-20회|종아리 볼륨"),
        ],
        "bodyweight": [
            ("밀기", "가슴·어깨·삼두", "푸시업|3|8-15회|상체 밀기 기본;파이크 푸시업|3|6-12회|어깨 밀기;클로즈그립 푸시업|2|6-12회|팔과 가슴;숄더 탭|2|8-12회/측|어깨와 몸통 협응;플랭크|2|30-45초|몸통 안정"),
            ("당기기", "등과 후면 어깨", "프론 Y-T 레이즈|3|8-12회|등 상부와 견갑;리버스 스노우 엔젤|3|10-15회|후면 어깨;프론 W 레이즈|3|10-15회|등 상부 동작;버드독|2|8-10회/측|몸통과 골반 제어;할로우 홀드|2|20-40초|앞쪽 몸통"),
            ("하체", "허벅지·둔근·종아리", "템포 스쿼트|3|8-12회|하체 기본 동작;스플릿 스쿼트|3|8-12회/측|좌우 균형;글루트 브리지|3|10-15회|둔근 강화;월싯|2|30-45초|하체 버티기;카프 레이즈|2|12-20회|종아리 볼륨"),
        ],
    },
}


def _split_day_specs(equipment_mode: str, split: str) -> list[tuple[str, str, list[tuple[str, int, str, str]]]]:
    if split == "full_body":
        return _workout_day_specs(equipment_mode)
    days = []
    for title, focus, raw in _SPLITS[split][equipment_mode]:
        rows = [row.split("|") for row in raw.split(";")]
        days.append((title, focus, [(name, int(sets), reps, rationale) for name, sets, reps, rationale in rows]))
    return days
