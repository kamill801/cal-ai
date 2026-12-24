import type { WorkoutDay, WorkoutEffort } from "@cal-ai/shared";
import type { SetDraft } from "./workoutLog";

export interface ActiveSession {
  readonly planId: string;
  readonly day: WorkoutDay;
  readonly startedAt: number;
  /** Sent with the save, so a retry after a lost connection cannot log the workout twice. */
  readonly key: string;
  /** Ids of exercises swapped in or added for this workout only. */
  readonly added: readonly string[];
}

/** A workout that has not been saved yet. It is kept on this phone only. */
export interface WorkoutDraft {
  readonly session: ActiveSession;
  readonly drafts: Record<string, SetDraft[]>;
  readonly efforts: Partial<Record<string, WorkoutEffort>>;
  readonly notes: Record<string, string>;
}

export interface WorkoutDraftStore {
  load(): Promise<WorkoutDraft | undefined>;
  save(draft: WorkoutDraft): Promise<void>;
  clear(): Promise<void>;
}

const VERSION = 1;

export function serializeWorkoutDraft(profileId: string, draft: WorkoutDraft): string {
  return JSON.stringify({ version: VERSION, profileId, ...draft });
}

/** Anything unreadable, or saved for another profile, is treated as no draft at all. */
export function parseWorkoutDraft(profileId: string, text: string | null | undefined): WorkoutDraft | undefined {
  if (!text) return undefined;
  try {
    const { version, profileId: owner, session, drafts, efforts, notes } = JSON.parse(text) as Partial<WorkoutDraft> & { version?: number; profileId?: string };
    if (version !== VERSION || owner !== profileId || !session?.key || !Array.isArray(session.day?.exercises) || !Array.isArray(session.added) || typeof session.startedAt !== "number" || !drafts) return undefined;
    if (!session.day.exercises.every((exercise) => Array.isArray(drafts[exercise.id]))) return undefined;
    return { session, drafts, efforts: efforts ?? {}, notes: notes ?? {} };
  } catch {
    return undefined;
  }
}
