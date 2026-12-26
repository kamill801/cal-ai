import {
  fromApi, mapApiCoachDashboard, mapApiWorkoutPlan, toApi,
  type ApiCoachDashboard, type ApiWorkoutPlan, type CatalogExercise, type ChatMoment, type ChatState, type CoachDashboard, type CustomExerciseInput,
  type DirectMealInput, type FastingState, type FavoriteMeal, type MealEstimateResult, type MealInput, type MealLibrary, type MealType,
  type NutritionTarget, type NutritionTrend, type OnboardingRequest, type ProfileSettings, type RoutineInput, type TrainingStats,
  type WaterDay, type WorkoutPlan, type WorkoutRoutines
} from "@cal-ai/shared";

export type ApiMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type ApiCall = <T>(path: string, options?: { method?: ApiMethod; body?: unknown }) => Promise<T>;
export type FeatureApi = ReturnType<typeof createFeatureApi>;

/** Diary, training and AI text endpoints. Consent checks and errors are handled by `call`. */
export function createFeatureApi(call: ApiCall) {
  const at = (profileId: string, path: string) => `/v1/profiles/${encodeURIComponent(profileId)}/${path}`;
  const id = encodeURIComponent;
  async function send<T>(profileId: string, path: string, method: ApiMethod = "GET", body?: unknown): Promise<T> {
    return fromApi<T>(await call<unknown>(at(profileId, path), { method, body: body === undefined ? undefined : toApi(body) }));
  }

  return {
    addMeal: (profileId: string, input: DirectMealInput) => send<{ mealLogId?: string }>(profileId, "direct-meals", "POST", input),
    async updateMeal(profileId: string, mealId: string, input: MealInput): Promise<CoachDashboard> {
      return mapApiCoachDashboard(await call<ApiCoachDashboard>(at(profileId, `meal-logs/${id(mealId)}`), { method: "PATCH", body: toApi(input) }));
    },
    getMealLibrary: (profileId: string, query = "") => send<MealLibrary>(profileId, `meal-library${query ? `?q=${id(query)}` : ""}`),
    addFavoriteMeal: (profileId: string, input: { name: string; nutrition: NutritionTarget }) => send<FavoriteMeal>(profileId, "favorite-meals", "POST", input),
    async deleteFavoriteMeal(profileId: string, favoriteId: string): Promise<void> {
      await send(profileId, `favorite-meals/${id(favoriteId)}`, "DELETE");
    },
    logWater: (profileId: string, loggedOn: string, amountMl: number, idempotencyKey: string) => send<WaterDay>(profileId, "water-logs", "POST", { loggedOn, amountMl, idempotencyKey }),
    deleteWater: (profileId: string, logId: string) => send<WaterDay>(profileId, `water-logs/${id(logId)}`, "DELETE"),
    setWaterGoal: (profileId: string, waterGoalMl: number) => send<ProfileSettings>(profileId, "water-goal", "PUT", { waterGoalMl }),
    getFasting: (profileId: string) => send<FastingState>(profileId, "fasting"),
    startFasting: (profileId: string, startedAt: string, targetHours: number) => send<FastingState>(profileId, "fasting", "POST", { startedAt, targetHours }),
    updateFasting: (profileId: string, fastingId: string, startedAt: string, endedAt?: string) =>
      send<FastingState>(profileId, `fasting/${id(fastingId)}`, "PUT", { startedAt, endedAt }),
    deleteFasting: (profileId: string, fastingId: string) => send<FastingState>(profileId, `fasting/${id(fastingId)}`, "DELETE"),
    getNutritionTrend: (profileId: string, end: string, days: number) => send<NutritionTrend>(profileId, `nutrition-trend?end=${id(end)}&days=${days}`),
    getSettings: (profileId: string) => send<ProfileSettings>(profileId, "settings"),
    updateSettings: (profileId: string, input: OnboardingRequest, applyTarget: boolean) =>
      send<ProfileSettings>(profileId, `settings?apply_target=${applyTarget}`, "PUT", input),
    updateTarget: (profileId: string, target: NutritionTarget) => send<ProfileSettings>(profileId, "target", "PUT", target),

    getExercises: async (profileId: string) => (await send<{ exercises: CatalogExercise[] }>(profileId, "exercises")).exercises,
    addExercise: (profileId: string, input: CustomExerciseInput) => send<CatalogExercise>(profileId, "exercises", "POST", input),
    async deleteExercise(profileId: string, exerciseId: string): Promise<void> {
      await send(profileId, `exercises/${id(exerciseId)}`, "DELETE");
    },
    async updatePlanDay(profileId: string, dayId: string, input: RoutineInput): Promise<WorkoutPlan> {
      return mapApiWorkoutPlan(await call<ApiWorkoutPlan>(at(profileId, `workout-plan/days/${id(dayId)}`), { method: "PUT", body: toApi(input) }));
    },
    getRoutines: (profileId: string) => send<WorkoutRoutines>(profileId, "workout-routines"),
    addRoutine: (profileId: string, input: RoutineInput, idempotencyKey: string) => send<WorkoutRoutines>(profileId, "workout-routines", "POST", { ...input, idempotencyKey }),
    updateRoutine: (profileId: string, input: RoutineInput, routineId: string) => send<WorkoutRoutines>(profileId, `workout-routines/${id(routineId)}`, "PUT", input),
    deleteRoutine: (profileId: string, routineId: string) => send<WorkoutRoutines>(profileId, `workout-routines/${id(routineId)}`, "DELETE"),
    async deleteWorkoutSession(profileId: string, sessionId: string): Promise<void> {
      await send(profileId, `workout-sessions/${id(sessionId)}`, "DELETE");
    },
    getTrainingStats: (profileId: string, end: string) => send<TrainingStats>(profileId, `training-stats?end=${id(end)}`),

    getChat: (profileId: string, loggedOn: string) => send<ChatState>(profileId, `chat?logged_on=${loggedOn}`),
    /** Reads the conversation; the app's own next message is added first when there is one. */
    checkInChat: (profileId: string, moment: ChatMoment) => send<ChatState>(profileId, "chat/check-in", "POST", moment),
    answerChat: (profileId: string, input: ChatMoment & { questionId: string; choiceId: string }) => send<ChatState>(profileId, "chat/answers", "POST", input),
    /** Confirms a meal that was recorded from the conversation, with what is left for the day. */
    noteChatMeal: (profileId: string, input: ChatMoment & { mealId: string; photo: boolean; dayOver: boolean }) => send<ChatState>(profileId, "chat/meals", "POST", input),
    undoChatWorkout: (profileId: string, loggedOn: string) => send<ChatState>(profileId, `chat/workout?logged_on=${loggedOn}`, "DELETE"),
    /** `recipient` is the company AiConsent names; the server refuses an agreement that named another one. */
    setAiConsent: (profileId: string, accepted: boolean) => send<ChatState>(profileId, "chat/consent", "PUT", { accepted, recipient: "anthropic" }),
    clearChat: (profileId: string, loggedOn: string) => send<ChatState>(profileId, `chat?logged_on=${loggedOn}`, "DELETE"),
    estimateMeal: (profileId: string, text: string, mealType: MealType) => send<MealEstimateResult>(profileId, "meal-estimates", "POST", { text, mealType })
  };
}
