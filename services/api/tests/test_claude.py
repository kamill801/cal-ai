"""What the server sends to the Claude API and what it makes of each kind of answer."""

from __future__ import annotations

import http.server
import json
import threading
import time

import httpx2
import pytest

from app.services import claude
from app.services.ai_errors import AnalysisProviderConfigurationError, AnalysisProviderUnavailableError, StructuredOutputMalformedError
from app.services.chat_provider import _strict_object
from fake_claude import PHOTO, FakeClaude, failure, message, text

SCHEMA = _strict_object({"amount": {"type": "integer", "minimum": 0}})


def ask(fake: FakeClaude, seconds: float = 30) -> str:
    with fake.connect("test-key", seconds) as client:
        return claude.ask_json(
            client, model="claude-sonnet-5-6", deadline=time.monotonic() + seconds, system="rules", content="데이터",
            schema=SCHEMA, effort="low", max_tokens=100, user_id="hashed",
        )


def test_settings_use_the_default_model_and_reject_missing_or_misplaced_keys() -> None:
    assert claude.claude_settings({"ANTHROPIC_API_KEY": " key\n"}) == ("key", "claude-sonnet-5-6")
    assert claude.claude_settings({"ANTHROPIC_API_KEY": "key", "ANTHROPIC_MODEL": "claude-opus-5-6"})[1] == "claude-opus-5-6"
    for env, problem in [({}, "claude_api_key_missing"), ({"ANTHROPIC_API_KEY": "key", "ANTHROPIC_MODEL": "sk-ant-secret"}, "claude_model_invalid")]:
        with pytest.raises(AnalysisProviderConfigurationError) as raised:
            claude.claude_settings(env)
        assert str(raised.value) == problem


def test_request_asks_for_strict_json_with_a_fallback_and_no_plain_identity() -> None:
    fake = FakeClaude(message(text("생각"), text({"amount": 3})))
    assert json.loads(ask(fake)) == {"amount": 3}
    sent = fake.sent[0]
    assert (sent["model"], sent["fallbacks"], sent["metadata"]) == ("claude-sonnet-5-6", "default", {"user_id": "hashed"})
    assert "server-side-fallback-2026-07-01" in fake.headers[0]["anthropic-beta"] and fake.headers[0]["authorization"] == "Bearer test-key"
    # The API rejects number limits in a schema, so the SDK has to have moved them into the description.
    assert sent["output_config"]["effort"] == "low" and '"minimum"' not in json.dumps(sent["output_config"]["format"])


@pytest.mark.parametrize(("answer", "error", "calls"), [
    (failure(401, "authentication_error"), AnalysisProviderConfigurationError, 1),
    (failure(403, "permission_error"), AnalysisProviderConfigurationError, 1),
    (failure(400, "invalid_request_error"), AnalysisProviderUnavailableError, 1),
    (failure(429, "rate_limit_error"), AnalysisProviderUnavailableError, 1),
    (failure(529, "overloaded_error"), AnalysisProviderUnavailableError, 2),
    (httpx2.ConnectError("no route"), AnalysisProviderUnavailableError, 2),
    (httpx2.ReadTimeout("slow"), AnalysisProviderUnavailableError, 1),
    (message(stop="refusal"), AnalysisProviderUnavailableError, 1),
    (message(text('{"amount":'), stop="max_tokens"), StructuredOutputMalformedError, 1),
    (message(text({"amount": "x"}), stop="schema_enforcement_failed"), StructuredOutputMalformedError, 1),
    (message(), StructuredOutputMalformedError, 1),
])
def test_failures_become_our_own_errors_without_provider_text(monkeypatch: pytest.MonkeyPatch, answer, error, calls) -> None:
    monkeypatch.setattr(claude.time, "sleep", lambda _seconds: None)
    fake = FakeClaude(answer)
    with pytest.raises(error) as raised:
        ask(fake)
    assert len(fake.sent) == calls and "user text" not in str(raised.value) and "test-key" not in str(raised.value)


def test_a_dropped_connection_is_tried_once_more_only_when_time_is_left(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(claude.time, "sleep", lambda _seconds: None)
    assert json.loads(ask(FakeClaude(httpx2.ConnectError("x"), message(text({"amount": 1}))))) == {"amount": 1}
    late = FakeClaude(httpx2.ConnectError("x"), message(text({"amount": 1})))
    with pytest.raises(AnalysisProviderUnavailableError):
        ask(late, seconds=5)
    assert len(late.sent) == 1


def test_photo_is_read_by_the_server_and_sent_as_image_data() -> None:
    class Photos(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(403 if "expired" in self.path else 200)
            self.send_header("Content-Type", "text/html" if "page" in self.path else "image/jpeg")
            self.end_headers()
            self.wfile.write(b"photo")

        def log_message(self, *args) -> None:
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Photos)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    address = f"http://127.0.0.1:{server.server_port}"
    try:
        block = claude.photo_block(f"{address}/meal.jpg?signature=private")
        assert block["source"] == {"type": "base64", "media_type": "image/jpeg", "data": "cGhvdG8="}
        assert claude.photo_block(PHOTO)["source"]["media_type"] == "image/png"
        for reference in (f"{address}/expired", f"{address}/page", "local-image://demo", "file:///etc/hosts", "https://"):
            with pytest.raises(AnalysisProviderUnavailableError) as raised:
                claude.photo_block(reference)
            assert "127.0.0.1" not in str(raised.value)
    finally:
        server.shutdown()
        server.server_close()
