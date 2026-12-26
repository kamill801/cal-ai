import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const ts = createRequire(import.meta.url)("typescript");
const mobile = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cache = new Map();
let fetchStub;
function load(file, overrides = {}) {
  const path = resolve(mobile, file);
  if (cache.has(path)) return cache.get(path);
  const exports = {};
  cache.set(path, exports);
  const code = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(code, {
    exports, Date, Math, JSON, TextDecoder, ReadableStream, AbortController, Promise, console, setTimeout, clearTimeout, process: { env: {} }, fetch: (...args) => fetchStub(...args),
    require(name) {
      if (name in overrides) return overrides[name];
      if (name === "@cal-ai/shared") return load("../../packages/shared/src/index.ts");
      if (name.endsWith("config")) return { getApiBaseUrl: () => "https://fixture.invalid" };
      const next = resolve(dirname(path), name);
      return load(existsSync(next) && next.endsWith(".ts") ? next : `${next}.ts`, overrides);
    }
  });
  return exports;
}
// Values made inside the sandbox have another realm's prototypes.
const plain = (value) => JSON.parse(JSON.stringify(value));

const diary = load("src/flow/diary.ts");
const workout = load("src/flow/workoutLog.ts");
const drafts = load("src/flow/workoutDraft.ts");
const labels = load("src/flow/exerciseLabels.ts");
const chat = load("src/flow/chat.ts");
const stream = load("src/api/chatStream.ts");
const wire = load("../../packages/shared/src/wire.ts");

test("server and app field names convert both ways and leave empty values out", () => {
  assert.deepEqual(plain(wire.fromApi({ logged_on: "2026-12-24", estimated_1rm_kg: 80, items: [{ body_part: "legs", note: null }] })), { loggedOn: "2026-12-24", estimated1rmKg: 80, items: [{ bodyPart: "legs" }] });
  assert.deepEqual(plain(wire.toApi({ mealType: "lunch", eatenAt: undefined, nutrition: { proteinG: 0 } })), { meal_type: "lunch", nutrition: { protein_g: 0 } });
});

test("dates, clock times and weeks are read the way people write them", () => {
  assert.deepEqual(plain(diary.weekOf("2026-12-27")), ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
  assert.equal(diary.shiftDate("2026-03-01", -1), "2026-02-28");
  assert.equal(diary.dayTitle("2026-12-23", "2026-12-24"), "어제");
  assert.deepEqual(["9:30", "0930", "", "24:00", "아침"].map(diary.parseClock), ["09:30", "09:30", "", undefined, undefined]);
});

test("the same content keeps its request key until it is saved", () => {
  const keys = diary.requestKeys("water");
  const glass = ["2026-12-24", 200, undefined];
  const key = keys.for(glass);
  assert.equal(keys.for(["2026-12-24", 200, undefined]), key);
  assert.notEqual(keys.for(["2026-12-24", 500, undefined]), key);
  keys.saved(glass);
  assert.notEqual(keys.for(glass), key);
});

test("a fast's start time is read as the right day", () => {
  const at = (text) => new Date(text);
  const same = (value, text) => assert.equal(value?.getTime(), at(text).getTime());
  same(diary.fastingStart("20:00", at("2026-12-24T09:00:00")), "2026-12-23T20:00:00");
  same(diary.fastingStart("08:30", at("2026-12-24T09:00:00")), "2026-12-24T08:30:00");
  const running = at("2026-12-22T20:00:30").toISOString();
  same(diary.fastingStart("20:00", at("2026-12-24T09:00:00"), running), "2026-12-22T20:00:30");
  same(diary.fastingStart("00:30", at("2026-12-24T09:00:00"), running), "2026-12-23T00:30:00");
  same(diary.fastingStart("21:00", at("2026-12-22T20:10:00"), running), "2026-12-21T21:00:00");
  assert.equal(diary.fastingStart("25:00", at("2026-12-24T09:00:00")), undefined);
});

test("a routine goal must be an amount one set can record", () => {
  assert.equal(workout.parseGoal("8 ~ 12", "reps"), "8-12");
  assert.equal(workout.parseGoal("100", "reps"), "100");
  assert.equal(workout.parseGoal("101", "reps"), undefined);
  assert.equal(workout.parseGoal("240", "minutes"), "240");
  assert.equal(workout.parseGoal("241", "minutes"), undefined);
  assert.equal(workout.parseGoal("600", "seconds"), "600");
  assert.equal(workout.parseGoal("12-8", "reps"), undefined);
  assert.equal(workout.parseGoal("0", "reps"), undefined);
});

test("nutrition forms need calories, treat blank macros as zero and refuse unsafe targets", () => {
  assert.equal(diary.parseNutritionDraft({ caloriesKcal: "", proteinG: "10", carbsG: "", fatG: "" }), undefined);
  assert.deepEqual(plain(diary.parseNutritionDraft({ caloriesKcal: "500", proteinG: "", carbsG: "60", fatG: "" })), { caloriesKcal: 500, proteinG: 0, carbsG: 60, fatG: 0 });
  assert.equal(diary.parseNutritionDraft({ caloriesKcal: "50.5", proteinG: "", carbsG: "", fatG: "" }), undefined);
  assert.deepEqual(plain(diary.scaleNutrition({ caloriesKcal: 301, proteinG: 10, carbsG: 20, fatG: 5 }, 0.5)), { caloriesKcal: 151, proteinG: 5, carbsG: 10, fatG: 3 });
  assert.match(diary.targetProblem({ caloriesKcal: 900, proteinG: 80, carbsG: 80, fatG: 30 }), /1,200/);
  assert.match(diary.targetProblem({ caloriesKcal: 2000, proteinG: 100, carbsG: 100, fatG: 30 }), /영양소를 더하면/);
  const next = diary.targetForCalories({ caloriesKcal: 2000, proteinG: 130, carbsG: 210, fatG: 60 }, 1800);
  assert.equal(diary.targetProblem(next), undefined);
  assert.equal(next.proteinG, 130);
});

test("cardio is saved in seconds with distance, and set kinds are kept", () => {
  assert.deepEqual(plain(workout.parseSetDraft({ amount: "30", load: "", distance: "5,2", completed: true }, 0, "minutes")), { setNumber: 1, durationSeconds: 1800, distanceKm: 5.2 });
  assert.deepEqual(plain(workout.parseSetDraft({ amount: "10", load: "20", type: "warmup", completed: true }, 1, "reps")), { setNumber: 2, repsCompleted: 10, loadKg: 20, setType: "warmup" });
  assert.equal(workout.parseSetDraft({ amount: "241", load: "", completed: true }, 0, "minutes"), null);
  assert.equal(workout.parseSetDraft({ amount: "10", load: "abc", completed: true }, 0, "reps"), null);
  assert.deepEqual(["normal", "warmup", "drop", "failure"].map(workout.nextSetType), ["warmup", "drop", "failure", "normal"]);
  const log = { setNumber: 1, durationSeconds: 1800, distanceKm: 5 };
  assert.equal(workout.setLogText(log), "30분 × 5km");
  assert.deepEqual(plain(workout.draftFromLog(log, "minutes")), { amount: "30", load: "", distance: "5" });
});

test("a finished set fills only the empty sets after it", () => {
  const blank = { amount: "", load: "", completed: false };
  const done = { amount: "8", load: "32.5", completed: false };
  assert.deepEqual(plain(workout.toggleSetDraft([blank, done, blank, { ...blank, amount: "6" }], 1)), [blank, { ...done, completed: true }, done, { ...blank, amount: "6" }]);
  assert.deepEqual(plain(workout.toggleSetDraft([{ ...done, type: "warmup" }, blank], 0)), [{ ...done, type: "warmup", completed: true }, blank]);
  assert.deepEqual(plain(workout.toggleSetDraft([{ ...done, completed: true }, blank], 0)), [done, blank]);
  assert.deepEqual(plain(workout.toggleSetDraft([blank], 3)), [blank]);
});

test("an exercise added mid-workout starts from the last time it was done", () => {
  const catalog = { id: "bench", name: "벤치프레스", bodyPart: "chest", equipment: "gym", measure: "reps", cues: [], custom: false };
  const sets = [{ setNumber: 1, loadKg: 20, repsCompleted: 15, setType: "warmup" }, { setNumber: 2, loadKg: 60, repsCompleted: 8 }, { setNumber: 3, loadKg: 60, repsCompleted: 7 }];
  const seen = workout.sessionExerciseFor(catalog, "added-1", [{ performedOn: "2026-12-20", exercises: [{ name: "벤치프레스", sets }] }]);
  assert.equal(seen.recommendedLoadKg, 60);
  assert.equal(seen.sets, 2);
  assert.equal(seen.lastPerformance.performedOn, "2026-12-20");
  assert.deepEqual(plain(workout.sessionExerciseInput(seen)), { id: "added-1", catalogId: "bench", sets: 2, reps: "8-12회", restSeconds: 90 });
  const first = workout.sessionExerciseFor(catalog, "added-2");
  assert.equal(first.recommendedLoadKg, undefined);
  assert.equal(first.lastPerformance, undefined);
  const advice = (measure, equipment) => workout.sessionExerciseFor({ id: "x", name: "새 운동", bodyPart: "other", measure, equipment }, "added-3").recommendationReason;
  assert.match(advice("reps", "gym"), /가벼운 무게/);
  for (const [measure, equipment] of [["minutes", "other"], ["seconds", "bodyweight"], ["reps", "bodyweight"]]) assert.doesNotMatch(advice(measure, equipment), /무게/);
});

test("the suggested workout time covers sets typed in afterwards", () => {
  const timed = [{ exerciseId: "run", completedSets: [{ setNumber: 1, durationSeconds: 1320 }] }, { exerciseId: "plank", completedSets: [{ setNumber: 1, durationSeconds: 45 }] }];
  assert.equal(workout.suggestedMinutes(2 * 60_000, timed), 23);
  assert.equal(workout.suggestedMinutes(50 * 60_000, timed), 50);
  assert.equal(workout.suggestedMinutes(0, []), 1);
  assert.equal(workout.suggestedMinutes(9_000 * 60_000, timed), 240);
});

test("an unsaved workout is restored only for its own profile and only when complete", () => {
  const draft = { session: { planId: "plan", key: "k", startedAt: 1, added: [], day: { id: "d", title: "전신", focus: "", exercises: [{ id: "squat" }] } }, drafts: { squat: [{ amount: "8", load: "60", completed: true }] }, efforts: {}, notes: { squat: "메모" } };
  const text = drafts.serializeWorkoutDraft("p1", draft);
  assert.deepEqual(plain(drafts.parseWorkoutDraft("p1", text)), draft);
  assert.equal(drafts.parseWorkoutDraft("p2", text), undefined);
  assert.equal(drafts.parseWorkoutDraft("p1", "{broken"), undefined);
  assert.equal(drafts.parseWorkoutDraft("p1", null), undefined);
  assert.equal(drafts.parseWorkoutDraft("p1", drafts.serializeWorkoutDraft("p1", { ...draft, drafts: {} })), undefined);
});

test("exercise search ignores spaces and filters by part or own exercises", () => {
  const list = [{ id: "1", name: "랫풀다운", bodyPart: "back" }, { id: "2", name: "레그 컬", bodyPart: "legs" }, { id: "3", name: "내 스쿼트", bodyPart: "legs", custom: true }];
  const ids = (...args) => plain(labels.findExercises(list, ...args).map((item) => item.id));
  assert.deepEqual(ids("랫 풀다운"), ["1"]);
  assert.deepEqual(ids("", "legs"), ["2", "3"]);
  assert.deepEqual(ids("", "custom"), ["3"]);
  assert.deepEqual(plain(workout.moveItem(["a", "b", "c"], 2, 0)), ["c", "a", "b"]);
  assert.deepEqual(plain(workout.moveItem(["a", "b"], 0, -1)), ["a", "b"]);
});

test("exercise search understands everyday names", () => {
  const names = ["달리기", "트레드밀 경사 걷기", "걷기", "워킹 런지", "푸시업", "어시스트 풀업", "덤벨 레터럴 레이즈", "루마니안 데드리프트", "덤벨 컬", "레그 컬"];
  const list = names.map((name) => ({ id: name, name, bodyPart: "other" }));
  const found = (query) => plain(labels.findExercises(list, query).map((item) => item.name));
  assert.deepEqual(found("러닝"), ["달리기", "트레드밀 경사 걷기"]);
  assert.deepEqual(found("런닝 머신"), ["달리기", "트레드밀 경사 걷기"]);
  assert.deepEqual(found("팔굽혀펴기"), ["푸시업"]);
  assert.deepEqual(found("턱걸이"), ["어시스트 풀업"]);
  assert.deepEqual(found("사레레"), ["덤벨 레터럴 레이즈"]);
  assert.deepEqual(found("RDL"), ["루마니안 데드리프트"]);
  assert.deepEqual(found("이두"), ["덤벨 컬"]);
  assert.deepEqual(found("없는운동"), []);
});

function streamed(chunks, onRead) {
  let index = 0;
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => { onRead?.(index); return index < chunks.length ? { done: false, value: chunks[index++] } : { done: true }; } }) } };
}
const event = (value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`;
const reply = { id: "r1", role: "assistant", text: "좋아요", status: "complete", reply_to: "m1", proposal: null, created_at: "2026-12-24T00:00:00Z" };

test("a streamed reply survives Korean letters and events split between chunks", async () => {
  const bytes = new TextEncoder().encode(event({ type: "start", message_id: "m1", reply_id: "r1" }) + event({ type: "delta", text: "좋" }) + event({ type: "delta", text: "아요" }) + event({ type: "done", reply, used_today: 3 }));
  const chunks = [];
  for (let at = 0; at < bytes.length; at += 5) chunks.push(bytes.slice(at, at + 5));
  let entries = chat.askQuestion([], "안녕", "c1");
  let used;
  const result = await stream.readChatStream(streamed(chunks), (item) => { entries = chat.applyChatEvent(entries, "c1", item); if (item.type === "done") used = item.usedToday; });
  assert.equal(result, "finished");
  assert.equal(used, 3);
  assert.deepEqual(plain(entries.map(({ role, text, status }) => ({ role, text, status }))), [{ role: "user", text: "안녕", status: "complete" }, { role: "assistant", text: "좋아요", status: "complete" }]);
});

test("a finished reply does not break the phone's own stream when the server closes", async () => {
  // Expo's real response class with a stand-in for its native half.
  const listeners = {};
  const emit = (name, value) => listeners[name]?.(value);
  class NativeResponse {
    addListener(name, listener) { listeners[name] = listener; }
    async startStreaming() { emit("didReceiveResponseData", new TextEncoder().encode(event({ type: "done", reply, used_today: 1 }))); }
    cancelStreaming() {}
  }
  const { FetchResponse } = load("../../node_modules/expo/src/winter/fetch/FetchResponse.ts", { "./ExpoFetchModule": { ExpoFetchModule: { NativeResponse } } });
  const seen = [];
  assert.equal(await stream.readChatStream({ ok: true, status: 200, body: new FetchResponse(() => {}).body }, (item) => seen.push(item.type)), "finished");
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.doesNotThrow(() => emit("didComplete"));
  assert.deepEqual(seen, ["done"]);
});

test("a dropped connection keeps what arrived, and a stopped reply is not called an error", async () => {
  const chunk = new TextEncoder().encode(event({ type: "delta", text: "절반" }));
  let entries = chat.askQuestion([], "질문", "c1");
  const apply = (item) => { entries = chat.applyChatEvent(entries, "c1", item); };
  assert.equal(await stream.readChatStream(streamed([chunk]), apply), "cut");
  entries = chat.closeReply(entries, "c1");
  assert.deepEqual(plain(entries.map((item) => item.status)), ["complete", "interrupted"]);
  const controller = new AbortController();
  assert.equal(await stream.readChatStream(streamed([chunk, chunk], (index) => { if (index === 1) controller.abort(); }), () => {}, controller.signal), "stopped");
  const unanswered = chat.closeReply(chat.askQuestion([], "질문", "c2"), "c2");
  assert.deepEqual(plain(unanswered.map((item) => item.status)), ["failed"]);
  assert.equal(chat.askQuestion(unanswered, "질문", "c2").length, 2, "asking again replaces the failed question");
});

test("the chat character listens, thinks until the first words, talks, and rests again", () => {
  let entries = chat.askQuestion([], "안녕", "c1");
  assert.equal(chat.chatMood([], false, ""), "idle");
  assert.equal(chat.chatMood([], false, "  "), "idle");
  assert.equal(chat.chatMood([], false, "점심"), "listening");
  assert.equal(chat.chatMood(entries, true, ""), "thinking");
  entries = chat.applyChatEvent(entries, "c1", { type: "delta", text: "안녕" });
  assert.equal(chat.chatMood(entries, true, "다음 질문"), "talking");
  assert.equal(chat.chatMood(chat.closeReply(entries, "c1"), false, ""), "idle");
});

test("the client streams chat with consent, converts names and reports a missing AI consent", async () => {
  const sent = [];
  const answers = [
    { ok: false, status: 403, json: async () => ({ detail: { code: "ai_consent_required", message: "동의가 필요해요.", retryable: false, kind: "validation" } }), text: async () => "", body: null },
    streamed([new TextEncoder().encode(event({ type: "done", reply, used_today: 1 }))])
  ];
  const { createCalAiApiClient } = load("src/api/client.ts");
  const client = createCalAiApiClient("https://fixture.invalid", "token", undefined, async (url, init) => { sent.push([url, JSON.parse(init.body), init.headers.Authorization]); return answers.shift(); });
  await assert.rejects(client.streamChat("p1", { message: "안녕", clientMessageId: "c1", loggedOn: "2026-12-24" }, { onEvent() {} }), (error) => error.code === "health_data_consent_required");
  assert.equal(sent.length, 0, "nothing is sent before the health consent is confirmed");
  fetchStub = async () => ({ ok: true, status: 200, json: async () => ({ policy_version: "v", health_data_consent: true, analytics_consent: false, consented_at: "2026-12-24T00:00:00Z" }) });
  await client.getPrivacyConsent();
  const ask = (onEvent) => client.streamChat("p1", { message: "안녕", clientMessageId: "c1", loggedOn: "2026-12-24" }, { onEvent });
  await assert.rejects(ask(() => {}), (error) => error.code === "ai_consent_required" && error.status === 403);
  const events = [];
  assert.equal(await ask((item) => events.push(item)), "finished");
  assert.equal(events[0].reply.replyTo, "m1");
  assert.deepEqual(sent[1], ["https://fixture.invalid/v1/profiles/p1/chat/messages", { message: "안녕", client_message_id: "c1", logged_on: "2026-12-24" }, "Bearer token"]);
});
