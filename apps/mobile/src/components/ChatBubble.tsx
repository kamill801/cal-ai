import type { ChatChoice, ChatMeal, DashboardMeal, MealEstimate } from "@cal-ai/shared";
import { Camera } from "lucide-react-native";
import { memo, useState, type ReactNode } from "react";
import { ActivityIndicator, Image, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import type { ChatEntry } from "../flow/chat";
import { mealTypeOptions } from "../flow/diary";
import { colors, freshGreen } from "../theme";
import { OutlineButton, PrimaryButton, ui, uiColors } from "./ui";

export interface ChatActions {
  readonly retry: (text: string, key?: string) => void;
  readonly choose: (entry: ChatEntry, choice: ChatChoice) => void;
  readonly saveProposal: (entry: ChatEntry) => Promise<void>;
  readonly editProposal: (estimate: MealEstimate, chatReplyId: string) => void;
  readonly editMeal: (meal: ChatMeal) => void;
  readonly undoMeal: (meal: ChatMeal) => void;
  readonly undoWorkout: () => void;
  readonly openTraining: () => void;
}

interface BubbleProps {
  readonly entry: ChatEntry;
  /** The text to send again when the answer did not arrive. */
  readonly question: string;
  /** Written on another day, so one tap must not change today's records. */
  readonly earlier: boolean;
  readonly saved: boolean;
  readonly canRetry: boolean;
  /** The buttons under this question still work. */
  readonly open: boolean;
  /** The recorded meal as it is in the diary now; missing when it was deleted. */
  readonly meal?: ChatMeal;
  /** The photo itself, known only until the app is closed. */
  readonly photoUri?: string;
  /** This message's workout can still be opened and undone, or it is no longer today's. */
  readonly workoutState?: "active" | "removed";
  readonly actions: ChatActions;
}

export const ChatBubble = memo(function ChatBubble({ entry, question, earlier, saved, canRetry, open, meal, photoUri, workoutState, actions }: BubbleProps) {
  const mine = entry.role === "user";
  // Only this session's questions keep the id that lets the server continue the same question.
  const retry = canRetry && entry.clientMessageId && question && (entry.status === "failed" || entry.status === "interrupted");
  if (mine && entry.photo) return <PhotoBubble uri={photoUri} />;
  return (
    <View style={[styles.message, mine && styles.mine]}>
      {entry.text || entry.status === "pending" ? <TextBubble mine={mine} text={entry.text} busy={entry.status === "pending"} /> : null}
      {entry.proposal ? <ProposalCard entry={entry} proposal={entry.proposal} saved={saved} earlier={earlier} actions={actions} /> : null}
      {!mine && entry.mealId ? <MealCard meal={meal} earlier={earlier} actions={actions} /> : null}
      {entry.workout ? (
        <View style={styles.card}>
          <Text style={ui.strong}>{entry.workout.title}</Text>
          <Text style={ui.caption}>{entry.workout.exercises.join(" · ")}</Text>
          {workoutState === "removed" ? <Text style={ui.caption}>오늘 운동에서 뺐어요.</Text> : null}
          {workoutState === "active" ? (
            <View style={styles.actions}>
              <OutlineButton grow label="운동 보기" onPress={actions.openTraining} />
              <OutlineButton grow muted label="되돌리기" onPress={actions.undoWorkout} />
            </View>
          ) : null}
        </View>
      ) : null}
      {open && entry.choices?.length ? <ChatChoices choices={entry.choices} onChoose={(choice) => actions.choose(entry, choice)} /> : null}
      {entry.status === "interrupted" ? <Text style={ui.caption}>답변이 중간에 멈췄어요.</Text> : null}
      {entry.status === "failed" ? <Text style={ui.caption}>답변을 받지 못했어요.</Text> : null}
      {retry ? <OutlineButton label="다시 받기" onPress={() => actions.retry(question, entry.clientMessageId)} /> : null}
    </View>
  );
});

export function TextBubble({ text, mine = false, busy = false, busyLabel = "답변을 쓰는 중", children }: { readonly text: string; readonly mine?: boolean; readonly busy?: boolean; readonly busyLabel?: string; readonly children?: ReactNode }) {
  return (
    <View style={[styles.bubble, mine ? styles.myBubble : styles.aiBubble]} accessibilityLiveRegion={busy ? "none" : "polite"}>
      {text ? <Text selectable style={styles.text}>{text}</Text> : null}
      {busy && !text ? <ActivityIndicator accessibilityLabel={busyLabel} color={freshGreen.indicator} /> : null}
      {children}
    </View>
  );
}

export function PhotoBubble({ uri }: { readonly uri?: string }) {
  return (
    <View style={[styles.message, styles.mine]}>
      {uri ? <Image source={{ uri }} style={styles.photo} accessibilityLabel="내가 보낸 음식 사진" /> : (
        <View style={[styles.bubble, styles.myBubble, styles.photoNote]}>
          <Camera size={16} color={freshGreen.ink} />
          <Text style={styles.text}>음식 사진을 보냈어요.</Text>
        </View>
      )}
    </View>
  );
}

export function ChatChoices({ choices, onChoose }: { readonly choices: readonly ChatChoice[]; readonly onChoose: (choice: ChatChoice) => void }) {
  return (
    <View style={styles.choices}>
      {choices.map((choice) => (
        <TouchableOpacity key={choice.id} style={styles.choice} activeOpacity={0.75} onPress={() => onChoose(choice)} accessibilityRole="button" accessibilityLabel={choice.label}>
          <Text style={styles.choiceText}>{choice.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function mealTypeLabel(value: DashboardMeal["mealType"]): string {
  return mealTypeOptions.find((option) => option.value === value)?.label ?? "식사";
}

function ProposalCard({ entry, proposal, saved, earlier, actions }: { readonly entry: ChatEntry; readonly proposal: MealEstimate; readonly saved: boolean; readonly earlier: boolean; readonly actions: ChatActions }) {
  const [saving, setSaving] = useState(false);
  return (
    <View style={[styles.card, styles.proposal]}>
      <Text style={ui.caption}>{mealTypeLabel(proposal.mealType)} · AI 추정</Text>
      <Text style={ui.strong}>{proposal.name}</Text>
      <Text style={styles.kcal}>{proposal.caloriesLow.toLocaleString()}~{proposal.caloriesHigh.toLocaleString()} <Text style={ui.caption}>kcal</Text></Text>
      <Text style={ui.caption}>단백질 {proposal.nutrition.proteinG}g · 탄수화물 {proposal.nutrition.carbsG}g · 지방 {proposal.nutrition.fatG}g</Text>
      {proposal.assumption ? <Text style={ui.caption}>{proposal.assumption}</Text> : null}
      {saved ? <Text style={styles.saved} accessibilityLiveRegion="polite">식사 기록에 저장했어요.</Text> : earlier ? (
        <OutlineButton label="이 값으로 식사 기록하기" onPress={() => actions.editProposal(proposal, entry.id)} />
      ) : (
        <>
          <PrimaryButton label={`${proposal.nutrition.caloriesKcal.toLocaleString()}kcal로 기록`} busy={saving} onPress={() => { setSaving(true); void actions.saveProposal(entry).finally(() => setSaving(false)); }} />
          <OutlineButton label="고쳐서 기록" disabled={saving} onPress={() => actions.editProposal(proposal, entry.id)} />
        </>
      )}
    </View>
  );
}

function MealCard({ meal, earlier, actions }: { readonly meal?: ChatMeal; readonly earlier: boolean; readonly actions: ChatActions }) {
  if (!meal) return <Text style={ui.caption}>이 식사 기록은 지웠어요.</Text>;
  const checked = meal.confidenceLabel === "manual";
  return (
    <View style={styles.card}>
      <Text style={ui.caption}>{mealTypeLabel(meal.mealType)} · {checked ? "직접 확인한 값" : "AI 추정"}</Text>
      <Text style={ui.strong}>{meal.name}</Text>
      <Text style={styles.kcal}>{checked ? "" : "약 "}{meal.caloriesKcal.toLocaleString()} <Text style={ui.caption}>kcal</Text></Text>
      {meal.nutrition ? <Text style={ui.caption}>단백질 {meal.nutrition.proteinG}g · 탄수화물 {meal.nutrition.carbsG}g · 지방 {meal.nutrition.fatG}g</Text> : null}
      {earlier ? null : (
        <View style={styles.actions}>
          <OutlineButton grow label="고치기" accessibilityLabel={`${meal.name} 고치기`} onPress={() => actions.editMeal(meal)} />
          <OutlineButton grow muted label="되돌리기" accessibilityLabel={`${meal.name} 기록 되돌리기`} onPress={() => actions.undoMeal(meal)} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  message: { alignItems: "flex-start", gap: 8, maxWidth: "88%" },
  mine: { alignSelf: "flex-end", alignItems: "flex-end" },
  bubble: { borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10 },
  myBubble: { backgroundColor: freshGreen.track, borderBottomRightRadius: 4 },
  aiBubble: { backgroundColor: uiColors.cool, borderBottomLeftRadius: 4 },
  text: { flexShrink: 1, color: uiColors.ink, fontSize: 15, lineHeight: 23 },
  photo: { width: 168, height: 168, borderRadius: 16, borderBottomRightRadius: 4, backgroundColor: uiColors.track },
  photoNote: { flexDirection: "row", alignItems: "center", gap: 7 },
  card: { alignSelf: "stretch", minWidth: 250, gap: 6, borderWidth: 1, borderColor: uiColors.line, borderRadius: 12, backgroundColor: colors.surface, padding: 14 },
  proposal: { borderColor: freshGreen.fill },
  actions: { flexDirection: "row", gap: 8, paddingTop: 4 },
  kcal: { color: uiColors.ink, fontSize: 21, lineHeight: 28, fontWeight: "800", fontVariant: ["tabular-nums"] },
  saved: { color: freshGreen.ink, fontSize: 13, lineHeight: 19, fontWeight: "700" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderColor: freshGreen.fill, borderRadius: 22, backgroundColor: colors.surface, paddingHorizontal: 16, paddingVertical: 6 },
  choiceText: { color: freshGreen.ink, fontSize: 14, lineHeight: 20, fontWeight: "700" }
});
