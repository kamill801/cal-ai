import type { ChatMessage, ChatStreamEvent } from "@cal-ai/shared";

/** A message on screen. `pending` is a reply still being written; `failed` is a question that got no answer. */
export interface ChatEntry extends Omit<ChatMessage, "status" | "createdAt"> {
  readonly status: ChatMessage["status"] | "pending" | "failed";
  readonly clientMessageId?: string;
  readonly createdAt?: string;
}

export const chatSuggestions = [
  "오늘 남은 칼로리로 뭘 먹으면 좋을까?",
  "점심에 김치찌개랑 공깃밥 먹었어",
  "이번 주 내 식단에서 아쉬운 점 알려줘",
  "오늘 운동은 뭘 하면 좋을까?"
] as const;

export function askQuestion(entries: readonly ChatEntry[], text: string, clientMessageId: string): ChatEntry[] {
  const rest = entries.filter((entry) => entry.clientMessageId !== clientMessageId);
  return [
    ...rest,
    { id: `local-${clientMessageId}`, clientMessageId, role: "user", text, status: "complete" },
    { id: `local-${clientMessageId}-reply`, clientMessageId, role: "assistant", text: "", status: "pending" }
  ];
}

/** Applies one server event to the question with this client id. */
export function applyChatEvent(entries: readonly ChatEntry[], clientMessageId: string, event: ChatStreamEvent): ChatEntry[] {
  return entries.flatMap((entry): ChatEntry[] => {
    if (entry.clientMessageId !== clientMessageId) return [entry];
    if (entry.role === "user") return [event.type === "error" && !event.reply ? { ...entry, status: "failed" } : entry];
    if (event.type === "delta") return [{ ...entry, text: entry.text + event.text }];
    if (event.type === "start") return [entry];
    return event.reply ? [{ ...event.reply, clientMessageId }] : [];
  });
}

/** Ends a reply that will get no more events, because it was stopped or the connection closed. */
export function closeReply(entries: readonly ChatEntry[], clientMessageId: string): ChatEntry[] {
  const answered = entries.some((entry) => entry.clientMessageId === clientMessageId && entry.role === "assistant" && (entry.status !== "pending" || entry.text));
  return entries.flatMap((entry): ChatEntry[] => {
    if (entry.clientMessageId !== clientMessageId) return [entry];
    if (entry.role === "user") return [answered ? entry : { ...entry, status: "failed" }];
    if (entry.status !== "pending") return [entry];
    return entry.text ? [{ ...entry, status: "interrupted" }] : [];
  });
}

/** What the character does: it listens while you type, thinks until the first words arrive, then talks along. */
export function chatMood(entries: readonly ChatEntry[], streaming: boolean, input: string): "idle" | "listening" | "thinking" | "talking" {
  if (streaming) return entries.some((entry) => entry.status === "pending" && entry.text) ? "talking" : "thinking";
  return input.trim() ? "listening" : "idle";
}
