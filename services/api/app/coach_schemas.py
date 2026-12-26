from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.diary_schemas import FastingRecord, WaterDay
from app.schemas import DashboardMeal, NutritionTarget, StoredOnboardingData
from app.training_schemas import BodyPart, RoutineExerciseInput, TrainingEnergyRange


class CoachProfile(BaseModel):
    profile_id: str
    owner_id: str | None = None
    onboarding: StoredOnboardingData
    target: NutritionTarget
    created_at: str
    # Weight changes before this say nothing about the current target.
    target_updated_at: str | None = None


class NutritionSnapshot(BaseModel):
    target: NutritionTarget
    consumed: NutritionTarget
    remaining: NutritionTarget
    protein_progress: float = Field(ge=0)
    guidance: str


class TrainingSnapshot(BaseModel):
    planned_sessions: int = Field(ge=0)
    completed_sessions: int = Field(ge=0)
    completed_this_week: int = Field(default=0, ge=0)
    next_workout_title: str | None = None
    next_workout_day_id: str | None = None
    recovery_message: str
    today: TodayWorkout | None = None


class CoachNextAction(BaseModel):
    type: Literal["log_meal", "start_workout", "check_in", "recover"]
    title: str
    detail: str


class CoachDashboardResponse(BaseModel):
    profile_id: str
    date: str
    nutrition: NutritionSnapshot
    training: TrainingSnapshot
    meals: list[DashboardMeal]
    next_action: CoachNextAction
    water: WaterDay = Field(default_factory=lambda: WaterDay(goal_ml=2000, total_ml=0))
    fasting: FastingRecord | None = None
    # Whether the one-time AI notice was accepted, so the app knows before opening the camera.
    ai_consented: bool = False


class ProfileDeletionResponse(BaseModel):
    profile_id: str
    status: Literal["deleted"]
    deleted_images: int = Field(ge=0)
    deleted_meal_logs: int = Field(ge=0)


class WeightLogRequest(BaseModel):
    logged_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    weight_kg: float = Field(ge=30, le=250)


class WeightLogResponse(WeightLogRequest):
    id: str
    profile_id: str
    created_at: str


class WellnessCheckInRequest(BaseModel):
    logged_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    energy: int = Field(ge=1, le=5)
    sleep_quality: int = Field(ge=1, le=5)
    soreness: int = Field(ge=1, le=5)
    note: str | None = Field(default=None, max_length=500)


class WellnessCheckInResponse(WellnessCheckInRequest):
    id: str
    profile_id: str
    created_at: str


class BodyCheckInRequest(BaseModel):
    captured_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    image_upload_id: str = Field(min_length=1, max_length=180)
    view: Literal["front", "side", "back"]
    consent_to_ai_analysis: Literal[True]


class BodyObservation(BaseModel):
    title: str
    detail: str


class BodyCheckInAnalysis(BaseModel):
    # "openai" stays readable for check-ins saved before the switch to Claude.
    provider: Literal["mock", "openai", "anthropic"]
    confidence: Literal["limited"]
    capture_quality: Literal["good", "retake_recommended"]
    observations: list[BodyObservation]
    training_focus: list[str]
    comparison_note: str
    safety_note: str


class BodyAnalysisConsent(BaseModel):
    consented_at: str
    provider: Literal["mock", "openai", "anthropic"]
    model: str
    policy_version: str


class BodyCheckInResponse(BaseModel):
    id: str
    profile_id: str
    captured_on: str
    image_upload_id: str
    view: Literal["front", "side", "back"]
    analysis: BodyCheckInAnalysis
    consent: BodyAnalysisConsent | None = None
    created_at: str


class WorkoutSetLog(BaseModel):
    set_number: int = Field(ge=1, le=20)
    reps_completed: int | None = Field(default=None, ge=1, le=100)
    # Holds are seconds; cardio is stored in the same unit, up to four hours.
    duration_seconds: int | None = Field(default=None, ge=1, le=14_400)
    load_kg: float | None = Field(default=None, ge=0, le=500)
    distance_km: float | None = Field(default=None, ge=0, le=200)
    set_type: Literal["normal", "warmup", "drop", "failure"] = "normal"

    @model_validator(mode="after")
    def validate_measure(self) -> WorkoutSetLog:
        if self.reps_completed is not None and self.duration_seconds is not None:
            raise ValueError("A set can record repetitions or seconds, not both.")
        return self


class ExercisePerformanceSnapshot(BaseModel):
    sets_completed: int = Field(ge=0, le=20)
    reps_completed: int | None = Field(default=None, ge=0, le=100)
    load_kg: float | None = Field(default=None, ge=0, le=500)
    effort: Literal["easy", "on_target", "hard"] | None = None
    completed_sets: list[WorkoutSetLog] | None = Field(default=None, max_length=20)
    performed_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


class WorkoutExercise(BaseModel):
    id: str
    name: str
    sets: int = Field(ge=1, le=10)
    reps: str
    target_rir: int = Field(ge=0, le=5)
    rest_seconds: int = Field(ge=0, le=600)
    rationale: str
    catalog_id: str | None = None
    body_part: BodyPart | None = None
    note: str | None = Field(default=None, max_length=200)
    last_performance: ExercisePerformanceSnapshot | None = None
    progression_action: Literal["collect_baseline", "increase", "hold", "reduce"] = "collect_baseline"
    # Wider than what can be recorded: a saved plan that cannot be read back locks the user out.
    recommended_load_kg: float | None = Field(default=None, ge=0, le=600)
    recommended_reps: int | None = Field(default=None, ge=1, le=999)
    recommendation_reason: str = "첫 수행 기록을 남기면 다음 목표를 계산해요."


class WorkoutDay(BaseModel):
    id: str
    title: str
    focus: str
    exercises: list[WorkoutExercise]


class TodayWorkout(BaseModel):
    """What the user decided about one day's workout."""

    status: Literal["undecided", "planned", "rest", "done"]
    # "morning", "afternoon", "evening" or a clock time such as "19:30".
    time: str | None = None
    day: WorkoutDay | None = None
    from_plan: bool = False


class DayPlan(BaseModel):
    """One day's workout decision and which questions the app already asked that day."""

    id: str
    profile_id: str
    date: str
    created_at: str
    resting: bool = False
    workout_time: str | None = None
    plan_day_id: str | None = None
    workout: WorkoutDay | None = None
    workout_message_id: str | None = None
    asked: list[str] = Field(default_factory=list)
    open_question_id: str | None = None


class WorkoutPlanResponse(BaseModel):
    id: str
    profile_id: str
    goal_type: str
    days_per_week: int = Field(ge=1, le=6)
    session_minutes: int
    days: list[WorkoutDay]
    personalization_basis: list[str]
    progression_rule: str
    safety_note: str
    generated_at: str


class ExercisePerformance(BaseModel):
    exercise_id: str = Field(min_length=1, max_length=180)
    sets_completed: int = Field(ge=0, le=20)
    reps_completed: int | None = Field(default=None, ge=0, le=100)
    load_kg: float | None = Field(default=None, ge=0, le=500)
    effort: Literal["easy", "on_target", "hard"] | None = "on_target"
    completed_sets: list[WorkoutSetLog] | None = Field(default=None, min_length=1, max_length=20)
    note: str | None = Field(default=None, max_length=300)
    # Filled by the server so history survives a new plan or an edited routine.
    exercise_name: str | None = Field(default=None, max_length=120)
    body_part: BodyPart | None = None

    @model_validator(mode="after")
    def validate_set_count(self) -> ExercisePerformance:
        if self.completed_sets is not None:
            numbers = {item.set_number for item in self.completed_sets}
            if len(numbers) != len(self.completed_sets) or len(numbers) != self.sets_completed:
                raise ValueError("Set numbers must be unique and match sets completed.")
        return self


class WorkoutSessionRequest(BaseModel):
    plan_id: str = Field(min_length=1, max_length=180)
    workout_day_id: str = Field(min_length=1, max_length=180)
    performed_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    duration_minutes: int = Field(ge=1, le=240)
    completed_exercise_ids: list[str]
    exercise_performance: list[ExercisePerformance] = Field(default_factory=list)
    session_rpe: int | None = Field(default=None, ge=1, le=10)
    note: str | None = Field(default=None, max_length=500)
    # Exercises swapped in or added during this session only; the saved routine stays as it was.
    session_exercises: list[RoutineExerciseInput] = Field(default_factory=list, max_length=15)
    # Names a workout that belongs to no plan or routine, such as one made in chat.
    session_title: str | None = Field(default=None, min_length=1, max_length=40)
    # A retried save returns the first record instead of logging the workout twice.
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=180)


class WorkoutSessionResponse(WorkoutSessionRequest):
    id: str
    profile_id: str
    completed: bool
    feedback: str
    created_at: str
    workout_title: str | None = None
    new_records: list[str] = Field(default_factory=list)
    energy: TrainingEnergyRange | None = None


class WorkoutRoutine(BaseModel):
    id: str
    profile_id: str
    title: str
    exercises: list[WorkoutExercise]
    last_performed_on: str | None = None
    created_at: str


class WorkoutRoutinesResponse(BaseModel):
    # Send this as plan_id when logging a session from one of these routines.
    plan_id: str
    routines: list[WorkoutRoutine]


class WorkoutHistoryExercise(BaseModel):
    name: str
    sets: list[WorkoutSetLog]
    note: str | None = None


class WorkoutHistoryItem(BaseModel):
    session_id: str
    performed_on: str
    workout_title: str
    duration_minutes: int
    session_rpe: int | None = None
    completed: bool
    exercise_count: int = Field(ge=0)
    sets_completed: int = Field(default=0, ge=0)
    total_volume_kg: float = Field(ge=0)
    exercises: list[WorkoutHistoryExercise] = Field(default_factory=list)
    note: str | None = None
    energy: TrainingEnergyRange | None = None


class WorkoutHistoryResponse(BaseModel):
    profile_id: str
    total_sessions: int = Field(ge=0)
    sessions: list[WorkoutHistoryItem]
    summary: str


class MealLogSummary(BaseModel):
    id: str
    profile_id: str
    logged_on: str
    name: str
    meal_type: Literal["breakfast", "lunch", "dinner", "snack"]
    nutrition: NutritionTarget
    confidence_label: Literal["high", "medium_high", "medium", "low", "manual"]
    created_at: str


class MealLogHistoryResponse(BaseModel):
    profile_id: str
    meals: list[MealLogSummary]


class RepeatMealLogRequest(BaseModel):
    logged_on: date
    # A retried request with the same key does not add a second record.
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=180)


class MealLogDeleteResponse(BaseModel):
    meal_log_id: str
    status: Literal["deleted"]


class TargetAdjustmentSuggestion(BaseModel):
    status: Literal["insufficient_data", "no_change", "suggested"]
    calorie_delta: int
    proposed_calories_kcal: int | None
    reason: str
    requires_confirmation: bool


MAX_PROGRESS_WEIGHT_DAYS = 90


class ProgressWeightPoint(BaseModel):
    logged_on: date
    weight_kg: float = Field(ge=30, le=250)


class ProgressResponse(BaseModel):
    profile_id: str
    latest_weight_kg: float | None
    weight_change_kg: float | None
    latest_wellness: WellnessCheckInResponse | None
    body_check_ins: list[BodyCheckInResponse]
    workouts_completed: int
    target_adjustment: TargetAdjustmentSuggestion
    weight_history: list[ProgressWeightPoint] = Field(
        default_factory=list, max_length=MAX_PROGRESS_WEIGHT_DAYS
    )


class WeeklyCoachEvidence(BaseModel):
    meals_logged: int = Field(ge=0)
    workouts_completed: int = Field(ge=0)
    weight_logs: int = Field(ge=0)
    wellness_check_ins: int = Field(ge=0)
    body_check_ins: int = Field(ge=0)


class WeeklyCoachResponse(BaseModel):
    profile_id: str
    score: int = Field(ge=0, le=100)
    headline: str
    wins: list[str]
    focus_items: list[str]
    next_week_actions: list[str]
    evidence: WeeklyCoachEvidence
    safety_note: str
