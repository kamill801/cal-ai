from __future__ import annotations

import json
import os
import time
from typing import Protocol

from pydantic import ValidationError

from app.coach_schemas import BodyCheckInAnalysis
from app.services.ai_errors import AnalysisProviderConfigurationError, StructuredOutputMalformedError
from app.services.claude import Connect, ask_json, claude_settings, create_client, photo_block

BODY_ANALYSIS_SECONDS = 45

FORBIDDEN_BODY_INFERENCE_TERMS = (
    "체지방",
    "비만",
    "질환",
    "진단",
    "당뇨",
    "고혈압",
    "통증 원인",
    "매력",
    "외모 점수",
    "못생",
    "예쁘",
    "나이",
    "연령",
    "인종",
    "민족",
    "신원",
    "임신",
    "body fat",
    "obese",
    "diagnosis",
    "disease",
    "attractive",
    "ethnicity",
    "identity",
    "pregnant",
)
BODY_ANALYSIS_SAFETY_NOTE = "사진만으로 체지방률, 질환, 통증 원인, 외모나 신원을 판단하지 않아요. 통증이 있으면 전문가와 상의해 주세요."


class BodyAnalysisProvider(Protocol):
    name: str
    model_name: str

    def analyze(self, *, image_reference: str, view: str, has_previous: bool) -> BodyCheckInAnalysis: ...


class MockBodyAnalysisProvider:
    name = "mock"
    model_name = "deterministic-v1"

    def analyze(self, *, image_reference: str, view: str, has_previous: bool) -> BodyCheckInAnalysis:
        del image_reference, view
        comparison_note = "첫 체크인이에요. 같은 조명과 거리로 기록하면 주간 변화를 비교하기 쉬워요."
        if has_previous:
            comparison_note = "이전 기록과 함께 보되, 사진 차이는 조명과 자세의 영향도 커서 주간 추세로 확인해요."
        return BodyCheckInAnalysis(
            provider="mock",
            confidence="limited",
            capture_quality="good",
            observations=[
                {"title": "기록 조건", "detail": "전신이 프레임 안에 들어와 비교용 기록으로 사용할 수 있어요."},
                {"title": "해석 범위", "detail": "사진에서 보이는 자세와 윤곽만 참고하고 건강 상태를 판단하지 않아요."},
            ],
            training_focus=["등과 후면 어깨를 주 2회 균형 있게 훈련", "하체 기본 동작의 반복 품질 유지"],
            comparison_note=comparison_note,
            safety_note=BODY_ANALYSIS_SAFETY_NOTE,
        )


class ClaudeBodyAnalysisProvider:
    name = "anthropic"

    def __init__(self, *, api_key: str, model: str, connect: Connect = create_client) -> None:
        self._api_key = api_key
        self._model = model
        self._connect = connect

    @property
    def model_name(self) -> str:
        return self._model

    def analyze(self, *, image_reference: str, view: str, has_previous: bool) -> BodyCheckInAnalysis:
        deadline = time.monotonic() + BODY_ANALYSIS_SECONDS
        comparison_context = "A prior check-in exists, but you cannot see it in this request." if has_previous else "This is the first check-in."
        content = [photo_block(image_reference), {"type": "text", "text": f"Requested view: {view}. {comparison_context}"}]
        last_error: StructuredOutputMalformedError | None = None
        with self._connect(self._api_key, BODY_ANALYSIS_SECONDS) as client:
            for _ in range(2):
                try:
                    raw_output = ask_json(
                        client, model=self._model, deadline=deadline, system=BODY_ANALYSIS_INSTRUCTIONS, content=content,
                        schema=body_analysis_json_schema(), effort="low", max_tokens=6000,
                    )
                    parsed = BodyCheckInAnalysis.model_validate(json.loads(raw_output))
                    validate_safe_body_analysis(parsed)
                    return parsed.model_copy(update={"provider": "anthropic", "safety_note": BODY_ANALYSIS_SAFETY_NOTE})
                except (json.JSONDecodeError, ValidationError, StructuredOutputMalformedError) as exc:
                    last_error = StructuredOutputMalformedError("body_analysis_output_malformed")
                    last_error.__cause__ = exc
        raise StructuredOutputMalformedError("body_analysis_output_malformed") from last_error


BODY_ANALYSIS_INSTRUCTIONS = (
    "Review this optional body progress photo for a Korean fitness coaching app. "
    "Only describe conservative, visible training-context observations and photo capture quality. "
    "Do not infer or estimate body-fat percentage, health conditions, diagnoses, pain causes, "
    "attractiveness, age, ethnicity, identity, or other sensitive traits. Do not shame or rank the body. "
    "Give at most three observations and three practical training focus suggestions. "
    "When evidence is weak, say so. Never claim comparison with a prior image because it is not supplied. "
    "All user-facing text must be Korean."
)


def validate_safe_body_analysis(analysis: BodyCheckInAnalysis) -> None:
    reviewable_text = " ".join(
        [
            *(f"{item.title} {item.detail}" for item in analysis.observations),
            *analysis.training_focus,
            analysis.comparison_note,
        ]
    ).casefold()
    if any(term.casefold() in reviewable_text for term in FORBIDDEN_BODY_INFERENCE_TERMS):
        raise StructuredOutputMalformedError("body_analysis_unsafe_inference")


def get_body_analysis_provider(environ: dict[str, str] | None = None) -> BodyAnalysisProvider:
    env = environ if environ is not None else os.environ
    provider_name = env.get("BODY_AI_PROVIDER", "mock").strip().lower() or "mock"
    if provider_name == "mock":
        return MockBodyAnalysisProvider()
    if provider_name == "anthropic":
        api_key, model = claude_settings(env)
        return ClaudeBodyAnalysisProvider(api_key=api_key, model=model)
    raise AnalysisProviderConfigurationError("body_ai_provider_unknown")


def body_analysis_json_schema() -> dict[str, object]:
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["provider", "confidence", "capture_quality", "observations", "training_focus", "comparison_note", "safety_note"],
        "properties": {
            "provider": {"type": "string", "enum": ["anthropic"]},
            "confidence": {"type": "string", "enum": ["limited"]},
            "capture_quality": {"type": "string", "enum": ["good", "retake_recommended"]},
            "observations": {
                "type": "array",
                "maxItems": 3,
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["title", "detail"],
                    "properties": {"title": {"type": "string"}, "detail": {"type": "string"}},
                },
            },
            "training_focus": {"type": "array", "maxItems": 3, "items": {"type": "string"}},
            "comparison_note": {"type": "string"},
            "safety_note": {"type": "string"},
        },
    }
