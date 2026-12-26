import type { ChatMessage, ChatMoment, ChatStreamEvent, TodayWorkout } from "@cal-ai/shared";
import { localDate } from "./diary";

/** A message on screen. `pending` is a reply still being written; `failed` is a question that got no answer. */
export interface ChatEntry extends Omit<ChatMessage, "status" | "createdAt"> {
  readonly status: ChatMessage["status"] | "pending" | "failed";
  readonly clientMessageId?: string;
  readonly createdAt?: string;
}

export const chatSuggestions = [
  "남은 칼로리로 뭘 먹으면 좋을까?",
  "점심에 김치찌개랑 공깃밥 먹었어",
  "이번 주 식단에서 아쉬운 점 알려줘"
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
    if (entry.role === "user") {
      if (event.type === "start") return [{ ...entry, id: event.messageId }];
      return [event.type === "error" && !event.reply ? { ...entry, status: "failed" } : entry];
    }
    if (event.type === "delta") return [{ ...entry, text: entry.text + event.text }];
    // From here on the server knows both messages by these ids.
    if (event.type === "start") return [{ ...entry, id: event.replyId }];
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

/** Shows the tapped button as the user's own message at once; the server stores it under the same id. */
export function answerQuestion(entries: readonly ChatEntry[], questionId: string, label: string): ChatEntry[] {
  return [...entries, { id: `${questionId}-answer`, role: "user", text: label, status: "complete", fromApp: true }];
}

/** The server's conversation, plus what only this phone knows: a question without a full answer and the id to ask it again. */
export function mergeMessages(current: readonly ChatEntry[], messages: readonly ChatMessage[]): ChatEntry[] {
  const local = new Map(current.map((entry) => [entry.id, entry]));
  const stored = new Set(messages.map((message) => message.id));
  const unsettled = new Set(current.filter((entry) => entry.clientMessageId && entry.status !== "complete").map((entry) => entry.clientMessageId));
  return [
    ...messages.map((message): ChatEntry => {
      const known = local.get(message.id);
      return { ...message, clientMessageId: known?.clientMessageId, status: known?.status === "failed" ? "failed" : message.status };
    }),
    ...current.filter((entry) => !stored.has(entry.id) && entry.clientMessageId && unsettled.has(entry.clientMessageId))
  ];
}

export function chatMoment(now = new Date()): ChatMoment {
  return { loggedOn: localDate(now), hour: now.getHours() };
}

const partsOfDay: Record<string, string> = { morning: "오전", afternoon: "오후", evening: "저녁" };

/** Today's workout in a few words, for the line above the conversation. */
export function workoutStatusText(today?: TodayWorkout): string {
  if (!today) return "정하기 전";
  if (today.status === "done") return "완료";
  if (today.status === "rest") return "쉬는 날";
  const time = today.time ? partsOfDay[today.time] ?? today.time : undefined;
  return [time, today.day?.title].filter(Boolean).join(" ") || "정하기 전";
}
