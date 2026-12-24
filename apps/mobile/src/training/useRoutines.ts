import type { RoutineInput, WorkoutRoutine, WorkoutRoutines } from "@cal-ai/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClientError, type CalAiApiClient } from "../api";
import { requestKeys } from "../flow/diary";

export interface Routines {
  /** Sent as planId for a workout from a routine, or a free one. */
  readonly planId: string;
  readonly list?: readonly WorkoutRoutine[];
  readonly error?: string;
  readonly reload: () => void;
  readonly save: (input: RoutineInput, routineId?: string) => Promise<void>;
  readonly remove: (routineId: string) => Promise<void>;
}

/** Read again after each saved workout, because the server then moves the next targets. */
export function useRoutines(api: CalAiApiClient, profileId: string, visible: boolean, refreshKey: unknown): Routines {
  const [data, setData] = useState<WorkoutRoutines>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [keys] = useState(() => requestKeys("routine"));
  const latestApi = useRef(api);
  latestApi.current = api;

  useEffect(() => {
    if (!visible) return;
    let current = true;
    setError(undefined);
    latestApi.current.getRoutines(profileId).then((value) => { if (current) setData(value); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof ApiClientError ? reason.userMessage : "루틴을 불러오지 못했어요."); });
    return () => { current = false; };
  }, [visible, profileId, refreshKey, attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  const save = useCallback(async (input: RoutineInput, routineId?: string) => {
    if (routineId) return setData(await latestApi.current.updateRoutine(profileId, input, routineId));
    setData(await latestApi.current.addRoutine(profileId, input, keys.for(input)));
    keys.saved(input);
  }, [profileId, keys]);
  const remove = useCallback(async (routineId: string) => setData(await latestApi.current.deleteRoutine(profileId, routineId)), [profileId]);

  return { planId: data?.planId ?? `routines-${profileId}`, list: data?.routines, error, reload, save, remove };
}
