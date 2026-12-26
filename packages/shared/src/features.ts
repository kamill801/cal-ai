import type { DashboardMeal, MealType, NutritionTarget, OnboardingRequest, WorkoutExercise, WorkoutSetLog } from "./index";

export type MealSource = "manual" | "ai_text" | "ai_chat" | "favorite" | "repeat";

export interface MealInput {
  name: string;
  mealType: MealType;
  nutrition: NutritionTarget;
  loggedOn: string;
  /** Local clock time, "HH:MM". */
  eatenAt?: string;
}

export interface DirectMealInput extends MealInput {
  source: MealSource;
  idempotencyKey: string;
  /** The AI chat reply whose proposal this meal records. */
  chatReplyId?: string;
}

export interface FavoriteMeal {
  id: string;
  name: string;
  nutrition: NutritionTarget;
}

export interface FrequentMeal {
  name: string;
  nutrition: NutritionTarget;
  timesLogged: number;
  lastLoggedOn: string;
}

export interface MealLibrary {
  favorites: FavoriteMeal[];
  frequent: FrequentMeal[];
}

export interface WaterDay {
  goalMl: number;
  totalMl: number;
  lastLogId?: string;
}

export interface FastingRecord {
  id: string;
  startedAt: string;
  targetHours: number;
  endedAt?: string;
}

export interface FastingState {
  current?: FastingRecord;
  recent: FastingRecord[];
  safetyNote: string;
}

export interface DayNutrition {
  loggedOn: string;
  nutrition: NutritionTarget;
  mealsLogged: number;
  waterMl: number;
}

export interface NutritionTrend {
  target: NutritionTarget;
  days: DayNutrition[];
  daysLogged: number;
  average?: NutritionTarget;
  previousAverage?: NutritionTarget;
  daysOnTarget: number;
  summary: string;
}

export interface ProfileSettings {
  onboarding: OnboardingRequest;
  target: NutritionTarget;
  suggestedTarget: NutritionTarget;
  waterGoalMl: number;
  warnings: string[];
}

export type BodyPart = "chest" | "back" | "shoulders" | "arms" | "legs" | "glutes" | "core" | "cardio" | "other";
export type ExerciseEquipment = "gym" | "dumbbells" | "bodyweight" | "machine" | "cable" | "kettlebell" | "other";
export type ExerciseMeasure = "reps" | "seconds" | "minutes";
export type WorkoutSetType = "normal" | "warmup" | "drop" | "failure";

export interface CatalogExercise {
  id: string;
  name: string;
  bodyPart: BodyPart;
  equipment: ExerciseEquipment;
  measure: ExerciseMeasure;
  cues: string[];
  custom: boolean;
}

export interface CustomExerciseInput {
  name: string;
  bodyPart: BodyPart;
  equipment: ExerciseEquipment;
  measure: ExerciseMeasure;
}

export interface RoutineExerciseInput {
  /** Keeping an id keeps that exercise's history and next target. */
  id?: string;
  catalogId: string;
  sets: number;
  reps: string;
  restSeconds: number;
  note?: string;
}

export interface RoutineInput {
  title: string;
  exercises: RoutineExerciseInput[];
}

export interface WorkoutRoutine {
  id: string;
  title: string;
  exercises: WorkoutExercise[];
  lastPerformedOn?: string;
}

export interface WorkoutRoutines {
  /** Sent as planId when a workout from one of these routines is saved. */
  planId: string;
  routines: WorkoutRoutine[];
}

export interface WorkoutPlanOptions {
  daysPerWeek?: number;
  sessionMinutes?: number;
  equipment?: "bodyweight" | "dumbbells" | "gym";
  split?: "full_body" | "upper_lower" | "push_pull_legs";
}

export interface TrainingEnergyRange {
  lowKcal: number;
  highKcal: number;
}

export interface WorkoutHistoryExercise {
  name: string;
  sets: WorkoutSetLog[];
  note?: string;
}

export interface BodyPartVolume {
  bodyPart: BodyPart;
  sets: number;
  volumeKg: number;
  lastTrainedOn?: string;
}

export interface ExerciseRecord {
  name: string;
  bodyPart: BodyPart;
  bestLoadKg: number;
  bestReps: number;
  estimated1rmKg: number;
  achievedOn: string;
  lastPerformedOn: string;
  history: { performedOn: string; estimated1rmKg: number }[];
}

export interface TrainingStats {
  weekSessions: number;
  weekMinutes: number;
  weekSets: number;
  weekVolumeKg: number;
  previousWeekVolumeKg: number;
  activeWeeksInARow: number;
  bodyParts: BodyPartVolume[];
  records: ExerciseRecord[];
  trainedDays: string[];
  note: string;
}

/** An AI estimate the user still has to confirm. It is never saved on its own. */
export interface MealEstimate {
  name: string;
  mealType: MealType;
  caloriesLow: number;
  caloriesHigh: number;
  nutrition: NutritionTarget;
  assumption: string;
}

export interface MealEstimateResult {
  estimate?: MealEstimate;
  question?: string;
  remainingToday: number;
}

/** A button under a question. With `action` the app opens something itself instead of sending an answer. */
export interface ChatChoice {
  id: string;
  label: string;
  action?: "camera" | "album" | "open_workout";
  /** The meal a photo sent while this question is open belongs to. */
  mealType?: MealType;
}

export interface ChatWorkoutNote {
  date: string;
  title: string;
  exercises: string[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  status: "complete" | "interrupted";
  replyTo?: string;
  proposal?: MealEstimate;
  /** Written by the app's own rules, not by the AI. */
  fromApp?: boolean;
  choices?: ChatChoice[];
  /** A meal photo the user sent; the picture itself is not kept in the conversation. */
  photo?: boolean;
  mealId?: string;
  workout?: ChatWorkoutNote;
  createdAt: string;
}

export interface ChatMeal extends DashboardMeal {
  /** The diary day it is on now. */
  loggedOn: string;
}

export interface ChatState {
  consented: boolean;
  dailyLimit: number;
  usedToday: number;
  messages: ChatMessage[];
  /** Replies whose proposed meal is in the diary now. */
  savedReplyIds: string[];
  /** Meals recorded from this conversation as they are in the diary now; a deleted one is missing. */
  meals: ChatMeal[];
  /** The one question whose buttons still work. */
  openQuestionId?: string;
  /** The message whose workout is still today's. */
  workoutMessageId?: string;
}

/** The user's own day and hour, so questions fit the time where they are. */
export interface ChatMoment {
  loggedOn: string;
  hour: number;
}

export type ChatStreamEvent =
  | { type: "start"; messageId: string; replyId: string }
  | { type: "delta"; text: string }
  /** `recordsChanged` when the answer set or cancelled today's workout. */
  | { type: "done"; reply: ChatMessage; usedToday: number; recordsChanged?: boolean }
  | { type: "error"; message: string; reply?: ChatMessage; usedToday: number };

export type EditableMeal = Pick<DashboardMeal, "id" | "name" | "mealType" | "eatenAt" | "caloriesKcal" | "nutrition">;
