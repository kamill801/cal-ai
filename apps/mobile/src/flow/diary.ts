import type { FastingRecord, MealType, NutritionTarget } from "@cal-ai/shared";

export const mealTypeOptions = [
  { value: "breakfast", label: "아침" },
  { value: "lunch", label: "점심" },
  { value: "dinner", label: "저녁" },
  { value: "snack", label: "간식" }
] as const satisfies readonly { value: MealType; label: string }[];

export const nutritionFields = [
  { key: "caloriesKcal", label: "칼로리", unit: "kcal", max: 5000 },
  { key: "proteinG", label: "단백질", unit: "g", max: 500 },
  { key: "carbsG", label: "탄수화물", unit: "g", max: 800 },
  { key: "fatG", label: "지방", unit: "g", max: 500 }
] as const satisfies readonly { key: keyof NutritionTarget; label: string; unit: string; max: number }[];

export const fastingHourOptions = [12, 14, 16, 18] as const;

export function newRequestKey(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The same content gets the same key until it is saved, so trying again after a lost connection cannot save it twice. */
export function requestKeys(prefix: string): { for(content: unknown): string; saved(content: unknown): void } {
  const keys = new Map<string, string>();
  return {
    for(content) {
      const signature = JSON.stringify(content);
      const key = keys.get(signature) ?? newRequestKey(prefix);
      keys.set(signature, key);
      return key;
    },
    saved(content) { keys.delete(JSON.stringify(content)); }
  };
}

/** The phone's own date, "YYYY-MM-DD". */
export function localDate(now = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Monday to Sunday of the week that holds `date`. */
export function weekOf(date: string): string[] {
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, index) => shiftDate(date, index - weekday));
}

export function dayTitle(date: string, today: string): string {
  if (date === today) return "오늘";
  if (date === shiftDate(today, -1)) return "어제";
  const [, month, day] = date.split("-").map(Number);
  return `${month}월 ${day}일`;
}

export function clockTime(value = new Date()): string {
  return `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
}

/** Accepts "9:30", "09:30" and "0930". Empty means no time; undefined means it cannot be read. */
export function parseClock(value: string): string | undefined {
  const text = value.trim();
  if (!text) return "";
  const match = /^(\d{1,2}):?(\d{2})$/.exec(text);
  if (!match || +match[1] > 23 || +match[2] > 59) return undefined;
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

/** The moment a typed clock time stands for: the one nearest to a running fast's start, or else the latest one. Never in the future. */
export function fastingStart(clock: string, now: Date, runningSince?: string): Date | undefined {
  const time = parseClock(clock);
  if (!time) return undefined;
  const near = runningSince ? new Date(runningSince) : now;
  if (runningSince && time === clockTime(near)) return near;
  const distance = (at: Date) => Math.abs(at.getTime() - near.getTime());
  return [-1, 0, 1].map((days) => new Date(`${shiftDate(localDate(near), days)}T${time}:00`))
    .filter((at) => at.getTime() <= now.getTime())
    .sort((a, b) => distance(a) - distance(b))[0];
}

export type NutritionDraft = Record<keyof NutritionTarget, string>;

export function nutritionDraft(nutrition?: NutritionTarget): NutritionDraft {
  return Object.fromEntries(nutritionFields.map(({ key }) => [key, nutrition ? String(Math.round(nutrition[key])) : ""])) as NutritionDraft;
}

/** Calories are required. A blank macro is saved as 0, and the form says so. */
export function parseNutritionDraft(draft: NutritionDraft): NutritionTarget | undefined {
  const parsed = nutritionFields.map(({ key, max }) => {
    const text = draft[key].trim();
    if (!text) return key === "caloriesKcal" ? undefined : 0;
    return /^\d+$/.test(text) && +text <= max ? +text : undefined;
  });
  return parsed.includes(undefined) ? undefined : Object.fromEntries(nutritionFields.map(({ key }, index) => [key, parsed[index]])) as unknown as NutritionTarget;
}

export function scaleNutrition(nutrition: NutritionTarget, amount: number): NutritionTarget {
  return Object.fromEntries(nutritionFields.map(({ key, max }) => [key, Math.min(max, Math.round(nutrition[key] * amount))])) as unknown as NutritionTarget;
}

export function caloriesFromMacros({ proteinG, carbsG, fatG }: Omit<NutritionTarget, "caloriesKcal">): number {
  return proteinG * 4 + carbsG * 4 + fatG * 9;
}

/** Keeps protein and fat, and lets carbohydrate take up a change in the calorie goal. */
export function targetForCalories(target: NutritionTarget, caloriesKcal: number): NutritionTarget {
  const carbsG = Math.round((caloriesKcal - target.proteinG * 4 - target.fatG * 9) / 4);
  if (carbsG >= 20) return { ...target, caloriesKcal, carbsG };
  const ratio = caloriesKcal / target.caloriesKcal;
  return { caloriesKcal, proteinG: Math.round(target.proteinG * ratio), carbsG: Math.max(20, Math.round(target.carbsG * ratio)), fatG: Math.max(20, Math.round(target.fatG * ratio)) };
}

/** The same limits the server checks, worded for the form. */
export function targetProblem(target: NutritionTarget): string | undefined {
  if (target.caloriesKcal < 1200 || target.caloriesKcal > 4500) return "칼로리 목표는 1,200~4,500kcal 사이로 정해 주세요.";
  if (target.proteinG < 20 || target.carbsG < 20 || target.fatG < 20) return "단백질·탄수화물·지방은 각각 20g 이상으로 정해 주세요.";
  if (target.proteinG > 400 || target.carbsG > 700 || target.fatG > 250) return "단백질 400g, 탄수화물 700g, 지방 250g을 넘지 않게 정해 주세요.";
  const macros = caloriesFromMacros(target);
  if (Math.abs(macros - target.caloriesKcal) > Math.max(150, target.caloriesKcal * 0.1)) return `영양소를 더하면 약 ${macros.toLocaleString()}kcal예요. 칼로리와 비슷하게 맞춰 주세요.`;
  return undefined;
}

export function fastingProgress(record: FastingRecord, now: number): { elapsedMs: number; leftMs: number; percent: number; reached: boolean } {
  const elapsedMs = Math.max(0, (record.endedAt ? Date.parse(record.endedAt) : now) - Date.parse(record.startedAt));
  const targetMs = record.targetHours * 3_600_000;
  return { elapsedMs, leftMs: Math.max(0, targetMs - elapsedMs), percent: Math.min(100, Math.floor(elapsedMs / targetMs * 100)), reached: elapsedMs >= targetMs };
}

export function hoursAndMinutes(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ""}`;
}
