import type { CatalogExercise, ExerciseMeasure, RoutineExerciseInput, WorkoutEffort, WorkoutExercise, WorkoutExercisePerformance, WorkoutHistoryItem, WorkoutSetLog, WorkoutSetType } from "@cal-ai/shared";

export const maxWorkoutSets = 20;
export const maxSessionExercises = 15;
export const effortOptions = [
  { key: "easy", label: "가벼웠어요", score: 5 },
  { key: "on_target", label: "적당했어요", score: 7 },
  { key: "hard", label: "힘들었어요", score: 9 }
] as const;

/** Tapping a set number moves to the next kind. */
export const setTypeOptions = [
  { value: "normal", label: "본세트", mark: "" },
  { value: "warmup", label: "웜업", mark: "웜업" },
  { value: "drop", label: "드롭세트", mark: "드롭" },
  { value: "failure", label: "실패 지점까지", mark: "실패" }
] as const satisfies readonly { value: WorkoutSetType; label: string; mark: string }[];

export const measureUnits = { reps: "회", seconds: "초", minutes: "분" } as const satisfies Record<ExerciseMeasure, string>;
/** The largest amount one set accepts, in the unit the user types. */
export const amountLimits = { reps: 100, seconds: 600, minutes: 240 } as const satisfies Record<ExerciseMeasure, number>;

/** "10" or "8~12" as the server stores it, or undefined when it cannot be one set of this exercise. */
export function parseGoal(text: string, measure: ExerciseMeasure): string | undefined {
  const goal = text.replace(/\s/g, "").replace("~", "-");
  const match = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(goal);
  if (!match) return undefined;
  const [low, high] = [+match[1], +(match[2] ?? match[1])];
  return low >= 1 && low <= high && high <= amountLimits[measure] ? goal : undefined;
}

export interface SetDraft {
  readonly amount: string;
  readonly load: string;
  readonly distance?: string;
  readonly type?: WorkoutSetType;
  readonly completed: boolean;
}

export function exerciseMeasure({ reps }: Pick<WorkoutExercise, "reps">): ExerciseMeasure {
  return reps.includes("분") ? "minutes" : reps.includes("초") ? "seconds" : "reps";
}

export function createSetDraft(exercise: WorkoutExercise): SetDraft {
  const counted = exerciseMeasure(exercise) === "reps";
  return {
    amount: counted && exercise.recommendedReps !== undefined ? String(exercise.recommendedReps) : "",
    load: counted && exercise.recommendedLoadKg !== undefined ? String(exercise.recommendedLoadKg) : "",
    completed: false
  };
}

export function nextSetType(type: WorkoutSetType = "normal"): WorkoutSetType {
  const index = setTypeOptions.findIndex((option) => option.value === type);
  return setTypeOptions[(index + 1) % setTypeOptions.length].value;
}

function decimal(text: string | undefined, max: number): number | null | undefined {
  const value = (text ?? "").trim().replace(",", ".");
  if (!value) return undefined;
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && +value <= max ? +value : null;
}

export function parseSetDraft(draft: SetDraft, index: number, measure: ExerciseMeasure): WorkoutSetLog | null {
  const amount = draft.amount.trim();
  if (amount && (!/^\d+$/.test(amount) || +amount < 1 || +amount > amountLimits[measure])) return null;
  const load = measure === "reps" ? decimal(draft.load, 500) : undefined;
  const distance = measure === "minutes" ? decimal(draft.distance, 200) : undefined;
  if (load === null || distance === null) return null;
  return {
    setNumber: index + 1,
    ...(amount ? (measure === "reps" ? { repsCompleted: +amount } : { durationSeconds: +amount * (measure === "minutes" ? 60 : 1) }) : {}),
    ...(load !== undefined ? { loadKg: load } : {}),
    ...(distance !== undefined ? { distanceKm: distance } : {}),
    ...(draft.type && draft.type !== "normal" ? { setType: draft.type } : {})
  };
}

export function setProblem(measure: ExerciseMeasure): string {
  if (measure === "reps") return "무게는 0~500kg, 횟수는 1~100회로 입력해 주세요.";
  return measure === "seconds" ? "시간은 1~600초로 입력해 주세요." : "시간은 1~240분, 거리는 200km까지 입력해 주세요.";
}

/** Fills an empty form from an earlier set, so repeating last time takes one tap. */
export function draftFromLog(log: WorkoutSetLog, measure: ExerciseMeasure): Pick<SetDraft, "amount" | "load" | "distance"> {
  const amount = measure === "reps" ? log.repsCompleted : log.durationSeconds === undefined ? undefined : measure === "minutes" ? Math.round(log.durationSeconds / 60) : log.durationSeconds;
  return { amount: amount === undefined ? "" : String(amount), load: log.loadKg === undefined ? "" : String(log.loadKg), distance: log.distanceKm === undefined ? "" : String(log.distanceKm) };
}

/** Checks or clears one set. A finished working set fills the empty sets after it, where the user can still change them. */
export function toggleSetDraft(sets: readonly SetDraft[], index: number): SetDraft[] {
  const done = sets[index];
  if (!done) return [...sets];
  const carry = !done.completed && done.type !== "warmup";
  return sets.map((item, i) => {
    if (i === index) return { ...item, completed: !item.completed };
    if (!carry || i < index || item.completed || item.amount.trim() || item.load.trim() || item.distance?.trim()) return item;
    return { ...item, amount: done.amount, load: done.load, distance: done.distance };
  });
}

export function setLogText(log: WorkoutSetLog): string {
  const seconds = log.durationSeconds;
  return [
    log.loadKg !== undefined ? `${log.loadKg}kg` : "",
    log.repsCompleted !== undefined ? `${log.repsCompleted}회` : "",
    seconds !== undefined ? (seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}분` : `${seconds}초`) : "",
    log.distanceKm ? `${log.distanceKm}km` : ""
  ].filter(Boolean).join(" × ");
}

export function buildWorkoutPerformance(exercise: WorkoutExercise, drafts: readonly SetDraft[], effort?: WorkoutEffort, note?: string): WorkoutExercisePerformance | undefined {
  const measure = exerciseMeasure(exercise);
  const completedSets = drafts.flatMap((draft, index) => {
    const log = draft.completed ? parseSetDraft(draft, index, measure) : null;
    return log ? [log] : [];
  });
  return completedSets.length > 0 ? { exerciseId: exercise.id, setsCompleted: completedSets.length, completedSets, effort, ...(note?.trim() ? { note: note.trim() } : {}) } : undefined;
}

/** Minutes to suggest when finishing: the time on the clock, but never less than the timed sets, which may be typed in afterwards. */
export function suggestedMinutes(elapsedMs: number, performance: readonly WorkoutExercisePerformance[]): number {
  const timedSeconds = performance.flatMap((item) => item.completedSets ?? []).reduce((sum, item) => sum + (item.durationSeconds ?? 0), 0);
  return Math.max(1, Math.min(240, Math.round(elapsedMs / 60_000)), Math.min(240, Math.ceil(timedSeconds / 60)));
}

const starterTargets = {
  reps: { sets: 3, reps: "8-12회", restSeconds: 90 },
  seconds: { sets: 3, reps: "30초", restSeconds: 60 },
  minutes: { sets: 1, reps: "20분", restSeconds: 0 }
} as const satisfies Record<ExerciseMeasure, Pick<RoutineExerciseInput, "sets" | "reps" | "restSeconds">>;

export function routineExerciseFor(exercise: CatalogExercise): RoutineExerciseInput {
  return { catalogId: exercise.id, ...starterTargets[exercise.measure] };
}

function firstTimeAdvice({ measure, equipment }: CatalogExercise): string {
  if (measure === "minutes") return "처음 하는 운동이에요. 편하게 이어 갈 수 있는 속도로 시작해요.";
  if (measure === "seconds") return "처음 하는 운동이에요. 자세가 흐트러지지 않는 시간까지만 버텨요.";
  return `처음 하는 운동이에요. ${equipment === "bodyweight" ? "천천히 움직이며" : "가벼운 무게로"} 자세부터 익혀요.`;
}

/** An exercise swapped in or added during a workout, with what the user did last time if they have done it before. */
export function sessionExerciseFor(exercise: CatalogExercise, id: string, history: readonly WorkoutHistoryItem[] = []): WorkoutExercise {
  const last = history.find((session) => session.exercises?.some((item) => item.name === exercise.name));
  const sets = last?.exercises?.find((item) => item.name === exercise.name)?.sets ?? [];
  const working = sets.filter((item) => item.setType !== "warmup");
  const target = starterTargets[exercise.measure];
  return {
    id, name: exercise.name, catalogId: exercise.id, bodyPart: exercise.bodyPart, ...target,
    sets: Math.min(10, working.length || target.sets),
    targetRir: 2, rationale: "직접 고른 운동", progressionAction: "collect_baseline",
    recommendedLoadKg: working[0]?.loadKg, recommendedReps: working[0]?.repsCompleted,
    recommendationReason: sets.length ? "지난번 기록을 채워 두었어요. 오늘 컨디션에 맞게 고쳐 주세요." : firstTimeAdvice(exercise),
    ...(last && sets.length ? { lastPerformance: { setsCompleted: sets.length, completedSets: sets, performedOn: last.performedOn } } : {})
  };
}

export function sessionExerciseInput(exercise: WorkoutExercise): RoutineExerciseInput {
  return { id: exercise.id, catalogId: exercise.catalogId ?? exercise.id, sets: exercise.sets, reps: exercise.reps, restSeconds: exercise.restSeconds };
}

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (to < 0 || to >= next.length) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function restSecondsRemaining(deadlineMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

export function clockSeconds(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function workoutIntensityLabel(score?: number): string | undefined {
  return score === undefined ? undefined : effortOptions[score < 6 ? 0 : score < 9 ? 1 : 2].label;
}
