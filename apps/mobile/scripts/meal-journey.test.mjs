import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const mobile = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cache = new Map();
// Load actual app client, shared mappings and reducer. No fetch/HTTP response stubs.
function load(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const localRequire = (name) => {
    if (name === "react-native") return { Platform: { OS: "web" } };
    if (name.endsWith(".png")) return 0;
    const path = name === "@cal-ai/shared" ? resolve(mobile, "../../packages/shared/src/index.ts") : resolve(dirname(filename), name);
    return load(existsSync(path) ? path : `${path}.ts`);
  };
  const code = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(code, { module, exports: module.exports, require: localRequire, process, fetch, URL, console, setTimeout, clearTimeout, AbortController }, { filename });
  return module.exports;
}

test("mobile photo → confirmation → save → home → workout → progress → session restore over HTTP", {
  skip: !process.env.CAL_AI_JOURNEY_API_URL,
}, async () => {
  const { createCalAiApiClient } = load(resolve(mobile, "src/api/client.ts"));
  const { createInitialScanToSaveState, scanToSaveReducer: reduce, mergeSavedMealDashboard } = load(resolve(mobile, "src/flow/scanToSaveFlow.ts"));
  const baseUrl = process.env.CAL_AI_JOURNEY_API_URL;
  const client = createCalAiApiClient(baseUrl, "journey-owner");
  const policy = await client.getPrivacyConsent();
  await client.updatePrivacyConsent({ policyVersion: policy.policyVersion, healthDataConsent: true, analyticsConsent: false });
  const profile = await client.createOnboarding({ age: 29, sex: "male", heightCm: 176, currentWeightKg: 82, targetWeightKg: 76, goalType: "recomp", activityLevel: "moderate", trainingFrequency: "3-4" });
  const profileId = profile.profileId;
  const today = new Date().toISOString().slice(0, 10);
  const before = await client.getCoachDashboard(profileId, today);
  assert.equal(before.meals.length, 0);
  let state = reduce(createInitialScanToSaveState(), { type: "START_SCAN", image: { uri: "file:///fixture-meal.png", localAssetId: "http-fixture", fileName: "meal.png", contentType: "image/png", byteSize: 100 } });
  const upload = await client.presignImageUpload({ localAssetId: "http-fixture", fileName: "meal.png", contentType: "image/png", byteSize: 100 });
  const completed = await client.completeImageUpload({ imageUploadId: upload.imageUploadId, objectKey: upload.objectKey, fileName: "meal.png", contentType: "image/png", byteSize: 100 });
  state = reduce(state, { type: "IMAGE_UPLOADED", imageUploadId: completed.imageUploadId, mealType: "dinner" });
  await client.setAiConsent(profileId, false);
  assert.equal((await client.getCoachDashboard(profileId, today)).aiConsented, false);
  await assert.rejects(client.createAnalysisJob({ imageUploadId: completed.imageUploadId, profileId, mealType: "dinner" }), { code: "ai_consent_required" });
  assert.equal((await client.setAiConsent(profileId, true)).consented, true);
  assert.equal((await client.getCoachDashboard(profileId, today)).aiConsented, true);
  const job = await client.createAnalysisJob({ imageUploadId: completed.imageUploadId, profileId, mealType: "dinner" });
  state = reduce(state, { type: "ANALYSIS_JOB_CREATED", analysisJobId: job.analysisJobId });
  state = reduce(state, { type: "ANALYSIS_JOB_LOADED", job: await client.getAnalysisJob(job.analysisJobId) });
  state = reduce(state, { type: "OPEN_CLARIFICATION" });
  assert.equal(state.screen, "clarifying");
  state = reduce(state, { type: "CHOOSE_CLARIFICATION", value: "half_bowl" });
  const answer = state.pendingCommand;
  const clarified = await client.submitClarification({ jobId: answer.jobId, questionKey: answer.questionKey, value: answer.value });
  state = reduce(state, { type: "CLARIFICATION_SUBMITTED", analysis: clarified.result, rangeNarrowing: clarified.rangeNarrowing });
  assert.equal(state.screen, "review");
  assert.equal(state.analysis.summary.caloriesKcal, 550);
  assert.equal(state.analysis.summary.confidenceGroup, "estimated");
  state = reduce(state, { type: "SAVE_MEAL" });
  const saving = state.pendingCommand;
  const input = { analysisJobId: saving.analysisJobId, resultId: saving.resultId, clarificationValue: saving.clarificationValue, profileId, loggedOn: today };
  const impact = await client.saveMealLog(input);
  const retried = await client.saveMealLog(input);
  assert.equal(impact.dashboard.meals[0].id, retried.dashboard.meals[0].id);
  const immediate = mergeSavedMealDashboard(before, impact);
  state = reduce(state, { type: "MEAL_SAVED", impact });
  state = reduce(state, { type: "RETURN_DASHBOARD" });
  assert.equal(state.screen, "today");
  assert.equal(immediate.nutrition.consumed.caloriesKcal, 550);
  const home = await client.getCoachDashboard(profileId, today);
  assert.equal(home.meals.length, 1);
  assert.equal(home.nutrition.consumed.caloriesKcal, state.dashboard.consumed.caloriesKcal);
  const plan = await client.generateWorkoutPlan(profileId);
  const day = plan.days[0];
  const session = await client.logWorkoutSession(profileId, { planId: plan.id, workoutDayId: day.id, performedOn: today, durationMinutes: 35, completedExerciseIds: day.exercises.map((exercise) => exercise.id), exercisePerformance: [], sessionRpe: 7 });
  assert.equal(session.completed, true);
  await client.logWeight(profileId, { loggedOn: today, weightKg: 80.5 });
  const earlier = new Date(); earlier.setUTCDate(earlier.getUTCDate() - 2);
  await client.logWeight(profileId, { loggedOn: earlier.toISOString().slice(0, 10), weightKg: 81.2 });
  await client.logWellness(profileId, { loggedOn: today, energy: 3, sleepQuality: 4, soreness: 2 });
  const restored = createCalAiApiClient(baseUrl, "journey-owner");
  await restored.getPrivacyConsent();
  assert.equal((await restored.getAuthenticatedProfile()).profileId, profileId);
  const [reopenedHome, history, progress] = await Promise.all([restored.getCoachDashboard(profileId, today), restored.getWorkoutHistory(profileId), restored.getProgress(profileId)]);
  assert.equal(history.sessions[0].durationMinutes, 35);
  assert.equal(reopenedHome.training.completedSessions, 1);
  assert.equal(progress.workoutsCompleted, 1);
  assert.equal(progress.latestWeightKg, 80.5);
  assert.equal(progress.weightHistory.at(-1).weightKg, 80.5);
  assert.equal(progress.weightChangeKg, -0.7);
  assert.equal(progress.latestWellness.sleepQuality, 4);
  assert.equal(reopenedHome.nutrition.consumed.caloriesKcal, 550);
  // Repeat is an explicit new meal, while retrying the original POST is not.
  const repeated = await restored.repeatMealLog(profileId, home.meals[0].id, today, "journey-repeat");
  assert.equal(repeated.dashboard.consumed.caloriesKcal, 1100);
  await restored.deleteMealLog(profileId, repeated.dashboard.meals[0].id);
  assert.equal((await restored.getCoachDashboard(profileId, today)).nutrition.consumed.caloriesKcal, 550);
});
