import type { ChatState, MealEstimate } from "@cal-ai/shared";
import { ArrowUp, Settings2, Square } from "lucide-react-native";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, type NativeScrollEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiClientError, getApiBaseUrl, type CalAiApiClient } from "../api";
import { AiConsent } from "../components/AiConsent";
import { BottomSheet } from "../components/BottomSheet";
import { ChatCharacter } from "../components/ChatCharacter";
import { confirmAction, Notice, OutlineButton, PrimaryButton, ui, uiColors } from "../components/ui";
import { applyChatEvent, askQuestion, chatMood, chatSuggestions, closeReply, type ChatEntry } from "../flow/chat";
import { localDate, mealTypeOptions, newRequestKey } from "../flow/diary";
import { colors, freshGreen } from "../theme";

export function ChatPanel({ api, profileId, today, visible, topInset, aiConsented, onAiConsent, onMealSaved, onEditMeal }: {
  readonly api: CalAiApiClient;
  readonly profileId: string;
  readonly today: string;
  /** The panel stays mounted while another tab is open, so a reply can finish. */
  readonly visible: boolean;
  /** Height above this panel, used to lift the input exactly to the keyboard. */
  readonly topInset: number;
  readonly aiConsented: boolean;
  readonly onAiConsent: (accepted: boolean) => Promise<void>;
  readonly onMealSaved: () => void;
  readonly onEditMeal: (estimate: MealEstimate, chatReplyId: string) => void;
}) {
  const { top } = useSafeAreaInsets();
  const [chat, setChat] = useState<ChatState>();
  const [entries, setEntries] = useState<readonly ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savedReplies, setSavedReplies] = useState<readonly string[]>([]);
  const [cheers, setCheers] = useState(0);
  const stop = useRef<AbortController | undefined>(undefined);
  const sending = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const atBottom = useRef(true);
  const loaded = useRef(false);
  const latestApi = useRef(api);
  latestApi.current = api;

  useEffect(() => () => stop.current?.abort(), []);

  useEffect(() => {
    // The list is still shrinking when onLayout reports its new size, so scroll again once the keyboard is up.
    const shown = Keyboard.addListener("keyboardDidShow", () => { if (atBottom.current) scroll.current?.scrollToEnd({ animated: true }); });
    return () => shown.remove();
  }, []);

  const load = useCallback(async () => {
    setError(undefined);
    try {
      show(await latestApi.current.getChat(profileId));
    } catch (reason) {
      setError(message(reason, "대화를 불러오지 못했어요."));
    }
  }, [profileId]);

  useEffect(() => {
    if (visible && aiConsented && !chat) void load();
  }, [visible, aiConsented, chat, load]);

  useEffect(() => {
    // A proposal can be saved from the edit form, or its meal deleted, while another screen is open.
    if (!visible || !loaded.current) return;
    let current = true;
    latestApi.current.getChat(profileId).then((state) => { if (current) setSavedReplies(state.savedReplyIds); }, () => undefined);
    return () => { current = false; };
  }, [visible, profileId]);

  function show(state: ChatState): void {
    loaded.current = true;
    setChat(state);
    setEntries(state.messages);
    setSavedReplies(state.savedReplyIds);
  }

  async function change(action: () => Promise<ChatState | void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const state = await action();
      if (state) show(state);
      setSettingsOpen(false);
    } catch (reason) {
      setError(message(reason, "요청을 처리하지 못했어요. 다시 시도해 주세요."));
    } finally {
      setBusy(false);
    }
  }

  const send = useCallback(async (value: string, key = newRequestKey("chat")) => {
    const text = value.trim();
    if (!text || sending.current) return;
    sending.current = true;
    const controller = new AbortController();
    stop.current = controller;
    atBottom.current = true;
    setInput("");
    setError(undefined);
    setStreaming(true);
    setEntries((current) => askQuestion(current, text, key));
    try {
      const result = await latestApi.current.streamChat(profileId, { message: text, clientMessageId: key, loggedOn: today }, {
        signal: controller.signal,
        onEvent(event) {
          setEntries((current) => applyChatEvent(current, key, event));
          if (event.type !== "done" && event.type !== "error") return;
          setChat((current) => current && { ...current, usedToday: event.usedToday });
          if (event.type === "error") setError(event.message);
        }
      });
      if (result !== "finished") setEntries((current) => closeReply(current, key));
      if (result === "cut") setError("연결이 끊겨 답변이 끝까지 오지 않았어요. 다시 받기를 눌러 주세요.");
    } catch (reason) {
      setEntries((current) => closeReply(current, key));
      setError(message(reason, "답변을 가져오지 못했어요. 다시 시도해 주세요."));
      // AI was turned off on another device. The app shows the notice again, so keep the question for afterwards.
      if (reason instanceof ApiClientError && reason.code === "ai_consent_required") {
        setInput((current) => current || text);
        setChat(undefined);
      }
    } finally {
      sending.current = false;
      setStreaming(false);
    }
  }, [profileId, today]);

  const saveProposal = useCallback(async (entry: ChatEntry) => {
    if (!entry.proposal) return;
    const { name, mealType, nutrition } = entry.proposal;
    setError(undefined);
    try {
      // One record per reply, however often the button is pressed.
      await latestApi.current.addMeal(profileId, { name, mealType, nutrition, loggedOn: today, source: "ai_chat", idempotencyKey: `chat:${entry.id}`, chatReplyId: entry.id });
      setSavedReplies((current) => [...current, entry.id]);
      setCheers((count) => count + 1);
      onMealSaved();
    } catch (reason) {
      setError(message(reason, "식사를 저장하지 못했어요. 다시 시도해 주세요."));
    }
  }, [profileId, today, onMealSaved]);

  // Only the user's own scrolling moves the list away from the newest message; a keyboard opening must not.
  function settle({ contentOffset, targetContentOffset, contentSize, layoutMeasurement }: NativeScrollEvent): void {
    atBottom.current = (targetContentOffset ?? contentOffset).y + layoutMeasurement.height >= contentSize.height - 60;
  }

  if (!aiConsented) {
    return <ScrollView contentContainerStyle={styles.consent}><AiConsent onAccept={() => onAiConsent(true)} /></ScrollView>;
  }
  if (!chat) {
    return (
      <View style={ui.column}>
        <ChatCharacter mood="idle" cheers={0} visible={visible} />
        <View style={styles.center}>{error ? <Notice tone="error" text={error} onRetry={() => void load()} /> : <ActivityIndicator color={freshGreen.indicator} />}</View>
      </View>
    );
  }

  const left = Math.max(0, chat.dailyLimit - chat.usedToday);
  return (
    <KeyboardAvoidingView style={ui.column} enabled={visible} behavior="padding" keyboardVerticalOffset={top + topInset}>
      <ChatCharacter mood={chatMood(entries, streaming, input)} cheers={cheers} visible={visible} />
      <ScrollView ref={scroll} style={ui.column} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        onScrollBeginDrag={() => { atBottom.current = false; }} onScrollToTop={() => { atBottom.current = false; }}
        onScrollEndDrag={({ nativeEvent }) => settle(nativeEvent)} onMomentumScrollEnd={({ nativeEvent }) => settle(nativeEvent)}
        onContentSizeChange={() => { if (atBottom.current) scroll.current?.scrollToEnd({ animated: false }); }}
        onLayout={() => { if (atBottom.current) scroll.current?.scrollToEnd({ animated: false }); }}>
        <Text style={[ui.caption, styles.note]}>내 기록을 보고 답하는 AI예요. 틀릴 수 있고, 진료를 대신하지 않아요.</Text>
        {entries.length ? entries.map((entry) => (
          <Bubble key={entry.id} entry={entry} earlier={entry.createdAt !== undefined && localDate(new Date(entry.createdAt)) !== today} saved={savedReplies.includes(entry.id)} canRetry={!streaming} onRetry={send} question={questionFor(entries, entry)} onSave={saveProposal} onEdit={onEditMeal} />
        )) : (
          <View style={styles.suggestions}>
            <Text style={ui.sectionTitle}>무엇이든 편하게 물어보세요</Text>
            <Text style={ui.body}>먹은 음식을 말하면 식사 기록으로 정리해 드려요.</Text>
            {chatSuggestions.map((text) => <OutlineButton key={text} label={text} onPress={() => void send(text)} />)}
          </View>
        )}
        {error ? <Notice tone="error" text={error} /> : null}
      </ScrollView>
      {left <= 5 ? <Text style={[ui.caption, styles.left]}>{left ? `오늘 ${left}번 더 물어볼 수 있어요.` : "오늘 대화를 모두 썼어요. 내일 다시 이어서 이야기해요."}</Text> : null}
      <View style={styles.composer}>
        <TouchableOpacity style={styles.settings} onPress={() => setSettingsOpen(true)} accessibilityRole="button" accessibilityLabel="AI 설정"><Settings2 size={20} color={uiColors.muted} /></TouchableOpacity>
        <TextInput style={styles.input} value={input} onChangeText={setInput} multiline maxLength={1000} placeholder="식단이나 운동을 물어보세요" placeholderTextColor={colors.muted} accessibilityLabel="AI에게 보낼 내용" />
        {streaming ? (
          <TouchableOpacity style={styles.send} onPress={() => stop.current?.abort()} accessibilityRole="button" accessibilityLabel="답변 멈추기"><Square size={15} color={freshGreen.onFill} fill={freshGreen.onFill} /></TouchableOpacity>
        ) : (
          <TouchableOpacity style={[styles.send, (!input.trim() || !left) && ui.disabled]} disabled={!input.trim() || !left} onPress={() => void send(input)} accessibilityRole="button" accessibilityLabel="보내기" accessibilityState={{ disabled: !input.trim() || !left }}><ArrowUp size={20} color={freshGreen.onFill} strokeWidth={2.6} /></TouchableOpacity>
        )}
      </View>
      <BottomSheet visible={visible && settingsOpen} title="AI 설정" onClose={() => setSettingsOpen(false)}>
        <Text style={ui.body}>오늘 {chat.dailyLimit}번 중 {chat.usedToday}번 물어봤어요. 대화는 내 기록과 함께 보관하고, 언제든 지울 수 있어요.</Text>
        {error ? <Notice tone="error" text={error} /> : null}
        <OutlineButton label="대화 내용 모두 지우기" disabled={busy || streaming || !entries.length} onPress={() => confirmAction("대화를 모두 지울까요?", "지운 대화는 되돌릴 수 없어요. 저장한 식사 기록은 그대로 남아요.", "지우기", () => void change(() => api.clearChat(profileId)))} />
        <OutlineButton label="AI 기능 끄기" disabled={busy || streaming} onPress={() => confirmAction("AI 기능을 끌까요?", "사진 분석, AI 대화, 글로 계산을 쓸 수 없게 돼요. 다른 기능은 그대로 쓸 수 있고, 다시 쓰려면 안내에 한 번 더 동의하면 돼요.", "끄기", () => void change(() => onAiConsent(false)))} />
        <OutlineButton muted label="문제 있는 답변 알리기" onPress={() => void Linking.openURL(`${getApiBaseUrl()}/support`).catch(() => setError("문의 페이지를 열지 못했어요."))} />
      </BottomSheet>
    </KeyboardAvoidingView>
  );
}

function message(reason: unknown, fallback: string): string {
  return reason instanceof ApiClientError ? reason.userMessage : fallback;
}

function questionFor(entries: readonly ChatEntry[], entry: ChatEntry): string {
  return entry.role === "user" ? entry.text : entries.find((item) => item.role === "user" && item.clientMessageId === entry.clientMessageId)?.text ?? "";
}

const Bubble = memo(function Bubble({ entry, question, earlier, saved, canRetry, onRetry, onSave, onEdit }: {
  readonly entry: ChatEntry;
  readonly question: string;
  /** Answered on another day, so one tap must not save it as today's meal. */
  readonly earlier: boolean;
  readonly saved: boolean;
  readonly canRetry: boolean;
  readonly onRetry: (text: string, key?: string) => Promise<void>;
  readonly onSave: (entry: ChatEntry) => Promise<void>;
  readonly onEdit: (estimate: MealEstimate, chatReplyId: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const mine = entry.role === "user";
  const { proposal } = entry;
  // Only this session's questions keep the id that lets the server continue the same question.
  const retry = canRetry && entry.clientMessageId && question && (entry.status === "failed" || entry.status === "interrupted");
  return (
    <View style={[styles.message, mine && styles.mine]}>
      {entry.text || entry.status === "pending" ? (
        <View style={[styles.bubble, mine ? styles.myBubble : styles.aiBubble]} accessibilityLiveRegion={entry.status === "pending" ? "none" : "polite"}>
          {entry.text ? <Text selectable style={styles.text}>{entry.text}</Text> : <ActivityIndicator accessibilityLabel="답변을 쓰는 중" color={freshGreen.indicator} />}
        </View>
      ) : null}
      {proposal ? (
        <View style={styles.proposal}>
          <Text style={ui.caption}>{mealTypeOptions.find((option) => option.value === proposal.mealType)?.label} · AI 추정</Text>
          <Text style={ui.strong}>{proposal.name}</Text>
          <Text style={styles.range}>{proposal.caloriesLow.toLocaleString()}~{proposal.caloriesHigh.toLocaleString()} <Text style={ui.caption}>kcal</Text></Text>
          <Text style={ui.caption}>단백질 {proposal.nutrition.proteinG}g · 탄수화물 {proposal.nutrition.carbsG}g · 지방 {proposal.nutrition.fatG}g</Text>
          {proposal.assumption ? <Text style={ui.caption}>{proposal.assumption}</Text> : null}
          {saved ? <Text style={styles.saved} accessibilityLiveRegion="polite">식사 기록에 저장했어요.</Text> : earlier ? (
            <OutlineButton label="이 값으로 식사 기록하기" onPress={() => onEdit(proposal, entry.id)} />
          ) : (
            <>
              <PrimaryButton label={`${proposal.nutrition.caloriesKcal.toLocaleString()}kcal로 기록`} busy={saving} onPress={() => { setSaving(true); void onSave(entry).finally(() => setSaving(false)); }} />
              <OutlineButton label="고쳐서 기록" disabled={saving} onPress={() => onEdit(proposal, entry.id)} />
            </>
          )}
        </View>
      ) : null}
      {entry.status === "interrupted" ? <Text style={ui.caption}>답변이 중간에 멈췄어요.</Text> : null}
      {entry.status === "failed" ? <Text style={ui.caption}>답변을 받지 못했어요.</Text> : null}
      {retry ? <OutlineButton label="다시 받기" onPress={() => void onRetry(question, entry.clientMessageId)} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: "center", padding: 22 },
  consent: { width: "100%", maxWidth: 560, alignSelf: "center", padding: 22, paddingBottom: 40 },
  list: { flexGrow: 1, width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 18, paddingVertical: 14, gap: 14 },
  note: { textAlign: "center" },
  suggestions: { gap: 10, paddingTop: 18 },
  message: { alignItems: "flex-start", gap: 6, maxWidth: "88%" },
  mine: { alignSelf: "flex-end", alignItems: "flex-end" },
  bubble: { borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10 },
  myBubble: { backgroundColor: freshGreen.track, borderBottomRightRadius: 4 },
  aiBubble: { backgroundColor: uiColors.cool, borderBottomLeftRadius: 4 },
  text: { color: uiColors.ink, fontSize: 15, lineHeight: 23 },
  proposal: { alignSelf: "stretch", minWidth: 240, gap: 6, borderWidth: 1, borderColor: freshGreen.fill, borderRadius: 12, backgroundColor: colors.surface, padding: 14 },
  range: { color: uiColors.ink, fontSize: 21, lineHeight: 28, fontWeight: "800", fontVariant: ["tabular-nums"] },
  saved: { color: freshGreen.ink, fontSize: 13, lineHeight: 19, fontWeight: "700" },
  left: { textAlign: "center", paddingVertical: 4 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 6, borderTopWidth: 1, borderTopColor: uiColors.line, backgroundColor: colors.surface, paddingHorizontal: 10, paddingVertical: 8 },
  settings: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  input: { flex: 1, minHeight: 44, maxHeight: 132, borderWidth: 1, borderColor: uiColors.outline, borderRadius: 22, paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11, color: uiColors.ink, fontSize: 15, lineHeight: 20 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: freshGreen.fill }
});
