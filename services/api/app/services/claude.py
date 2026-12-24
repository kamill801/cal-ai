"""The one place that calls the Claude API, so every AI feature shares its limits and error handling."""

from __future__ import annotations

import base64
import os
import time
from collections.abc import Callable, Iterator, Mapping
from http.client import HTTPException
from typing import TYPE_CHECKING
from urllib.error import URLError
from urllib.request import urlopen

from app.services.ai_errors import (
    AnalysisProviderConfigurationError,
    AnalysisProviderUnavailableError,
    StructuredOutputMalformedError,
)

if TYPE_CHECKING:
    from anthropic import Anthropic
    from anthropic.types.beta import BetaMessage
    from httpx2 import BaseTransport

Connect = Callable[[str, float], "Anthropic"]

DEFAULT_MODEL = "claude-sonnet-5-6"
# When a safety check declines a request, the API answers it with the model Anthropic recommends instead.
FALLBACK = {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 7_500_000  # The API takes at most 10 MB once the photo is base64-encoded.
MIN_RETRY_SECONDS = 12


def claude_problem(env: Mapping[str, str]) -> str | None:
    if not (env.get("ANTHROPIC_API_KEY") or "").strip():
        return "claude_api_key_missing"
    if (env.get("ANTHROPIC_MODEL") or "").strip().startswith("sk-"):
        return "claude_model_invalid"
    return None


def claude_settings(environ: Mapping[str, str] | None = None) -> tuple[str, str]:
    env = os.environ if environ is None else environ
    if problem := claude_problem(env):
        raise AnalysisProviderConfigurationError(problem)
    return env["ANTHROPIC_API_KEY"].strip(), (env.get("ANTHROPIC_MODEL") or "").strip() or DEFAULT_MODEL


def create_client(api_key: str, seconds: float, transport: BaseTransport | None = None) -> Anthropic:
    """A client for one answer, which is cut off `seconds` from now even while it is still arriving."""
    # Loading the SDK takes about a second, so requests that never use AI do not wait for it.
    import httpx2
    from anthropic import Anthropic, DefaultHttpxClient

    deadline = time.monotonic() + seconds

    class UntilDeadline(httpx2.SyncByteStream):
        def __init__(self, inner: httpx2.SyncByteStream) -> None:
            self._inner = inner

        def __iter__(self) -> Iterator[bytes]:
            # The SDK hides keepalives, so a long silent wait has to be noticed here.
            for chunk in self._inner:
                if time.monotonic() > deadline:
                    raise httpx2.ReadTimeout("deadline")
                yield chunk

        def close(self) -> None:
            self._inner.close()

    def limit(response: httpx2.Response) -> None:
        response.stream = UntilDeadline(response.stream)

    options = {"transport": transport} if transport else {}
    # The SDK waits as long as a rate limit asks before retrying, which can outlive the hosting function.
    return Anthropic(api_key=api_key, max_retries=0, http_client=DefaultHttpxClient(event_hooks={"response": [limit]}, **options))


def provider_error(exc: Exception) -> RuntimeError:
    """Keeps only the kind of failure; provider messages can quote what the user sent."""
    from anthropic import APIStatusError

    if isinstance(exc, APIStatusError):
        if exc.status_code in {401, 403}:
            return AnalysisProviderConfigurationError("claude_api_key_rejected")
        return AnalysisProviderUnavailableError(f"claude_http_{exc.status_code}_{exc.type or 'error'}")
    return AnalysisProviderUnavailableError("claude_transport_failed")


def ask_json(
    client: Anthropic,
    *,
    model: str,
    deadline: float,
    system: str,
    content: str | list[dict[str, object]],
    schema: dict[str, object],
    effort: str,
    max_tokens: int,
    user_id: str | None = None,
) -> str:
    """Returns the JSON text of one answer, before `deadline` (time.monotonic)."""
    from anthropic import APIConnectionError, APITimeoutError, AnthropicError, InternalServerError, transform_schema

    request = {
        "model": model,
        "max_tokens": max_tokens,
        "system": system,
        "messages": [{"role": "user", "content": content}],
        "output_config": {"effort": effort, "format": {"type": "json_schema", "schema": transform_schema(schema)}},
        **({"metadata": {"user_id": user_id}} if user_id else {}),
        **FALLBACK,
    }
    retried = False
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 1:
            raise AnalysisProviderUnavailableError("claude_time_limit")
        try:
            return _json_text(client.beta.messages.create(**request, timeout=remaining))
        except APITimeoutError as exc:
            raise AnalysisProviderUnavailableError("claude_time_limit") from exc
        except (APIConnectionError, InternalServerError) as exc:
            # A dropped connection or an overloaded server often works a moment later.
            if retried or deadline - time.monotonic() < MIN_RETRY_SECONDS:
                raise provider_error(exc) from exc
            retried = True
            time.sleep(0.5)
        except AnthropicError as exc:
            raise provider_error(exc) from exc


def _json_text(message: BetaMessage) -> str:
    if message.stop_reason == "refusal":
        raise AnalysisProviderUnavailableError("claude_refused")
    # Anything but a finished answer can hold cut-off JSON.
    texts = [block.text for block in message.content if block.type == "text"]
    if message.stop_reason != "end_turn" or not texts:
        raise StructuredOutputMalformedError(f"claude_stopped_{message.stop_reason}")
    return texts[-1]


def photo_block(image_reference: str) -> dict[str, object]:
    """Sends the photo itself, so its signed storage address never leaves the server."""
    if not image_reference.startswith(("https://", "http://", "data:image/")):
        raise AnalysisProviderUnavailableError("photo_not_readable")
    try:
        with urlopen(image_reference, timeout=10) as response:
            media_type = response.headers.get_content_type()
            data = response.read(MAX_IMAGE_BYTES + 1)
    except (URLError, TimeoutError, OSError, HTTPException, ValueError) as exc:
        raise AnalysisProviderUnavailableError("photo_not_readable") from exc
    if media_type not in IMAGE_TYPES or not data or len(data) > MAX_IMAGE_BYTES:
        raise AnalysisProviderUnavailableError("photo_not_supported")
    return {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": base64.b64encode(data).decode("ascii")}}
