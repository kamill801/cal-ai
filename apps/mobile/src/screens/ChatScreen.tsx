import type { ChatChoice, ChatMeal, ChatState, CoachDashboard, MealEstimate, SavedImpactViewModel } from "@cal-ai/shared";
import { ArrowUp, Camera, Images, Settings2, Square } from "lucide-react-native";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Keyboard, KeyboardAvoidingView, Linking, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, type NativeScrollEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiClientError, getApiBaseUrl, type CalAiApiClient } from "../api";
import { AiConsent } from "../components/AiConsent";
import { BottomSheet } from "../components/BottomSheet";
import { ChatBubble, ChatChoices, PhotoBubble, TextBubble, type ChatActions } from "../components/ChatBubble";
import { ChatCharacter } from "../components/ChatCharacter";
import { ChatSummary } from "../components/ChatSummary";
import { confirmAction, Notice, OutlineButton, ui, uiColors } from "../components/ui";
import { answerQuestion, applyChatEvent, askQuestion, chatMoment, chatMood, chatSuggestions, closeReply, mergeMessages, type ChatEntry } from "../flow/chat";
import { advanceChatPhoto, chatPhotoStep, UNKNOWN_ANSWER, type ChatPhoto } from "../flow/chatPhoto";
import { dayTitle, localDate, newRequestKey } from "../flow/diary";
import { mealTypeForTime } from "../flow/mealTypeForTime";
import type { SelectedMealImage } from "../flow/selectedMealImage";
import { colors, freshGreen } from "../theme";

export type PhotoSource = "camera" | "album";

export interface ChatScreenProps {
  readonly api: CalAiApiClient;
  readonly profileId: string;
  readonly today: string;
  /** The screen stays mounted while another tab is open, so a reply or a photo can finish. */
  readonly visible: boolean;
  readonly dashboard?: CoachDashboard;
  /** Set when today's numbers could not be read. */
  readonly dashboardError?: string;
  readonly aiConsented: boolean;
  readonly onAiConsent: (accepted: boolean) => Promise<void>;
  /** Opens the camera or the album; undefined when nothing was chosen. */
  readonly onPickPhoto: (source: PhotoSource) => Promise<SelectedMealImage | undefined>;
  readonly onPhotoEvent: (event: "analysis_started" | "analysis_completed" | "analysis_failed") => void;
  /** Something in today's records changed here; a saved photo brings the new numbers along. */
  readonly onRecordsChanged: (impact?: SavedImpactViewModel) => void;
  readonly onEditEstimate: (estimate: MealEstimate, chatReplyId: string) => void;
  readonly onEditMeal: (meal: ChatMeal) => void;
  readonly onOpenDiet: () => void;
  readonly onOpenTraining: () => void;
  readonly onOpenSafety: () => void;
}

interface PhotoTask {
  readonly photo: ChatPhoto;
  readonly error?: { readonly text: string; readonly retryable: boolean };
}

/** How long the app keeps quiet under a proposed meal before it goes on with its own questions. */
const PROPOSAL_WAIT_MS = 30 * 60_000;

/** The first screen: the app says what comes next, and meals and workouts are recorded by talking. */
export function ChatScreen({ api, profileId, today, visible, dashboard, dashboardError, aiConsented, onAiConsent, onPickPhoto, onPhotoEvent, onRecordsChanged, onEditEstimate, onEditMeal, onOpenDiet, onOpenTraining, onOpenSafety }: ChatScreenProps) {
  const { top } = useSafeAreaInsets();
  const [chat, setChat] = useState<ChatState>();
  const [entries, setEntries] = useState<readonly ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cheers, setCheers] = useState(0);
  const [task, setTask] = useState<PhotoTask>();
  const [photoUris, setPhotoUris] = useState<Readonly<Record<string, string>>>({});
  /** What the user was about to do when the AI notice came up. */
  const [afterConsent, setAfterConsent] = useState<{ readonly run: () => void }>();
  const alive = useRef(true);
  const stop = useRef<AbortController | undefined>(undefined);
  const sending = useRef(false);
  // While a meal is on its way into the diary the app must not ask about that same meal.
  const recording = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const scroll = useRef<ScrollView>(null);
  const atBottom = useRef(true);
  const latestApi = useRef(api);
  latestApi.current = api;

  const lastEntry = entries[entries.length - 1];
  // When the AI proposed a meal that is not saved yet.
  const proposedAt = useRef<string | undefined>(undefined);
  proposedAt.current = lastEntry?.proposal && !chat?.savedReplyIds.includes(lastEntry.id) ? lastEntry.createdAt : undefined;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; stop.current?.abort(); };
  }, []);

  useEffect(() => {
    // The list is still shrinking when onLayout reports its new size, so scroll again once the keyboard is up.
    const shown = Keyboard.addListener("keyboardDidShow", () => { if (atBottom.current) scroll.current?.scrollToEnd({ animated: true }); });
    return () => shown.remove();
  }, []);

  /** One request at a time, so an older state of the conversation never replaces a newer one. */
  const request = useCallback(async (action: () => Promise<ChatState>): Promise<void> => {
    const run = queue.current.then(action).then((state) => {
      if (!alive.current) return;
      setChat(state);
      setEntries((current) => mergeMessages(current, state.messages));
    });
    queue.current = run.catch(() => undefined);
    await run;
  }, []);

  /** Reads the conversation. The app adds what it wants to say next, unless a meal is just being recorded. A proposal left alone does not keep it quiet. */
  const refresh = useCallback(async (): Promise<void> => {
    if (sending.current || recording.current) return;
    try {
      await request(() => Date.now() - Date.parse(proposedAt.current ?? "") < PROPOSAL_WAIT_MS ? latestApi.current.getChat(profileId, chatMoment().loggedOn) : latestApi.current.checkInChat(profileId, chatMoment()));
      setError(undefined);
    } catch (reason) {
      setError(message(reason, "대화를 불러오지 못했어요."));
    }
  }, [profileId, request]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    const subscription = AppState.addEventListener("change", (next) => { if (next === "active") void refresh(); });
    // Coming back from another screen, the list gets its height before its content, so onLayout alone stops short of the end.
    const settled = setTimeout(() => { if (atBottom.current) scroll.current?.scrollToEnd({ animated: false }); }, 80);
    return () => { subscription.remove(); clearTimeout(settled); };
  }, [visible, today, refresh]);

  async function change(action: () => Promise<void>, fallback = "요청을 처리하지 못했어요. 다시 시도해 주세요."): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (reason) {
      setError(message(reason, fallback));
    } finally {
      setBusy(false);
    }
  }

  /** The AI notice comes up once, right before the first thing that needs the AI. */
  function withConsent(run: () => void): void {
    if (aiConsented) return run();
    Keyboard.dismiss();
    setAfterConsent({ run });
  }

  function consentMissing(reason: unknown, run: () => void): boolean {
    // AI was turned off on another device.
    if (!(reason instanceof ApiClientError) || reason.code !== "ai_consent_required") return false;
    setAfterConsent({ run });
    return true;
  }

  async function send(text: string, key: string): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    const controller = new AbortController();
    stop.current = controller;
    atBottom.current = true;
    setInput("");
    setError(undefined);
    setStreaming(true);
    setEntries((current) => askQuestion(current, text, key));
    let answered = false;
    let recordsChanged = false;
    try {
      const result = await latestApi.current.streamChat(profileId, { message: text, clientMessageId: key, loggedOn: chatMoment().loggedOn }, {
        signal: controller.signal,
        onEvent(event) {
          setEntries((current) => applyChatEvent(current, key, event));
          if (event.type !== "done" && event.type !== "error") return;
          answered = event.type === "done";
          recordsChanged = event.type === "done" && Boolean(event.recordsChanged);
          proposedAt.current = event.type === "done" && event.reply.proposal ? event.reply.createdAt : undefined;
          setChat((current) => current && { ...current, usedToday: event.usedToday });
          if (event.type === "error") setError(event.message);
        }
      });
      if (result !== "finished") setEntries((current) => closeReply(current, key));
      if (result === "cut") setError("연결이 끊겨 답변이 끝까지 오지 않았어요. 다시 받기를 눌러 주세요.");
    } catch (reason) {
      setEntries((current) => closeReply(current, key));
      if (!consentMissing(reason, () => void send(text, key))) setError(message(reason, "답변을 가져오지 못했어요. 다시 시도해 주세요."));
    } finally {
      sending.current = false;
      setStreaming(false);
    }
    if (!answered || !alive.current) return;
    if (recordsChanged) onRecordsChanged();
    // The app may have its next question ready now.
    await refresh();
  }

  function submit(value: string, key = newRequestKey("chat")): void {
    const text = value.trim();
    if (text) withConsent(() => void send(text, key));
  }

  async function choosePhoto(source: PhotoSource): Promise<void> {
    if (recording.current) return;
    Keyboard.dismiss();
    recording.current = true;
    const image = await onPickPhoto(source).catch(() => undefined);
    if (!image) {
      recording.current = false;
      return;
    }
    const now = new Date();
    const askedAbout = entries.find((entry) => entry.id === chat?.openQuestionId && entryDay(entry, localDate(now)) === localDate(now))?.choices?.find((choice) => choice.mealType)?.mealType;
    await recordPhoto({ image, mealType: askedAbout ?? mealTypeForTime(now), loggedOn: localDate(now) });
  }

  async function recordPhoto(start: ChatPhoto): Promise<void> {
    recording.current = true;
    atBottom.current = true;
    setError(undefined);
    let photo = start;
    const progress = (next: ChatPhoto) => {
      if (next.analysis && !photo.analysis) onPhotoEvent("analysis_completed");
      photo = next;
      if (alive.current) setTask({ photo: next });
    };
    if (!start.jobId) onPhotoEvent("analysis_started");
    progress(start);
    try {
      progress(await advanceChatPhoto(latestApi.current, profileId, start, progress));
    } catch (reason) {
      recording.current = false;
      if (!photo.analysis) onPhotoEvent("analysis_failed");
      if (!alive.current) return;
      const retryable = !(reason instanceof ApiClientError) || reason.retryable;
      setTask({ photo, error: { text: message(reason, "사진을 분석하지 못했어요. 다시 시도해 주세요."), retryable: retryable || consentMissing(reason, () => void recordPhoto(photo)) } });
      return;
    }
    // A question about the photo or an empty plate waits for the user.
    recording.current = chatPhotoStep(photo) === "question";
    if (!photo.impact || !alive.current) return;
    onRecordsChanged(photo.impact);
    setCheers((count) => count + 1);
    const { mealLogId } = photo.impact;
    if (mealLogId) setPhotoUris((current) => ({ ...current, [mealLogId]: photo.image.uri }));
    await confirmMeal(mealLogId, true, photo.loggedOn);
    if (alive.current) setTask(undefined);
  }

  /** Has the app say what was recorded and what is left for the day. The meal itself is already saved. */
  async function confirmMeal(mealId: string | undefined, photo: boolean, loggedOn: string): Promise<void> {
    recording.current = false;
    if (!mealId) return refresh();
    const moment = chatMoment();
    // Midnight may pass between taking the photo and saving the meal.
    const dayOver = loggedOn !== moment.loggedOn;
    await request(() => latestApi.current.noteChatMeal(profileId, { ...moment, loggedOn, mealId, photo, dayOver }))
      .catch(() => setError("식사는 기록했어요. 대화에 표시하지 못해서 식단 화면에서 확인해 주세요."));
    if (dayOver) await refresh();
  }

  function dropPhoto(): void {
    recording.current = false;
    setTask(undefined);
  }

  const handlers: ChatActions = {
    retry: (text, key) => submit(text, key),
    choose: (entry, choice) => void choose(entry, choice),
    async saveProposal(entry) {
      if (!entry.proposal) return;
      const { name, mealType, nutrition } = entry.proposal;
      const { loggedOn } = chatMoment();
      setError(undefined);
      try {
        // One record per reply, however often the button is pressed.
        const { mealLogId } = await latestApi.current.addMeal(profileId, { name, mealType, nutrition, loggedOn, source: "ai_chat", idempotencyKey: `chat:${entry.id}`, chatReplyId: entry.id });
        setChat((current) => current && { ...current, savedReplyIds: [...current.savedReplyIds, entry.id] });
        setCheers((count) => count + 1);
        onRecordsChanged();
        await confirmMeal(mealLogId, false, loggedOn);
      } catch (reason) {
        setError(message(reason, "식사를 저장하지 못했어요. 다시 시도해 주세요."));
      }
    },
    editProposal: onEditEstimate,
    editMeal: onEditMeal,
    undoMeal: (meal) => confirmAction("식사 기록을 되돌릴까요?", `${meal.name} 기록을 지우고 남은 칼로리를 다시 계산해요.`, "되돌리기", () => void change(async () => {
      await latestApi.current.deleteMealLog(profileId, meal.id);
      onRecordsChanged();
      await refresh();
    }, "기록을 되돌리지 못했어요. 다시 시도해 주세요.")),
    undoWorkout: () => void change(async () => {
      await request(() => latestApi.current.undoChatWorkout(profileId, chatMoment().loggedOn));
      onRecordsChanged();
    }, "운동을 되돌리지 못했어요. 다시 시도해 주세요."),
    openTraining: onOpenTraining
  };
  // One stable object, so finished bubbles are not drawn again while an answer is being written.
  const latestHandlers = useRef(handlers);
  latestHandlers.current = handlers;
  const [actions] = useState<ChatActions>(() => ({
    retry: (...args) => latestHandlers.current.retry(...args),
    choose: (...args) => latestHandlers.current.choose(...args),
    saveProposal: (...args) => latestHandlers.current.saveProposal(...args),
    editProposal: (...args) => latestHandlers.current.editProposal(...args),
    editMeal: (...args) => latestHandlers.current.editMeal(...args),
    undoMeal: (...args) => latestHandlers.current.undoMeal(...args),
    undoWorkout: () => latestHandlers.current.undoWorkout(),
    openTraining: () => latestHandlers.current.openTraining()
  }));

  async function choose(entry: ChatEntry, choice: ChatChoice): Promise<void> {
    if (choice.action === "open_workout") return onOpenTraining();
    if (choice.action) return sendPhoto(choice.action);
    atBottom.current = true;
    await change(async () => {
      setEntries((current) => answerQuestion(current, entry.id, choice.label));
      try {
        await request(() => latestApi.current.answerChat(profileId, { ...chatMoment(), questionId: entry.id, choiceId: choice.id }));
      } catch (reason) {
        setEntries((current) => current.filter((item) => item.id !== `${entry.id}-answer`));
        // Answered on another device, or a new day began.
        if (reason instanceof ApiClientError && reason.status === 409) {
          onRecordsChanged();
          await refresh();
        }
        throw reason;
      }
      if (choice.id === "plan" || choice.id.startsWith("part:")) setCheers((count) => count + 1);
      onRecordsChanged();
    }, "답을 보내지 못했어요. 다시 눌러 주세요.");
  }

  function sendPhoto(source: PhotoSource): void {
    withConsent(() => void choosePhoto(source));
  }

  // Only the user's own scrolling moves the list away from the newest message; a keyboard opening must not.
  function settle({ contentOffset, targetContentOffset, contentSize, layoutMeasurement }: NativeScrollEvent): void {
    atBottom.current = (targetContentOffset ?? contentOffset).y + layoutMeasurement.height >= contentSize.height - 60;
  }

  if (afterConsent) {
    return (
      <ScrollView style={ui.screen} contentContainerStyle={styles.consent}>
        <AiConsent onAccept={async () => { await onAiConsent(true); setAfterConsent(undefined); afterConsent.run(); }} onDecline={() => setAfterConsent(undefined)} />
      </ScrollView>
    );
  }

  const step = task && !task.error ? chatPhotoStep(task.photo) : undefined;
  const photoBusy = step === "working" || step === "saved";
  const mood = photoBusy ? "thinking" : chatMood(entries, streaming, input);
  const header = (
    <View>
      <ChatCharacter mood={mood} cheers={cheers} visible={visible} />
      <TouchableOpacity style={styles.settings} onPress={() => setSettingsOpen(true)} accessibilityRole="button" accessibilityLabel="설정"><Settings2 size={21} color={uiColors.muted} /></TouchableOpacity>
      <ChatSummary dashboard={dashboard} onOpenDiet={onOpenDiet} onOpenTraining={onOpenTraining} />
    </View>
  );
  if (!chat) {
    return (
      <View style={ui.screen}>
        {header}
        <View style={styles.center}>{error ? <Notice tone="error" text={error} onRetry={() => void refresh()} /> : <ActivityIndicator color={freshGreen.indicator} />}</View>
        {settingsSheet()}
      </View>
    );
  }

  const left = Math.max(0, chat.dailyLimit - chat.usedToday);
  const cannotSend = !input.trim() || !left || photoBusy;
  const quiet = streaming || busy || task !== undefined;
  const spoken = entries.some((entry) => entry.role === "user" && !entry.fromApp);
  const workoutState = (entry: ChatEntry): "active" | "removed" | undefined => {
    if (!entry.workout) return undefined;
    if (entry.id === chat.workoutMessageId) return dashboard?.training.today?.status === "done" ? undefined : "active";
    // A new answer is not in the last state read from the server yet.
    return chat.messages.some((item) => item.id === entry.id) ? "removed" : undefined;
  };
  return (
    <KeyboardAvoidingView style={ui.screen} enabled={visible} behavior="padding" keyboardVerticalOffset={top}>
      {header}
      <ScrollView ref={scroll} style={styles.conversation} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        onScrollBeginDrag={() => { atBottom.current = false; }} onScrollToTop={() => { atBottom.current = false; }}
        onScrollEndDrag={({ nativeEvent }) => settle(nativeEvent)} onMomentumScrollEnd={({ nativeEvent }) => settle(nativeEvent)}
        onContentSizeChange={() => { if (atBottom.current) scroll.current?.scrollToEnd({ animated: false }); }}
        onLayout={() => { if (atBottom.current) scroll.current?.scrollToEnd({ animated: false }); }}>
        <Text style={[ui.caption, styles.note]}>내 기록을 보고 답하는 AI예요. 틀릴 수 있고, 진료를 대신하지 않아요.</Text>
        {entries.map((entry, index) => {
          const day = entryDay(entry, today);
          return (
            <Fragment key={entry.id}>
              {index > 0 && day !== entryDay(entries[index - 1], today) ? <Text style={[ui.caption, styles.note]}>{dayTitle(day, today)}</Text> : null}
              <ChatBubble entry={entry} earlier={day !== today} saved={chat.savedReplyIds.includes(entry.id)} canRetry={!streaming} question={questionFor(entries, entry)}
                open={!quiet && entry.id === chat.openQuestionId} meal={chat.meals.find((meal) => meal.id === entry.mealId)} photoUri={entry.mealId ? photoUris[entry.mealId] : undefined}
                workoutState={day === today ? workoutState(entry) : undefined} actions={actions} />
            </Fragment>
          );
        })}
        {task ? <PhotoProgress task={task} onAnswer={(answer) => void recordPhoto({ ...task.photo, answer })} onRetry={() => withConsent(() => void recordPhoto(task.photo))} onDrop={dropPhoto} /> : null}
        {!spoken && !quiet && !chat.openQuestionId && left ? (
          <View style={styles.suggestions}>
            <Text style={ui.caption}>이렇게 말해 보세요</Text>
            {chatSuggestions.map((text) => <OutlineButton key={text} label={text} onPress={() => submit(text)} />)}
          </View>
        ) : null}
        {error ? <Notice tone="error" text={error} /> : null}
        {!error && dashboardError && !dashboard ? <Notice tone="error" text={dashboardError} onRetry={() => onRecordsChanged()} /> : null}
      </ScrollView>
      {left <= 5 ? <Text style={[ui.caption, styles.left]}>{left ? `오늘 ${left}번 더 물어볼 수 있어요.` : "오늘 대화를 모두 썼어요. 사진과 버튼은 계속 쓸 수 있어요."}</Text> : null}
      <View style={styles.composer}>
        <TouchableOpacity style={[styles.tool, task && ui.disabled]} disabled={Boolean(task)} onPress={() => sendPhoto("camera")} accessibilityRole="button" accessibilityLabel="음식 사진 찍기"><Camera size={23} color={freshGreen.ink} /></TouchableOpacity>
        <TouchableOpacity style={[styles.tool, task && ui.disabled]} disabled={Boolean(task)} onPress={() => sendPhoto("album")} accessibilityRole="button" accessibilityLabel="앨범에서 음식 사진 고르기"><Images size={22} color={freshGreen.ink} /></TouchableOpacity>
        <TextInput style={styles.input} value={input} onChangeText={setInput} multiline maxLength={1000} placeholder="음식이나 운동을 말해 주세요" placeholderTextColor={colors.muted} accessibilityLabel="말차에게 보낼 내용" />
        {streaming ? (
          <TouchableOpacity style={styles.send} onPress={() => stop.current?.abort()} accessibilityRole="button" accessibilityLabel="답변 멈추기"><Square size={15} color={freshGreen.onFill} fill={freshGreen.onFill} /></TouchableOpacity>
        ) : (
          <TouchableOpacity style={[styles.send, cannotSend && ui.disabled]} disabled={cannotSend} onPress={() => submit(input)} accessibilityRole="button" accessibilityLabel="보내기" accessibilityState={{ disabled: cannotSend }}><ArrowUp size={20} color={freshGreen.onFill} strokeWidth={2.6} /></TouchableOpacity>
        )}
      </View>
      {settingsSheet()}
    </KeyboardAvoidingView>
  );

  function settingsSheet() {
    const close = () => setSettingsOpen(false);
    return (
      <BottomSheet visible={visible && settingsOpen} title="설정" onClose={close}>
        {chat ? <Text style={ui.body}>오늘 AI에게 {chat.dailyLimit}번 중 {chat.usedToday}번 물어봤어요. 버튼으로 답하거나 사진을 보낸 것은 세지 않아요.</Text> : null}
        <Text style={ui.body}>대화는 내 기록과 함께 보관하고, 언제든 지울 수 있어요.</Text>
        {error ? <Notice tone="error" text={error} /> : null}
        <OutlineButton label="대화 내용 모두 지우기" disabled={busy || streaming || !entries.length} onPress={() => confirmAction("대화를 모두 지울까요?", "지운 대화는 되돌릴 수 없어요. 저장한 식사와 운동 기록은 그대로 남아요.", "지우기", () => void change(async () => {
          await request(async () => {
            const cleared = await api.clearChat(profileId, chatMoment().loggedOn);
            setEntries([]);
            return cleared;
          });
          close();
        }))} />
        {aiConsented ? <OutlineButton label="AI 기능 끄기" disabled={busy || streaming} onPress={() => confirmAction("AI 기능을 끌까요?", "사진 분석, AI 대화, 글로 계산을 쓸 수 없게 돼요. 다른 기능은 그대로 쓸 수 있고, 다시 쓰려면 안내에 한 번 더 동의하면 돼요.", "끄기", () => void change(async () => { await onAiConsent(false); close(); }))} /> : null}
        <OutlineButton label="개인정보와 계정 관리" onPress={() => { close(); onOpenSafety(); }} />
        <OutlineButton muted label="문제 있는 답변 알리기" onPress={() => void Linking.openURL(`${getApiBaseUrl()}/support`).catch(() => setError("문의 페이지를 열지 못했어요."))} />
      </BottomSheet>
    );
  }
}

/** The photo that was just sent, until its meal is in the diary. */
function PhotoProgress({ task: { photo, error }, onAnswer, onRetry, onDrop }: { readonly task: PhotoTask; readonly onAnswer: (value: string) => void; readonly onRetry: () => void; readonly onDrop: () => void }) {
  const step = chatPhotoStep(photo);
  const question = photo.analysis?.clarificationQuestion;
  return (
    <>
      <PhotoBubble uri={photo.image.uri} />
      <View style={styles.reply}>
        {error ? (
          <>
            <TextBubble text={error.text} />
            <View style={styles.replyActions}>
              {error.retryable ? <OutlineButton label="다시 시도" onPress={onRetry} /> : null}
              <OutlineButton muted label="그만두기" onPress={onDrop} />
            </View>
          </>
        ) : step === "question" && question ? (
          <>
            <TextBubble text={question.question} />
            <ChatChoices choices={[...question.options.filter((option) => option.value !== UNKNOWN_ANSWER).map((option) => ({ id: option.value, label: option.label })), { id: UNKNOWN_ANSWER, label: "잘 모르겠어요" }]} onChoose={(choice) => onAnswer(choice.id)} />
            <OutlineButton muted label="기록하지 않기" onPress={onDrop} />
          </>
        ) : step === "empty" ? (
          <>
            <TextBubble text="사진에서 음식을 찾지 못했어요. 다른 사진을 보내거나 무엇을 드셨는지 적어 주세요." />
            <OutlineButton muted label="알겠어요" onPress={onDrop} />
          </>
        ) : <TextBubble text="사진을 보고 있어요."><ActivityIndicator style={styles.looking} accessibilityLabel="사진을 분석하는 중" color={freshGreen.indicator} /></TextBubble>}
      </View>
    </>
  );
}

function message(reason: unknown, fallback: string): string {
  return reason instanceof ApiClientError ? reason.userMessage : fallback;
}

function entryDay(entry: ChatEntry, today: string): string {
  return entry.createdAt ? localDate(new Date(entry.createdAt)) : today;
}

function questionFor(entries: readonly ChatEntry[], entry: ChatEntry): string {
  if (!entry.clientMessageId) return "";
  return entry.role === "user" ? entry.text : entries.find((item) => item.role === "user" && item.clientMessageId === entry.clientMessageId)?.text ?? "";
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: "center", padding: 22 },
  consent: { width: "100%", maxWidth: 560, alignSelf: "center", padding: 22, paddingBottom: 40 },
  conversation: { flex: 1, borderTopWidth: 1, borderTopColor: uiColors.line },
  list: { flexGrow: 1, width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 16, paddingVertical: 14, gap: 12 },
  note: { textAlign: "center" },
  suggestions: { gap: 8, paddingTop: 10 },
  reply: { alignItems: "flex-start", gap: 8, maxWidth: "88%" },
  replyActions: { flexDirection: "row", gap: 8 },
  looking: { alignSelf: "flex-start", marginTop: 8 },
  left: { textAlign: "center", paddingVertical: 4 },
  settings: { position: "absolute", top: 6, right: 8, width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  composer: { flexDirection: "row", alignItems: "flex-end", borderTopWidth: 1, borderTopColor: uiColors.line, backgroundColor: colors.surface, paddingHorizontal: 8, paddingVertical: 8 },
  tool: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  input: { flex: 1, minHeight: 44, maxHeight: 132, marginHorizontal: 6, borderWidth: 1, borderColor: uiColors.outline, borderRadius: 22, paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11, color: uiColors.ink, fontSize: 15, lineHeight: 20 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: freshGreen.fill }
});
