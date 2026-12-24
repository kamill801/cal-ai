import type { CoachDashboard, FastingRecord, WaterDay } from "@cal-ai/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClientError, type CalAiApiClient } from "../api";
import { weekOf } from "../flow/diary";

export interface Diary {
  readonly date: string;
  readonly select: (date: string) => void;
  /** The selected day. Today's records come from the app, earlier days are loaded here. */
  readonly dashboard?: CoachDashboard;
  readonly loggedDays: readonly string[];
  readonly loading: boolean;
  readonly error?: string;
  /** Reads the selected day and the week again after a record changed. */
  readonly reload: () => void;
  readonly setWater: (water: WaterDay, date: string) => void;
}

export function useDiary({ api, profileId, today, dashboard, enabled }: {
  readonly api: CalAiApiClient;
  readonly profileId?: string;
  readonly today: string;
  readonly dashboard?: CoachDashboard;
  readonly enabled: boolean;
}): Diary {
  const [date, setDate] = useState(today);
  const [past, setPast] = useState<CoachDashboard>();
  const [loggedDays, setLoggedDays] = useState<readonly string[]>([]);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const latestApi = useRef(api);
  latestApi.current = api;
  const lastToday = useRef(today);
  const waterChanges = useRef(0);
  const weekEnd = weekOf(date)[6];
  const mealCount = dashboard?.meals?.length;

  // Someone looking at "today" keeps looking at today after midnight.
  useEffect(() => {
    if (lastToday.current === today) return;
    const previous = lastToday.current;
    lastToday.current = today;
    setDate((current) => current === previous ? today : current);
  }, [today]);

  useEffect(() => {
    setPast(undefined);
    setLoggedDays([]);
    setDate(lastToday.current);
  }, [profileId]);

  useEffect(() => {
    if (!enabled || !profileId || date === today) return;
    let current = true;
    setError(undefined);
    const changesBefore = waterChanges.current;
    latestApi.current.getCoachDashboard(profileId, date).then((value) => {
      if (!current) return;
      // Read before the newest water record was saved: read once more instead of showing the older amount.
      if (waterChanges.current !== changesBefore) setRevision((count) => count + 1);
      else setPast(value);
    })
      .catch((reason: unknown) => { if (current) setError(reason instanceof ApiClientError ? reason.userMessage : "이 날의 기록을 불러오지 못했어요."); });
    return () => { current = false; };
  }, [enabled, profileId, date, today, revision]);

  useEffect(() => {
    if (!enabled || !profileId) return;
    let current = true;
    // The dots under the dates are a hint, so a failure here stays quiet.
    latestApi.current.getNutritionTrend(profileId, weekEnd, 7).then((trend) => { if (current) setLoggedDays(trend.days.filter((day) => day.mealsLogged > 0).map((day) => day.loggedOn)); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [enabled, profileId, weekEnd, mealCount, revision]);

  const select = useCallback((next: string) => {
    setError(undefined);
    setDate(next > lastToday.current ? lastToday.current : next);
  }, []);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const setWater = useCallback((water: WaterDay, changedDate: string) => {
    waterChanges.current += 1;
    setPast((current) => current?.date === changedDate ? { ...current, water } : current);
  }, []);
  // Just after midnight the app may still hold yesterday.
  const loaded = date === today ? dashboard : past;
  const shown = loaded?.date === date ? loaded : undefined;

  return { date, select, dashboard: shown, loggedDays, loading: date !== today && !shown && !error, error, reload, setWater };
}

export function withFasting(dashboard: CoachDashboard | undefined, fasting: FastingRecord | undefined): CoachDashboard | undefined {
  return dashboard && { ...dashboard, fasting };
}
