"""Answers in place of the Claude API. The real SDK still builds the request and reads the reply."""

from __future__ import annotations

import json

import httpx2

from app.services.claude import create_client

PHOTO = "data:image/png;base64,iVBORw0KGgo="


def text(value: object) -> dict:
    return {"type": "text", "text": value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)}


def tool(name: str, value: dict) -> dict:
    return {"type": "tool_use", "id": "toolu_1", "name": name, "input": value}


def message(*content: dict, stop: str = "end_turn") -> httpx2.Response:
    return httpx2.Response(200, json=_message(list(content), stop))


def failure(status: int, kind: str) -> httpx2.Response:
    return httpx2.Response(status, json={"type": "error", "error": {"type": kind, "message": "provider detail with user text"}})


def _message(content: list[dict], stop: str | None) -> dict:
    return {
        "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-sonnet-5-6", "content": content,
        "stop_reason": stop, "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1},
    }


def events(*content: dict, stop: str | None = "end_turn") -> list[bytes]:
    """The parts of a streamed answer; without `stop` it breaks off early."""
    sent = [{"type": "message_start", "message": _message([], None)}]
    for index, block in enumerate(content):
        if block["type"] == "text":
            start, deltas = {"type": "text", "text": ""}, [{"type": "text_delta", "text": block["text"]}]
        else:
            start, deltas = {**block, "input": {}}, [{"type": "input_json_delta", "partial_json": json.dumps(block["input"], ensure_ascii=False)}]
        sent.append({"type": "content_block_start", "index": index, "content_block": start})
        sent += [{"type": "content_block_delta", "index": index, "delta": delta} for delta in deltas]
        sent.append({"type": "content_block_stop", "index": index})
    if stop:
        sent += [{"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 1}}, {"type": "message_stop"}]
    return [sse(event) for event in sent]


def sse(event: dict) -> bytes:
    return f"event: {event['type']}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n".encode()


def stream(chunks) -> httpx2.Response:
    class Body(httpx2.SyncByteStream):
        def __iter__(self):
            yield from chunks

    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, stream=Body())


class FakeClaude:
    """Gives the answers in order and keeps repeating the last one."""

    def __init__(self, *answers) -> None:
        self.answers = list(answers)
        self.sent: list[dict] = []
        self.headers: list[httpx2.Headers] = []

    def connect(self, api_key: str, seconds: float):
        return create_client(api_key, seconds, httpx2.MockTransport(self._answer))

    def _answer(self, request: httpx2.Request) -> httpx2.Response:
        self.sent.append(json.loads(request.content))
        self.headers.append(request.headers)
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        # A response can be read only once, so hand out a fresh copy.
        return answer if isinstance(answer.stream, httpx2.SyncByteStream) and not hasattr(answer, "_content") else httpx2.Response(answer.status_code, json=answer.json())
