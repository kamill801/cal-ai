"""Today's workout as the user decided it in chat, by button or in their own words."""

from __future__ import annotations

from datetime import date

from app.coach_schemas import CoachProfile, DayPlan, TodayWorkout, WorkoutPlanResponse
from app.services.coach_repository import CoachRepository, now_iso
from app.services.training import current_plan, next_workout_day, part_workout

DAY_PLAN_KIND = "day_plan"


def load_day_plan(profile_id: str, day: date, repository: CoachRepository) -> DayPlan:
    plan_id = f"day-plan-{profile_id}-{day.isoformat()}"
    return repository.get_record(profile_id, DAY_PLAN_KIND, plan_id, DayPlan) or DayPlan(
        id=plan_id, profile_id=profile_id, date=day.isoformat(), created_at=now_iso(),
    )


def save_day_plan(plan: DayPlan, repository: CoachRepository) -> DayPlan:
    return repository.replace_record(DAY_PLAN_KIND, plan)


def today_workout(plan: DayPlan, workout_plan: WorkoutPlanResponse | None, *, trained: bool = False) -> TodayWorkout | None:
    if trained:
        return TodayWorkout(status="done")
    if plan.resting:
        return TodayWorkout(status="rest")
    # A day of the regular plan is read fresh, so its targets follow the latest records.
    planned = next((item for item in workout_plan.days if item.id == plan.plan_day_id), None) if workout_plan and plan.plan_day_id else None
    day = planned or plan.workout
    if day is None and plan.workout_time is None:
        return None
    return TodayWorkout(status="planned" if day else "undecided", time=plan.workout_time, day=day, from_plan=planned is not None)


def decide_workout(
    profile: CoachProfile, plan: DayPlan, *, choice: str, time: str | None = None, message_id: str | None = None, repository: CoachRepository,
) -> tuple[DayPlan, TodayWorkout | None]:
    """`choice` is a body part, "plan" for the next day of the regular plan, "rest", or "undecided" when only the time is known."""
    changes: dict[str, object] = {"resting": choice == "rest", "workout_time": time or plan.workout_time}
    if choice == "rest":
        changes |= {"workout_time": None, "plan_day_id": None, "workout": None, "workout_message_id": None}
    elif choice != "undecided":
        next_day = next_workout_day(repository.get_workout_plan(profile.profile_id), repository.list_workout_sessions(profile.profile_id))
        follow = choice == "plan" and next_day is not None
        changes |= {
            "plan_day_id": next_day.id if follow else None,
            "workout": None if follow else part_workout(
                profile, "full_body" if choice == "plan" else choice, repository=repository, today=date.fromisoformat(plan.date),
            ),
            "workout_message_id": message_id,
        }
    updated = save_day_plan(plan.model_copy(update=changes), repository)
    return updated, today_workout(updated, current_plan(profile.profile_id, repository=repository))


def undo_workout(plan: DayPlan, repository: CoachRepository) -> DayPlan:
    return save_day_plan(plan.model_copy(update={
        "resting": False, "workout_time": None, "plan_day_id": None, "workout": None, "workout_message_id": None,
    }), repository)
