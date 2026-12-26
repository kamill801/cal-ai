import type { CatalogExercise, CoachDashboard, RoutineInput, WorkoutDay, WorkoutEffort, WorkoutExercise, WorkoutHistory, WorkoutPlan, WorkoutPlanOptions, WorkoutRoutine, WorkoutSession, WorkoutSessionInput } from "@cal-ai/shared";
import { Pencil, Play, Plus, Timer, X } from "lucide-react-native";
import { Fragment, useEffect, useRef, useState } from "react";
import { Keyboard, ScrollView, Text, TouchableOpacity, Vibration, View } from "react-native";
import type { CalAiApiClient } from "../api";
import { BottomSheet } from "../components/BottomSheet";
import { EffortChoices, ExerciseEntry, SetInput } from "../components/ExerciseEntry";
import { ExercisePicker } from "../components/ExercisePicker";
import { FlowStatusCard } from "../components/FlowStatusCard";
import { TrustBuddy } from "../components/TrustBuddy";
import { Choices, Field, Notice, OutlineButton, Segments } from "../components/ui";
import { clockTime, dayTitle, localDate, newRequestKey } from "../flow/diary";
import type { FlowError, RequestStatus } from "../flow/scanToSaveFlow";
import type { ActiveSession, WorkoutDraftStore } from "../flow/workoutDraft";
import { buildWorkoutPerformance, clockSeconds, createSetDraft, exerciseMeasure, maxSessionExercises, maxWorkoutSets, parseSetDraft, restSecondsRemaining, sessionExerciseFor, sessionExerciseInput, suggestedMinutes, toggleSetDraft, type SetDraft } from "../flow/workoutLog";
import { colors, freshGreen } from "../theme";
import { useExerciseLibrary } from "../training/useExerciseLibrary";
import { useRoutines } from "../training/useRoutines";
import { RoutineEditorScreen } from "./RoutineEditorScreen";
import { TrainingRecordsPanel } from "./TrainingRecordsPanel";
import { styles } from "./TrainingScreen.styles";
import { WorkoutPlanSheet } from "./WorkoutPlanSheet";

interface TrainingProps {
  readonly api: CalAiApiClient;
  readonly profileId: string;
  readonly today: string;
  /** Goes up each time the chat opens this screen, which then shows today's workout. */
  readonly openedFromChat: number;
  readonly draftStore: WorkoutDraftStore;
  readonly dashboard?: CoachDashboard;
  readonly plan?: WorkoutPlan;
  readonly history?: WorkoutHistory;
  readonly savedWorkout?: WorkoutSession;
  readonly status: RequestStatus;
  readonly error?: FlowError;
  readonly visible: boolean;
  readonly refreshPending: boolean;
  /** Reads the records again after they could not be loaded. */
  readonly onRetry: () => void;
  readonly onRefresh: () => void;
  readonly onGenerate: (options: WorkoutPlanOptions) => void;
  readonly onPlanChange: (plan: WorkoutPlan) => void;
  readonly onHistoryChange: () => void;
  readonly onStart: (workoutDayId: string) => void;
  readonly onComplete: (input: WorkoutSessionInput) => Promise<boolean>;
}

interface RestTimer {
  readonly exerciseId: string;
  readonly setIndex: number;
  readonly deadline: number;
}

/** The day id for a workout that belongs to no plan or routine. */
const FREE_DAY = "free";

type Tab = "today" | "routines" | "records";
type Editor = { readonly kind: "day"; readonly day: WorkoutDay } | { readonly kind: "routine"; readonly routine?: WorkoutRoutine };

const tabs = [{ value: "today", label: "오늘" }, { value: "routines", label: "내 루틴" }, { value: "records", label: "기록" }] as const satisfies readonly { value: Tab; label: string }[];

export function TrainingScreen({ api, profileId, today, openedFromChat, draftStore, dashboard, plan, history, savedWorkout, status, error, visible, refreshPending, onRetry, onRefresh, onGenerate, onPlanChange, onHistoryChange, onStart, onComplete }: TrainingProps) {
  const [tab, setTab] = useState<Tab>("today");
  const [chosenDay, setChosenDay] = useState<string>();
  // A workout put together in the chat stands in front of the plan's days, for today only.
  const decided = dashboard?.training.today;
  const chatDay = decided?.fromPlan ? undefined : decided?.day;
  const days = [...(chatDay ? [chatDay] : []), ...(plan?.days ?? [])];
  const nextDay = days.find((item) => item.id === (chosenDay ?? decided?.day?.id ?? dashboard?.training.nextWorkoutDayId)) ?? plan?.days[(dashboard?.training.completedSessions ?? 0) % Math.max(plan.days.length, 1)];
  // A day looked at earlier must not hide a workout decided since, or stay for the next day.
  useEffect(() => setChosenDay(undefined), [today, openedFromChat, decided?.day?.id, decided?.day?.title]);
  useEffect(() => setTab("today"), [openedFromChat]);
  const [restored, setRestored] = useState(false);
  const [resumed, setResumed] = useState(false);
  const [session, setSession] = useState<ActiveSession>();
  const [drafts, setDrafts] = useState<Record<string, SetDraft[]>>({});
  const [efforts, setEfforts] = useState<Partial<Record<string, WorkoutEffort>>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [openExercise, setOpenExercise] = useState<string>();
  const [rest, setRest] = useState<RestTimer>();
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [duration, setDuration] = useState("");
  const [durationEdited, setDurationEdited] = useState(false);
  const [intensity, setIntensity] = useState<number>();
  const [sessionNote, setSessionNote] = useState("");
  const [performedOn, setPerformedOn] = useState(today);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [picker, setPicker] = useState<{ readonly swap?: WorkoutExercise }>();
  const [planning, setPlanning] = useState(false);
  const savingRef = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const library = useExerciseLibrary(api, profileId, visible);
  const routines = useRoutines(api, profileId, visible && tab === "routines", savedWorkout?.id);
  const day = session?.day ?? nextDay;
  const startDate = session ? localDate(new Date(session.startedAt)) : today;

  const performance = session?.day.exercises.flatMap((exercise) => {
    const item = buildWorkoutPerformance(exercise, drafts[exercise.id] ?? [], efforts[exercise.id], notes[exercise.id]);
    return item ? [item] : [];
  }) ?? [];
  const completedSets = performance.reduce((count, item) => count + item.setsCompleted, 0);
  const hasInvalidSet = session?.day.exercises.some((exercise) => (drafts[exercise.id] ?? []).some((item, index) => item.completed && !parseSetDraft(item, index, exerciseMeasure(exercise)))) ?? false;
  const validDuration = /^\d+$/.test(duration.trim()) && +duration >= 1 && +duration <= 240;
  const sessionExercises = session?.day.exercises.filter((exercise) => session.added.includes(exercise.id) && performance.some((item) => item.exerciseId === exercise.id)).map(sessionExerciseInput) ?? [];

  // A workout in progress survives the app being closed. It never leaves the phone until it is saved.
  useEffect(() => {
    let current = true;
    draftStore.load().catch(() => undefined).then((draft) => {
      if (!current) return;
      if (draft) {
        setSession(draft.session);
        setDrafts(draft.drafts);
        setEfforts(draft.efforts);
        setNotes(draft.notes);
        setOpenExercise(draft.session.day.exercises.find((exercise) => draft.drafts[exercise.id].some((item) => !item.completed))?.id);
        setResumed(true);
      }
      setRestored(true);
    });
    return () => { current = false; };
  }, [draftStore]);

  useEffect(() => {
    if (!restored) return;
    void (session ? draftStore.save({ session, drafts, efforts, notes }) : draftStore.clear()).catch(() => undefined);
  }, [draftStore, restored, session, drafts, efforts, notes]);

  useEffect(() => {
    if (!rest) return;
    const remaining = restSecondsRemaining(rest.deadline, Date.now());
    setSecondsLeft(remaining);
    if (!remaining) return;
    const ticker = setInterval(() => {
      const seconds = restSecondsRemaining(rest.deadline, Date.now());
      setSecondsLeft(seconds);
      if (seconds) return;
      clearInterval(ticker);
      Vibration.vibrate(500);
    }, 250);
    return () => clearInterval(ticker);
  }, [rest]);

  function startWorkout(planId = nextDay?.id === FREE_DAY ? routines.planId : plan?.id, workoutDay = nextDay) {
    if (!planId || !workoutDay || session || refreshPending) return;
    setSession({ planId, day: workoutDay, startedAt: Date.now(), key: newRequestKey("workout"), added: workoutDay.id === FREE_DAY ? workoutDay.exercises.map((exercise) => exercise.id) : [] });
    setDrafts(Object.fromEntries(workoutDay.exercises.map((exercise) => [exercise.id, emptySets(exercise)])));
    setEfforts({});
    setNotes({});
    setDuration("");
    setDurationEdited(false);
    setIntensity(undefined);
    setSessionNote("");
    setOpenExercise(workoutDay.exercises[0]?.id);
    setSaved(false);
    setResumed(false);
    setTab("today");
    onStart(workoutDay.id);
  }

  function startFreeWorkout() {
    startWorkout(routines.planId, { id: FREE_DAY, title: "자유 운동", focus: "", exercises: [] });
    setPicker({});
  }

  function updateSet(id: string, index: number, patch: Partial<SetDraft>) {
    setDrafts((current) => ({ ...current, [id]: (current[id] ?? []).map((item, i) => i === index ? { ...item, ...patch } : item) }));
  }

  function toggleSet(exercise: WorkoutExercise, index: number) {
    const item = drafts[exercise.id]?.[index];
    if (!item || (!item.completed && !parseSetDraft(item, index, exerciseMeasure(exercise)))) return;
    setDrafts((current) => ({ ...current, [exercise.id]: toggleSetDraft(current[exercise.id] ?? [], index) }));
    if (!item.completed) {
      Keyboard.dismiss();
      if (!exercise.restSeconds) return;
      setSecondsLeft(exercise.restSeconds);
      setRest({ exerciseId: exercise.id, setIndex: index, deadline: Date.now() + exercise.restSeconds * 1000 });
    } else if (rest?.exerciseId === exercise.id && rest.setIndex === index) {
      setRest(undefined);
    }
  }

  function changeSetCount(exercise: WorkoutExercise, add: boolean) {
    setDrafts((current) => {
      const sets = current[exercise.id] ?? [];
      if (add && sets.length < maxWorkoutSets) {
        const last = sets[sets.length - 1] ?? createSetDraft(exercise);
        return { ...current, [exercise.id]: [...sets, { ...last, completed: false }] };
      }
      if (!add && sets.length > 1 && !sets[sets.length - 1].completed) {
        return { ...current, [exercise.id]: sets.slice(0, -1) };
      }
      return current;
    });
  }

  function changeExercises(change: (exercises: readonly WorkoutExercise[]) => WorkoutExercise[], added?: string) {
    setSession((current) => current && {
      ...current, day: { ...current.day, exercises: change(current.day.exercises) }, added: added ? [...current.added, added] : current.added
    });
  }

  function pickExercise(choice: CatalogExercise) {
    const swap = picker?.swap;
    const fresh = sessionExerciseFor(choice, newRequestKey("exercise"), history?.sessions);
    const exercise = swap && exerciseMeasure(swap) === exerciseMeasure(fresh) ? { ...fresh, sets: swap.sets, reps: swap.reps, restSeconds: swap.restSeconds } : fresh;
    setPicker(undefined);
    setDrafts((current) => ({ ...current, [exercise.id]: emptySets(exercise) }));
    changeExercises((exercises) => swap ? exercises.map((item) => item.id === swap.id ? exercise : item) : [...exercises, exercise], exercise.id);
    setOpenExercise(exercise.id);
  }

  function finishWorkout() {
    if (!session || completedSets === 0 || hasInvalidSet) return;
    Keyboard.dismiss();
    if (!durationEdited) setDuration(String(suggestedMinutes(Date.now() - session.startedAt, performance)));
    setPerformedOn(startDate);
    setFinishing(true);
  }

  async function saveWorkout() {
    if (!session || refreshPending || savingRef.current || completedSets === 0 || !validDuration || hasInvalidSet) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await onComplete({
        planId: session.planId,
        workoutDayId: session.day.id,
        performedOn,
        durationMinutes: +duration,
        completedExerciseIds: performance.map((item) => item.exerciseId),
        exercisePerformance: performance,
        sessionRpe: intensity,
        note: sessionNote.trim() || undefined,
        sessionExercises,
        sessionTitle: session.day.id === FREE_DAY ? session.day.title : undefined,
        idempotencyKey: session.key
      });
      if (!ok) return;
      setFinishing(false);
      clearDraft();
      setSaved(true);
      scroll.current?.scrollTo({ y: 0, animated: true });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function clearDraft() {
    setSession(undefined);
    setDrafts({});
    setEfforts({});
    setNotes({});
    setRest(undefined);
    setOpenExercise(undefined);
    setDiscarding(false);
    setChosenDay(undefined);
    setResumed(false);
  }

  async function saveEditor(input: RoutineInput) {
    if (editor?.kind === "day") onPlanChange(await api.updatePlanDay(profileId, editor.day.id, input));
    else await routines.save(input, editor?.routine?.id);
    setEditor(undefined);
  }

  if (editor) {
    const source = editor.kind === "day" ? editor.day : editor.routine;
    const removable = editor.kind === "routine" ? editor.routine : undefined;
    return (
      <RoutineEditorScreen heading={editor.kind === "day" ? "오늘 계획 고치기" : source ? "루틴 고치기" : "새 루틴"} initialTitle={source?.title ?? ""} initialExercises={source?.exercises ?? []}
        library={library} onSave={saveEditor} onClose={() => setEditor(undefined)}
        onDelete={removable ? async () => { await routines.remove(removable.id); setEditor(undefined); } : undefined} />
    );
  }

  const proteinGoal = dashboard?.nutrition.target.proteinG ?? 0;
  const protein = dashboard?.nutrition.consumed.proteinG ?? 0;
  const proteinPercent = proteinGoal ? Math.min(100, Math.round(protein / proteinGoal * 100)) : 0;
  const loading = status === "loading";
  const startBlocked = loading || refreshPending || !restored;
  const showToday = Boolean(session) || tab === "today";
  const headline = session?.day.title ?? (tab === "routines" ? "내 루틴" : tab === "records" ? "운동 기록" : day?.title ?? "내 운동 루틴 만들기");
  const subtitle = session ? `${completedSets}세트 완료 · ${clockTime(new Date(session.startedAt))} 시작` : tab === "today" && day ? [`${day.exercises.length}개 종목`, plan && `약 ${plan.sessionMinutes}분`].filter(Boolean).join(" · ") : undefined;

  return (
    <View style={styles.screen}>
      {!session ? <View style={styles.tabs}><Segments label="운동 화면" options={tabs} value={tab} onChange={(value) => { setTab(value); setSaved(false); }} /></View> : null}
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text style={styles.eyebrow}>{session ? "운동 중" : tab === "today" ? "오늘의 운동" : "운동"}</Text>
            <Text accessibilityRole="header" style={styles.title}>{headline}</Text>
            {subtitle ? <Text style={styles.body}>{subtitle}</Text> : null}
          </View>
          {session ? (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="운동 취소" onPress={() => { Keyboard.dismiss(); setDiscarding(true); }} style={styles.iconButton}>
              <X size={20} color={colors.muted} />
            </TouchableOpacity>
          ) : <TrustBuddy size={78} pose="workout" still={!visible} />}
        </View>
        {resumed && session ? <Notice text="저장하지 않은 운동을 이어서 할 수 있어요." /> : null}
        {saved && !session ? <SavedSummary session={savedWorkout} /> : null}
        {refreshPending && !finishing ? <>
          <FlowStatusCard title="운동 기록은 저장됐어요" message="화면을 갱신해 최신 운동 기록을 확인해 주세요." />
          <PrimaryButton label={loading ? "기록 불러오는 중" : "저장된 기록 다시 불러오기"} disabled={loading} onPress={onRefresh} />
        </> : error && !finishing ? <FlowStatusCard error={error} onRetry={onRetry} /> : null}

        {showToday ? (
          <>
            {decided?.status === "rest" && !session ? <Notice text="오늘은 쉬는 날로 해 뒀어요. 마음이 바뀌면 바로 시작해도 돼요." /> : null}
            {!plan && !chatDay && !session ? <PrimaryButton label={loading ? "계획 만드는 중" : "운동 계획 만들기"} disabled={loading} onPress={() => setPlanning(true)} /> : null}
            {!session && days.length > 1 ? (
              <View style={styles.dayChoices}><Choices label="운동할 날 고르기" options={days.map((item) => ({ value: item.id, label: item.title }))} value={nextDay?.id} onChange={setChosenDay} /></View>
            ) : null}
            {day && !session ? <PrimaryButton label="운동 시작" disabled={startBlocked} onPress={() => startWorkout()} /> : null}
            {!session ? (
              <View style={styles.actionRow}>
                {nextDay && nextDay !== chatDay ? <OutlineButton icon={Pencil} label="종목 고치기" disabled={startBlocked} onPress={() => setEditor({ kind: "day", day: nextDay })} /> : null}
                <OutlineButton icon={Play} label="자유롭게 운동하기" disabled={startBlocked} onPress={startFreeWorkout} />
                {plan || chatDay ? <OutlineButton muted label={plan ? "계획 새로 만들기" : "운동 계획 만들기"} disabled={startBlocked} onPress={() => setPlanning(true)} /> : null}
              </View>
            ) : null}

            {day?.exercises.map((exercise, index) => (
              <Fragment key={`${session?.startedAt ?? "preview"}:${exercise.id}`}>
                {session && index === 1 && openExercise === day.exercises[0]?.id ? <Text style={styles.nextLabel}>다음 종목</Text> : null}
                <ExerciseEntry exercise={exercise} cues={library.exercises?.find((item) => item.id === exercise.catalogId)?.cues} sets={drafts[exercise.id] ?? []}
                  expanded={openExercise === exercise.id} effort={efforts[exercise.id]} note={notes[exercise.id]}
                  onExpand={() => setOpenExercise((value) => value === exercise.id ? undefined : exercise.id)}
                  actions={session ? {
                    onUpdate: (setIndex, patch) => updateSet(exercise.id, setIndex, patch),
                    onCheck: (setIndex) => toggleSet(exercise, setIndex),
                    onSetCount: (add) => changeSetCount(exercise, add),
                    onEffort: (effort) => setEfforts((value) => ({ ...value, [exercise.id]: value[exercise.id] === effort ? undefined : effort })),
                    onNote: (note) => setNotes((value) => ({ ...value, [exercise.id]: note })),
                    onRest: (restSeconds) => changeExercises((exercises) => exercises.map((item) => item.id === exercise.id ? { ...item, restSeconds } : item)),
                    onSwap: () => { Keyboard.dismiss(); setPicker({ swap: exercise }); },
                    onRemove: () => changeExercises((exercises) => exercises.filter((item) => item.id !== exercise.id))
                  } : undefined}
                />
              </Fragment>
            ))}
            {session ? (
              session.day.exercises.length < maxSessionExercises
                ? <View style={styles.actionRow}><OutlineButton icon={Plus} label="운동 추가" onPress={() => { Keyboard.dismiss(); setPicker({}); }} /></View>
                : <Text style={styles.caption}>한 번에 {maxSessionExercises}개까지 기록할 수 있어요.</Text>
            ) : null}
          </>
        ) : null}

        {showToday && !session && plan ? (
          <View style={styles.detailSection}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>이 계획에 반영한 것</Text>
            {plan.personalizationBasis.map((basis) => <Text key={basis} style={styles.body}>{basis}</Text>)}
            <Text style={styles.caption}>{plan.progressionRule}</Text>
            <Text style={styles.caption}>{plan.safetyNote}</Text>
          </View>
        ) : null}
        {showToday && !session && proteinGoal > 0 ? (
          <View style={styles.detailSection}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{`오늘 단백질 ${protein} / ${proteinGoal}g`}</Text>
            <View style={styles.progressTrack} accessible accessibilityRole="progressbar" accessibilityLabel="오늘 단백질 섭취 진행률" accessibilityValue={{ min: 0, max: 100, now: proteinPercent }}>
              <View style={[styles.progressFill, { width: `${proteinPercent}%` }]} />
            </View>
            <Text style={styles.body}>{dashboard?.nutrition.guidance}</Text>
          </View>
        ) : null}

        {!session && tab === "routines" ? (
          <>
            <PrimaryButton label="새 루틴 만들기" disabled={!restored} onPress={() => setEditor({ kind: "routine" })} />
            {routines.error ? <Notice tone="error" text={routines.error} onRetry={routines.reload} /> : null}
            {routines.list?.length === 0 ? <Text style={[styles.body, styles.routine]}>자주 하는 운동을 순서대로 모아 두면 바로 시작할 수 있어요.</Text> : null}
            {routines.list?.map((routine) => (
              <View key={routine.id} style={styles.routine}>
                <Text style={styles.sectionTitle}>{routine.title}</Text>
                <Text style={styles.caption}>{routine.exercises.map((exercise) => exercise.name).join(" · ")}</Text>
                <Text style={styles.caption}>{routine.lastPerformedOn ? `마지막 운동 ${dayTitle(routine.lastPerformedOn, today)}` : "아직 하지 않은 루틴이에요."}</Text>
                <View style={styles.actionRow}>
                  <OutlineButton icon={Play} label="시작" accessibilityLabel={`${routine.title} 시작`} disabled={startBlocked} onPress={() => startWorkout(routines.planId, { id: routine.id, title: routine.title, focus: "", exercises: routine.exercises })} />
                  <OutlineButton muted icon={Pencil} label="고치기" accessibilityLabel={`${routine.title} 고치기`} onPress={() => setEditor({ kind: "routine", routine })} />
                </View>
              </View>
            ))}
          </>
        ) : null}
        {!session && tab === "records" ? <TrainingRecordsPanel api={api} profileId={profileId} today={today} refreshKey={savedWorkout?.id} onDeleted={onHistoryChange} /> : null}
      </ScrollView>

      {session ? (
        <View style={[styles.footer, rest && styles.footerResting]}>
          {rest ? (
            <View style={styles.restBanner}>
              <Timer size={18} color={freshGreen.ink} />
              <View style={styles.timerCopy} accessible accessibilityLabel={secondsLeft ? `휴식 ${clockSeconds(secondsLeft)}` : "휴식 완료"}>
                {secondsLeft ? <><Text style={styles.timerLabel}>휴식</Text><Text style={styles.timerValue}>{clockSeconds(secondsLeft)}</Text></> : <Text style={styles.eyebrow}>휴식 완료</Text>}
              </View>
              {secondsLeft ? (
                <TouchableOpacity style={styles.restControl} onPress={() => setRest({ ...rest, deadline: rest.deadline + 15_000 })} accessibilityRole="button" accessibilityLabel="휴식 15초 늘리기">
                  <Text style={styles.eyebrow}>+15초</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity style={styles.restControl} onPress={() => setRest(undefined)} accessibilityRole="button" accessibilityLabel={secondsLeft ? "휴식 건너뛰기" : "휴식 안내 닫기"}>
                <Text style={styles.eyebrow}>{secondsLeft ? "건너뛰기" : "닫기"}</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          <View style={rest ? styles.compactFinish : styles.fullFinish}><PrimaryButton compact={!!rest} label="운동 끝내기" onPress={finishWorkout} disabled={completedSets === 0 || hasInvalidSet} /></View>
        </View>
      ) : null}

      <BottomSheet visible={visible && finishing} eyebrow="운동 마무리" title="오늘 운동은 어땠나요?" closeDisabled={saving} onClose={() => setFinishing(false)}>
        <Text style={styles.caption}>{performance.length}개 종목 · {completedSets}세트 완료</Text>
        <View style={styles.finishDuration}>
          <Text style={styles.strong}>운동 시간</Text>
          <View style={styles.minutesInput}>
            <View style={styles.minutesValue}>
              <SetInput label="운동 시간(분)" value={duration} onChange={(value) => { setDurationEdited(true); setDuration(value); }} disabled={saving} />
            </View>
            <Text style={styles.caption}>분</Text>
          </View>
        </View>
        {!validDuration ? <Text style={styles.validation}>1~240분 사이의 시간을 입력해 주세요.</Text> : null}
        {startDate !== today ? <Choices label="운동한 날" options={[{ value: startDate, label: dayTitle(startDate, today) }, { value: today, label: "오늘" }]} value={performedOn} onChange={setPerformedOn} disabled={saving} /> : null}
        <Text style={styles.caption}>체감 강도 (선택)</Text>
        <EffortChoices selected={intensity} disabled={saving} onSelect={(score) => setIntensity((value) => value === score ? undefined : score)} />
        <Field label="메모 (선택)" value={sessionNote} onChange={setSessionNote} multiline maxLength={500} placeholder="예: 어깨가 조금 뻐근했어요" disabled={saving} />
        {error ? <FlowStatusCard error={error} /> : null}
        <PrimaryButton label={saving ? "저장 중…" : "운동 기록 저장"} disabled={saving || !validDuration} onPress={() => void saveWorkout()} />
      </BottomSheet>
      <BottomSheet visible={visible && discarding} title="운동을 취소할까요?" onClose={() => setDiscarding(false)}>
        <Text style={styles.body}>아직 저장하지 않은 세트만 사라져요.</Text>
        <PrimaryButton label="계속 운동하기" onPress={() => setDiscarding(false)} />
        <TouchableOpacity style={styles.textButton} onPress={clearDraft} accessibilityRole="button">
          <Text style={styles.caption}>저장하지 않고 나가기</Text>
        </TouchableOpacity>
      </BottomSheet>
      <ExercisePicker visible={visible && picker !== undefined} title={picker?.swap ? `${picker.swap.name} 대신` : "운동 추가"} library={library} initialPart={picker?.swap?.bodyPart}
        usedIds={session?.day.exercises.map((exercise) => exercise.catalogId) ?? []} onPick={pickExercise} onClose={() => setPicker(undefined)} />
      <WorkoutPlanSheet visible={visible && planning} replacing={Boolean(plan)} onClose={() => setPlanning(false)} onSubmit={(options) => { setPlanning(false); setChosenDay(undefined); onGenerate(options); }} />
    </View>
  );
}

function emptySets(exercise: WorkoutExercise): SetDraft[] {
  return Array.from({ length: exercise.sets }, () => createSetDraft(exercise));
}

function SavedSummary({ session }: { readonly session?: WorkoutSession }) {
  const sets = session?.exercisePerformance.reduce((count, item) => count + item.setsCompleted, 0) ?? 0;
  return (
    <View style={styles.summary} accessibilityLiveRegion="polite">
      <Text style={styles.sectionTitle}>운동 기록을 저장했어요.</Text>
      {session ? (
        <>
          <Text style={styles.body}>{[session.workoutTitle, `${session.durationMinutes}분`, `${sets}세트`].filter(Boolean).join(" · ")}</Text>
          {session.newRecords?.length ? <Text style={styles.saved}>최고 기록: {session.newRecords.join(", ")}</Text> : null}
          {session.energy ? <Text style={styles.caption}>소모 열량은 약 {session.energy.lowKcal}~{session.energy.highKcal}kcal로 추정해요. 먹을 칼로리에는 더하지 않아요.</Text> : null}
          <Text style={styles.body}>{session.feedback}</Text>
        </>
      ) : null}
    </View>
  );
}

function PrimaryButton({ label, disabled, onPress, compact }: { readonly label: string; readonly disabled?: boolean; readonly onPress: () => void; readonly compact?: boolean }) {
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.primary, compact && styles.primaryCompact, disabled && styles.disabled]}>
      <Text style={[styles.primaryText, compact && styles.primaryCompactText]}>{label}</Text>
    </TouchableOpacity>
  );
}
