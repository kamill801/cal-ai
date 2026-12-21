import type { MealType } from "@cal-ai/shared";

/** Uses the phone's local time: 05-10 breakfast, 11-14 lunch, 17-21 dinner, otherwise snack. */
export function mealTypeForTime(now: Date): MealType {
  const hour = now.getHours();
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 15) return "lunch";
  if (hour >= 17 && hour < 22) return "dinner";
  return "snack";
}
