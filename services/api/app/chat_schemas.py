"""AI conversation and text meal estimates."""

from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.diary_schemas import MealNutrition, MealType

AI_POLICY_VERSION = "2026-12-24.2"
AI_RECIPIENT = "anthropic"


class MealEstimate(BaseModel):
    """An AI estimate the user still has to confirm; it is never saved on its own."""

    name: str = Field(min_length=1, max_length=120)
    meal_type: MealType
    calories_low: int = Field(ge=0, le=5000)
    calories_high: int = Field(ge=0, le=5000)
    nutrition: MealNutrition
    assumption: str = Field(max_length=300)

    @model_validator(mode="after")
    def ordered(self) -> MealEstimate:
        if not self.calories_low <= self.nutrition.calories_kcal <= self.calories_high:
            raise ValueError("estimate_range_invalid")
        return self


class MealEstimateRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    meal_type: MealType

    @field_validator("text")
    @classmethod
    def clean(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("text_required")
        return cleaned


class MealEstimateResponse(BaseModel):
    # None when the text does not describe food; `question` then says what is missing.
    estimate: MealEstimate | None
    question: str | None = None
    remaining_today: int = Field(ge=0)


class ChatMessage(BaseModel):
    id: str
    profile_id: str
    role: Literal["user", "assistant"]
    text: str
    status: Literal["complete", "interrupted"] = "complete"
    reply_to: str | None = None
    proposal: MealEstimate | None = None
    created_at: str


class ChatUsage(BaseModel):
    id: str
    profile_id: str
    created_at: str
    message_id: str | None = None
    # False while the answer is still being written.
    finished: bool = False


class AiConsent(BaseModel):
    id: str
    profile_id: str
    accepted: bool
    # Answers saved before the switch to Claude have no recipient; they named OpenAI.
    recipient: str = "openai"
    policy_version: str
    decided_at: str
    created_at: str


class AiConsentRequest(BaseModel):
    accepted: bool
    # The company the app named when it asked. Older apps do not send it.
    recipient: str | None = Field(default=None, max_length=40)


class ChatStateResponse(BaseModel):
    consented: bool
    daily_limit: int = Field(ge=0)
    used_today: int = Field(ge=0)
    messages: list[ChatMessage]
    # Replies whose proposed meal is in the diary now.
    saved_reply_ids: list[str] = Field(default_factory=list)


class ChatMessageRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    client_message_id: str = Field(min_length=1, max_length=180)
    logged_on: date | None = None

    @field_validator("message")
    @classmethod
    def clean(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("message_required")
        return cleaned
