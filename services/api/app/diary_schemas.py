"""Daily diary records that do not come from a photo: typed meals, water, fasting, favourites."""

from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import AwareDatetime, BaseModel, Field, field_validator, model_validator

from app.schemas import NutritionTarget, StoredOnboardingData

MealType = Literal["breakfast", "lunch", "dinner", "snack"]
MealSource = Literal["manual", "ai_text", "ai_chat", "favorite", "repeat"]
CLOCK = r"^([01]\d|2[0-3]):[0-5]\d$"


class MealNutrition(BaseModel):
    calories_kcal: int = Field(ge=0, le=5000)
    protein_g: int = Field(ge=0, le=500)
    carbs_g: int = Field(ge=0, le=800)
    fat_g: int = Field(ge=0, le=500)


def _clean_name(value: str) -> str:
    cleaned = " ".join(value.split())
    if not cleaned:
        raise ValueError("meal_name_required")
    return cleaned


class DirectMealRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    meal_type: MealType
    nutrition: MealNutrition
    logged_on: date
    eaten_at: str | None = Field(default=None, pattern=CLOCK)
    source: MealSource = "manual"
    idempotency_key: str = Field(min_length=1, max_length=180)
    # The AI chat reply whose proposal this meal records, so the chat can show it as saved.
    chat_reply_id: str | None = Field(default=None, max_length=180)

    _name = field_validator("name")(_clean_name)


class DirectMeal(BaseModel):
    id: str
    profile_id: str
    name: str
    meal_type: MealType
    nutrition: NutritionTarget
    logged_on: date
    eaten_at: str | None = None
    source: MealSource
    chat_reply_id: str | None = None
    created_at: str


class MealUpdateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    meal_type: MealType
    nutrition: MealNutrition
    logged_on: date
    eaten_at: str | None = Field(default=None, pattern=CLOCK)

    _name = field_validator("name")(_clean_name)


class FavoriteMealRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    nutrition: MealNutrition

    _name = field_validator("name")(_clean_name)


class FavoriteMeal(BaseModel):
    id: str
    profile_id: str
    name: str
    nutrition: NutritionTarget
    created_at: str


class FrequentMeal(BaseModel):
    name: str
    nutrition: NutritionTarget
    times_logged: int = Field(ge=1)
    last_logged_on: date


class MealLibraryResponse(BaseModel):
    favorites: list[FavoriteMeal]
    frequent: list[FrequentMeal]


class WaterLogRequest(BaseModel):
    logged_on: date
    amount_ml: int = Field(ge=10, le=2000)
    # A retried request with the same key does not add a second record.
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=180)


class WaterLog(BaseModel):
    id: str
    profile_id: str
    logged_on: date
    amount_ml: int
    created_at: str


class WaterDay(BaseModel):
    goal_ml: int
    total_ml: int
    last_log_id: str | None = None


class DiaryPreferences(BaseModel):
    id: str
    profile_id: str
    water_goal_ml: int = Field(default=2000, ge=500, le=4000)
    created_at: str


class WaterGoalRequest(BaseModel):
    water_goal_ml: int = Field(ge=500, le=4000)


class FastingStartRequest(BaseModel):
    started_at: AwareDatetime
    # Longer fasts are not offered: the app is not a medical fasting tool.
    target_hours: int = Field(ge=10, le=18)


class FastingUpdateRequest(BaseModel):
    started_at: AwareDatetime
    ended_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def ordered(self) -> FastingUpdateRequest:
        if self.ended_at is not None and self.ended_at <= self.started_at:
            raise ValueError("fasting_end_before_start")
        return self


class FastingRecord(BaseModel):
    id: str
    profile_id: str
    started_at: str
    target_hours: int
    ended_at: str | None = None
    created_at: str


class FastingResponse(BaseModel):
    current: FastingRecord | None
    recent: list[FastingRecord]
    safety_note: str


class DayNutrition(BaseModel):
    logged_on: date
    nutrition: NutritionTarget
    meals_logged: int = Field(ge=0)
    water_ml: int = Field(ge=0)


class NutritionTrendResponse(BaseModel):
    profile_id: str
    target: NutritionTarget
    days: list[DayNutrition]
    days_logged: int = Field(ge=0)
    # Averages cover logged days only, so a missed day never reads as eating nothing.
    average: NutritionTarget | None
    previous_average: NutritionTarget | None
    days_on_target: int = Field(ge=0)
    summary: str


class TargetUpdateRequest(BaseModel):
    calories_kcal: int = Field(ge=1200, le=4500)
    protein_g: int = Field(ge=20, le=400)
    carbs_g: int = Field(ge=20, le=700)
    fat_g: int = Field(ge=20, le=250)

    @model_validator(mode="after")
    def macros_match_calories(self) -> TargetUpdateRequest:
        from_macros = self.protein_g * 4 + self.carbs_g * 4 + self.fat_g * 9
        if abs(from_macros - self.calories_kcal) > max(150, self.calories_kcal * 0.1):
            raise ValueError("target_macros_mismatch")
        return self


class ProfileSettingsResponse(BaseModel):
    profile_id: str
    onboarding: StoredOnboardingData
    target: NutritionTarget
    # What the app would suggest for these answers; the user decides whether to use it.
    suggested_target: NutritionTarget
    water_goal_ml: int
    warnings: list[str] = Field(default_factory=list)
