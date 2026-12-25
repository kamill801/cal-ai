from __future__ import annotations

import pytest

from app.services.analysis_provider import AnalysisProviderConfigurationError, StructuredOutputMalformedError
from app.services.body_analysis_provider import ClaudeBodyAnalysisProvider, MockBodyAnalysisProvider, get_body_analysis_provider
from fake_claude import PHOTO, FakeClaude, message, text


def claude(output: object) -> tuple[ClaudeBodyAnalysisProvider, FakeClaude]:
    fake = FakeClaude(message(text(output)))
    return ClaudeBodyAnalysisProvider(api_key="test-key", model="claude-sonnet-5-6", connect=fake.connect), fake


def valid_body_analysis() -> dict[str, object]:
    return {
        "provider": "anthropic",
        "confidence": "limited",
        "capture_quality": "good",
        "observations": [{"title": "촬영 조건", "detail": "전신이 프레임 안에 보여요."}],
        "training_focus": ["등 운동의 동작 품질을 확인해요."],
        "comparison_note": "이 사진만으로 이전 기록과 직접 비교하지 않아요.",
        "safety_note": "사진만으로 체지방률이나 건강 상태를 판단하지 않아요.",
    }


def test_mock_body_analysis_is_safe_and_does_not_use_image_reference() -> None:
    result = MockBodyAnalysisProvider().analyze(image_reference="secret-signed-url", view="front", has_previous=False)

    assert result.provider == "mock"
    assert result.confidence == "limited"
    assert "체지방률" in result.safety_note
    assert "secret-signed-url" not in result.model_dump_json()


def test_body_request_is_structured_and_safety_bounded() -> None:
    provider, fake = claude(valid_body_analysis())
    result = provider.analyze(image_reference=PHOTO, view="front", has_previous=True)

    assert (result.provider, provider.name, provider.model_name) == ("anthropic", "anthropic", "claude-sonnet-5-6")
    sent = fake.sent[0]
    assert sent["output_config"]["format"]["type"] == "json_schema"
    assert sent["messages"][0]["content"][0]["type"] == "image"
    assert "body-fat percentage" in sent["system"] and "prior image" in sent["system"]


@pytest.mark.parametrize("output", [
    {"provider": "anthropic"},
    {**valid_body_analysis(), "observations": [{"title": "체성분", "detail": "체지방률은 약 18%로 보여요."}]},
])
def test_body_analysis_fails_closed_on_malformed_or_sensitive_output(output: dict[str, object]) -> None:
    provider, fake = claude(output)

    with pytest.raises(StructuredOutputMalformedError):
        provider.analyze(image_reference=PHOTO, view="front", has_previous=False)
    assert len(fake.sent) == 2


def test_body_analysis_replaces_model_controlled_safety_note() -> None:
    provider, _ = claude({**valid_body_analysis(), "safety_note": "체지방률은 약 18%로 보여요."})

    note = provider.analyze(image_reference=PHOTO, view="front", has_previous=False).safety_note

    assert "18%" not in note and "판단하지 않아요" in note


def test_body_provider_requires_key_only_when_claude_is_enabled() -> None:
    assert isinstance(get_body_analysis_provider({"BODY_AI_PROVIDER": "mock"}), MockBodyAnalysisProvider)
    with pytest.raises(AnalysisProviderConfigurationError):
        get_body_analysis_provider({"BODY_AI_PROVIDER": "anthropic"})
