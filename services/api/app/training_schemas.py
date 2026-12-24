"""Exercise library, user routines and training statistics."""

from __future__ import annotations

import re
from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, field_validator

BodyPart = Literal["chest", "back", "shoulders", "arms", "legs", "glutes", "core", "cardio", "other"]
Equipment = Literal["gym", "dumbbells", "bodyweight", "machine", "cable", "kettlebell", "other"]
Measure = Literal["reps", "seconds", "minutes"]
# "8-12회", "10회", "30-45초", "20분", optionally per side.
REP_TARGET = r"^\d{1,3}(-\d{1,3})?(회|초|분)(/측)?$"
_GOAL_LIMITS = {"회": 100, "초": 600, "분": 240}


class CatalogExercise(BaseModel):
    id: str
    name: str
    body_part: BodyPart
    equipment: Equipment
    measure: Measure
    cues: list[str] = Field(default_factory=list)
    custom: bool = False


class CustomExerciseRequest(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    body_part: BodyPart
    equipment: Equipment = "other"
    measure: Measure = "reps"

    @field_validator("name")
    @classmethod
    def clean(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("exercise_name_required")
        return cleaned


class CustomExercise(CatalogExercise):
    profile_id: str
    created_at: str


class ExerciseLibraryResponse(BaseModel):
    exercises: list[CatalogExercise]


class RoutineExerciseInput(BaseModel):
    # Keeping an existing id keeps that exercise's history and next target.
    id: str | None = Field(default=None, min_length=1, max_length=180)
    catalog_id: str = Field(min_length=1, max_length=180)
    sets: int = Field(ge=1, le=10)
    reps: str = Field(pattern=REP_TARGET)
    rest_seconds: int = Field(default=90, ge=0, le=600)
    note: str | None = Field(default=None, max_length=200)

    @field_validator("reps")
    @classmethod
    def recordable(cls, value: str) -> str:
        # Same limits as one recorded set, so every goal can actually be logged.
        unit = next(key for key in _GOAL_LIMITS if key in value)
        if not all(1 <= int(number) <= _GOAL_LIMITS[unit] for number in re.findall(r"\d+", value)):
            raise ValueError("exercise_goal_out_of_range")
        return value


class RoutineRequest(BaseModel):
    title: str = Field(min_length=1, max_length=40)
    exercises: list[RoutineExerciseInput] = Field(min_length=1, max_length=15)
    # A retried request with the same key does not add a second record.
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=180)

    @field_validator("title")
    @classmethod
    def clean(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("routine_title_required")
        return cleaned


class TrainingEnergyRange(BaseModel):
    """A range, because the app cannot measure how hard the body actually worked."""

    low_kcal: int = Field(ge=0)
    high_kcal: int = Field(ge=0)


class WorkoutPlanOptions(BaseModel):
    """Omitted fields fall back to the user's onboarding answers."""

    days_per_week: int | None = Field(default=None, ge=1, le=6)
    session_minutes: int | None = Field(default=None, ge=20, le=120)
    equipment: Literal["bodyweight", "dumbbells", "gym"] | None = None
    split: Literal["full_body", "upper_lower", "push_pull_legs"] = "full_body"


class BodyPartVolume(BaseModel):
    body_part: BodyPart
    sets: int = Field(ge=0)
    volume_kg: float = Field(ge=0)
    last_trained_on: date | None = None


class StrengthPoint(BaseModel):
    performed_on: date
    estimated_1rm_kg: float


class ExerciseRecord(BaseModel):
    name: str
    body_part: BodyPart
    best_load_kg: float
    best_reps: int
    estimated_1rm_kg: float
    achieved_on: date
    last_performed_on: date
    history: list[StrengthPoint]


class TrainingStatsResponse(BaseModel):
    profile_id: str
    week_sessions: int = Field(ge=0)
    week_minutes: int = Field(ge=0)
    week_sets: int = Field(ge=0)
    week_volume_kg: float = Field(ge=0)
    previous_week_volume_kg: float = Field(ge=0)
    active_weeks_in_a_row: int = Field(ge=0)
    body_parts: list[BodyPartVolume]
    records: list[ExerciseRecord]
    trained_days: list[date]
    note: str
