import type { CatalogExercise, CustomExerciseInput } from "@cal-ai/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClientError, type CalAiApiClient } from "../api";

export interface ExerciseLibrary {
  readonly exercises?: readonly CatalogExercise[];
  readonly error?: string;
  readonly reload: () => void;
  readonly add: (input: CustomExerciseInput) => Promise<CatalogExercise>;
  readonly remove: (exerciseId: string) => Promise<void>;
}

/** Loaded once, the first time the workout tab opens. */
export function useExerciseLibrary(api: CalAiApiClient, profileId: string, visible: boolean): ExerciseLibrary {
  const [exercises, setExercises] = useState<readonly CatalogExercise[]>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const latestApi = useRef(api);
  latestApi.current = api;
  const needed = visible && !exercises;

  useEffect(() => {
    if (!needed) return;
    let current = true;
    setError(undefined);
    latestApi.current.getExercises(profileId).then((value) => { if (current) setExercises(value); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof ApiClientError ? reason.userMessage : "운동 목록을 불러오지 못했어요."); });
    return () => { current = false; };
  }, [needed, profileId, attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  const add = useCallback(async (input: CustomExerciseInput) => {
    const created = await latestApi.current.addExercise(profileId, input);
    setExercises((current) => [created, ...(current ?? [])]);
    return created;
  }, [profileId]);
  const remove = useCallback(async (exerciseId: string) => {
    await latestApi.current.deleteExercise(profileId, exerciseId);
    setExercises((current) => current?.filter((exercise) => exercise.id !== exerciseId));
  }, [profileId]);

  return { exercises, error, reload, add, remove };
}
