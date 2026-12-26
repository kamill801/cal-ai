from __future__ import annotations

from datetime import date
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator


class GoalType(StrEnum):
    lose = "lose"
    maintain = "maintain"
    gain = "gain"
    recomp = "recomp"


class ActivityLevel(StrEnum):
    sedentary = "sedentary"
    light = "light"
    moderate = "moderate"
    high = "high"
    athlete = "athlete"


class StoredOnboardingData(BaseModel):
    # Legacy profiles must remain readable; new requests use the stricter subclass.
    age: int = Field(ge=14, le=100)
    sex: Literal["male", "female", "other"]
    height_cm: float = Field(ge=100, le=230)
    current_weight_kg: float = Field(ge=30, le=250)
    target_weight_kg: float | None = Field(default=None, ge=30, le=250)
    goal_type: GoalType
    activity_level: ActivityLevel
    training_frequency: Literal["none", "1-2", "3-4", "5+"] | None = None
    experience_level: Literal["beginner", "intermediate", "advanced"] = "beginner"
    available_equipment: list[Literal["bodyweight", "dumbbells", "gym"]] = Field(default_factory=lambda: ["gym"], min_length=1)
    session_minutes: int = Field(default=60, ge=20, le=120)


class OnboardingRequest(StoredOnboardingData):
    age: int = Field(ge=18, le=100)


class NutritionTarget(BaseModel):
    calories_kcal: int
    protein_g: int
    carbs_g: int
    fat_g: int


class OnboardingResponse(BaseModel):
    profile_id: UUID
    target: NutritionTarget
    warnings: list[str]


class HealthResponse(BaseModel):
    status: Literal["ok"]
    service: str


class ReadyDependencyResponse(BaseModel):
    status: Literal["ok", "degraded", "disabled", "misconfigured"]
    provider: str
    message: str | None = None


class ReadyResponse(BaseModel):
    status: Literal["ok", "degraded"]
    service: str
    database: ReadyDependencyResponse
    storage: ReadyDependencyResponse
    ai: ReadyDependencyResponse
    body_ai: ReadyDependencyResponse
    auth: ReadyDependencyResponse
    admin: ReadyDependencyResponse


class RetentionCleanupResponse(BaseModel):
    status: Literal["ok"]
    deleted_images: int = Field(ge=0)


class ApiErrorDetail(BaseModel):
    code: str
    message: str
    retryable: bool
    kind: Literal["provider", "validation", "not_found", "server", "unknown"]


class ImageUploadRequest(BaseModel):
    local_asset_id: str = Field(min_length=1, max_length=120)
    file_name: str = Field(min_length=1, max_length=180)
    content_type: str = Field(min_length=1, max_length=64)
    byte_size: int = Field(gt=0)
    simulate_failure: bool = False


class ImageUploadResponse(BaseModel):
    image_upload_id: str
    image_reference: str
    status: Literal["ready"]


class ImageUploadPresignRequest(BaseModel):
    local_asset_id: str = Field(min_length=1, max_length=120)
    file_name: str = Field(min_length=1, max_length=180)
    content_type: str = Field(min_length=1, max_length=64)
    byte_size: int = Field(gt=0)


class ImageUploadPresignResponse(BaseModel):
    image_upload_id: str
    object_key: str
    upload_url: str
    headers: dict[str, str]
    expires_at: str
    max_bytes: int
    soft_limit_bytes: int
    soft_limit_exceeded: bool
    ttl_days: int


class ImageUploadCompleteRequest(BaseModel):
    image_upload_id: str = Field(min_length=1, max_length=180)
    object_key: str = Field(min_length=1, max_length=512)
    local_asset_id: str = Field(default="mobile-upload", min_length=1, max_length=120)
    file_name: str = Field(min_length=1, max_length=180)
    content_type: str = Field(min_length=1, max_length=64)
    byte_size: int = Field(gt=0)
    etag: str | None = Field(default=None, max_length=180)


class DashboardMeal(BaseModel):
    id: str
    name: str
    meal_type: Literal["breakfast", "lunch", "dinner", "snack"]
    calories_kcal: int
    confidence_label: Literal["high", "medium_high", "medium", "low", "manual"]
    nutrition: NutritionTarget | None = None
    eaten_at: str | None = None


class NutrientGap(BaseModel):
    nutrient: Literal["protein_g", "carbs_g", "fat_g", "calories_kcal"]
    amount: int
    severity: Literal["low", "medium", "high"]


class NextMealGuidance(BaseModel):
    deficits: list[NutrientGap]
    excesses: list[NutrientGap]
    menu_type_recommendations: list[str]
    explanation: str


class DashboardTodayResponse(BaseModel):
    date: str
    target: NutritionTarget
    consumed: NutritionTarget
    next_meal_guidance: NextMealGuidance
    meals: list[DashboardMeal]


class CalorieRange(BaseModel):
    low: int = Field(ge=0)
    midpoint: int = Field(ge=0)
    high: int = Field(ge=0)

    @model_validator(mode="after")
    def ordered(self) -> CalorieRange:
        if not self.low <= self.midpoint <= self.high:
            raise ValueError("calorie_range_unordered")
        return self


class NutritionEstimate(BaseModel):
    calories_kcal: int = Field(ge=0)
    calorie_range: CalorieRange
    protein_g: int = Field(ge=0)
    carbs_g: int = Field(ge=0)
    fat_g: int = Field(ge=0)

    @model_validator(mode="after")
    def consistent_midpoint(self) -> NutritionEstimate:
        if self.calories_kcal != self.calorie_range.midpoint:
            raise ValueError("calorie_midpoint_mismatch")
        return self


class AnalysisSummary(NutritionEstimate):
    confidence: float = Field(ge=0, le=1)
    confidence_label: Literal["high", "medium_high", "medium", "low", "manual"]
    confidence_group: Literal["certain", "estimated", "needs_check", "manual"]


class DetectedFoodItem(BaseModel):
    id: str
    name: str
    assumption_label: str
    confidence_label: Literal["high", "medium_high", "medium", "low", "manual"]


class ClarificationOption(BaseModel):
    label: str
    value: str
    helper_text: str | None = None
    # Older persisted jobs remain readable; never invent a correction if this is absent.
    nutrition_estimate: NutritionEstimate | None = None


class ClarificationQuestion(BaseModel):
    question_key: str
    question: str
    helper_text: str
    type: Literal["single_choice"]
    options: list[ClarificationOption]


class AnalysisResult(BaseModel):
    id: str
    meal_name: str
    meal_type: Literal["breakfast", "lunch", "dinner", "snack"]
    stage_text: str
    summary: AnalysisSummary
    detected_foods: list[DetectedFoodItem]
    uncertainty_reasons: list[str]
    primary_explanation: str
    clarification_question: ClarificationQuestion | None = None


class AnalysisJobRequest(BaseModel):
    image_upload_id: str = Field(min_length=1, max_length=180)
    profile_id: str | None = Field(default=None, min_length=1, max_length=180)
    meal_type: Literal["breakfast", "lunch", "dinner", "snack"] = "lunch"
    optional_note: str | None = None


class AnalysisJobCreateResponse(BaseModel):
    analysis_job_id: str
    status: Literal["queued"]


class AnalysisJobError(BaseModel):
    code: str
    message: str


class AnalysisJobResponse(BaseModel):
    id: str
    status: Literal["queued", "analyzing", "needs_clarification", "completed", "failed"]
    result: AnalysisResult | None = None
    error: AnalysisJobError | None = None


class ClarificationAnswer(BaseModel):
    question_key: str
    value: str


class ClarificationRequest(BaseModel):
    answers: list[ClarificationAnswer]


class RangeNarrowingResponse(BaseModel):
    before: CalorieRange
    after: CalorieRange
    copy_text: str = Field(serialization_alias="copy", validation_alias="copy")


class ClarificationResponse(BaseModel):
    status: Literal["completed"]
    result: AnalysisResult
    range_narrowing: RangeNarrowingResponse | None = None


class MealNutritionOverride(BaseModel):
    meal_name: str | None = Field(default=None, min_length=1, max_length=120)
    calories_kcal: int = Field(ge=1, le=5000)
    protein_g: int = Field(ge=0, le=500)
    carbs_g: int = Field(ge=0, le=800)
    fat_g: int = Field(ge=0, le=500)


class MealLogRequest(BaseModel):
    analysis_job_id: str
    result_id: str
    clarification_value: Literal["half_bowl", "one_bowl", "large_bowl", "unknown"]
    profile_id: str | None = Field(default=None, min_length=1, max_length=180)
    logged_on: date | None = None
    nutrition_override: MealNutritionOverride | None = None
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=180)


class SavedImpactResponse(BaseModel):
    confirmation: str
    # The new diary entry, so the app can undo or change it. Missing in records saved before this field.
    meal_log_id: str | None = None
    remaining_calories_kcal: int
    next_meal_suggestion: str
    dashboard: DashboardTodayResponse
