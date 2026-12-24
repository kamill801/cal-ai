import { fromApi, type ChatStreamEvent } from "@cal-ai/shared";

/** The part of fetch that reading a streamed reply needs. Expo's fetch provides it on phones. */
export type StreamFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<StreamResponse>;

interface ChunkReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
}

export interface StreamResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: { getReader(): ChunkReader } | null;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/** `cut`: the connection closed before the reply was confirmed as finished. */
export type ChatStreamResult = "finished" | "stopped" | "cut";

const EVENT_TYPES = ["start", "delta", "done", "error"];

export function createChatEventParser(onEvent: (event: ChatStreamEvent) => void): { push(text: string): void; end(): void } {
  let buffer = "";
  function flush(block: string): void {
    const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    let event: ChatStreamEvent;
    try {
      event = fromApi<ChatStreamEvent>(JSON.parse(data));
    } catch {
      return;
    }
    if (event && EVENT_TYPES.includes(event.type)) onEvent(event);
  }
  return {
    push(text) {
      buffer = (buffer + text).replace(/\r\n/g, "\n");
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      blocks.forEach(flush);
    },
    end() {
      flush(buffer);
      buffer = "";
    }
  };
}

/**
 * Reads what is left until the server closes. Cancelling instead makes Expo's fetch close the stream twice when the
 * response completes, and that error is thrown where nothing can catch it.
 */
async function drain(reader: ChunkReader): Promise<void> {
  try {
    while (!(await reader.read()).done);
  } catch {
    // The connection ended early, and the reply is already complete.
  }
}

export async function readChatStream(response: StreamResponse, onEvent: (event: ChatStreamEvent) => void, signal?: AbortSignal): Promise<ChatStreamResult> {
  let finished = false;
  const parser = createChatEventParser((event) => {
    if (signal?.aborted) return;
    if (event.type === "done" || event.type === "error") finished = true;
    onEvent(event);
  });
  try {
    if (!response.body) {
      parser.push(await response.text());
    } else {
      const reader = response.body.getReader();
      // One decoder for the whole reply: a Korean letter can be split between two chunks.
      const decoder = new TextDecoder();
      while (!finished && !signal?.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) parser.push(decoder.decode(value, { stream: true }));
      }
      if (finished || signal?.aborted) void drain(reader);
    }
    parser.end();
  } catch {
    // Reported through the result below.
  }
  if (finished) return "finished";
  return signal?.aborted ? "stopped" : "cut";
}
