import AsyncStorage from "@react-native-async-storage/async-storage";
import { parseWorkoutDraft, serializeWorkoutDraft, type WorkoutDraftStore } from "../flow/workoutDraft";
import { ownerStorageKey } from "./ownerScope";

const WORKOUT_DRAFT_KEY = "cal-ai/workout-draft";

export function createWorkoutDraftStore(profileId: string, scope: string): WorkoutDraftStore {
  const key = ownerStorageKey(WORKOUT_DRAFT_KEY, scope);
  // One write at a time, so an older copy can never land after a newer one or after a clear.
  let work: Promise<unknown> = Promise.resolve();
  const queue = <T>(action: () => Promise<T>): Promise<T> => {
    const next = work.then(action, action);
    work = next.catch(() => undefined);
    return next;
  };
  return {
    load: () => queue(async () => parseWorkoutDraft(profileId, await AsyncStorage.getItem(key))),
    save: (draft) => queue(() => AsyncStorage.setItem(key, serializeWorkoutDraft(profileId, draft))),
    clear: () => queue(() => AsyncStorage.removeItem(key))
  };
}

export async function clearWorkoutDraft(scope: string): Promise<void> {
  await AsyncStorage.removeItem(ownerStorageKey(WORKOUT_DRAFT_KEY, scope));
}
