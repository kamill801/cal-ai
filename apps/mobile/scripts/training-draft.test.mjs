import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const ts = createRequire(import.meta.url)("typescript");
const source = ts.createSourceFile("TrainingScreen.tsx", readFileSync(new URL("../src/screens/TrainingScreen.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const screen = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "TrainingScreen");
const handlers = ["startWorkout", "saveWorkout", "clearDraft"].map((name) => {
  const handler = screen.body.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  return handler.getText(source);
});
const code = ts.transpileModule(handlers.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function harness() {
  const draft = { load: "22.5", reps: "8", completed: true };
  const context = {
    session: { planId: "plan-a", day: { id: "day-a" }, key: "workout-1", added: [] }, nextDay: { id: "day-b", exercises: [] },
    FREE_DAY: "free", routines: { planId: "routines-p" }, newRequestKey: () => "workout-2", emptySets: () => [], setTab() {},
    plan: { id: "plan-a" }, refreshPending: false, savingRef: { current: false }, completedSets: 1,
    validDuration: true, hasInvalidSet: false, duration: "30", intensity: undefined,
    drafts: { squat: [draft] }, performance: [{ exerciseId: "squat" }], sessionExercises: [], sessionNote: "", performedOn: "2026-12-24", notes: {}, scroll: { current: null },
    onStart() {}, onComplete: async () => true
  };
  for (const name of ["Drafts", "Session", "Rest", "Efforts", "Finishing", "Discarding", "OpenExercise", "Saved", "Saving", "Duration", "DurationEdited", "Intensity", "Notes", "ChosenDay", "Resumed", "SessionNote"]) {
    const key = name[0].toLowerCase() + name.slice(1);
    context[`set${name}`] = (value) => { context[key] = value; };
  }
  runInNewContext(code, context);
  return context;
}

test("a failed POST preserves edited sets and permits a retry", async () => {
  const state = harness();
  state.onComplete = async () => false;
  await state.saveWorkout();
  assert.equal(state.drafts.squat[0].load, "22.5");
  assert.equal(state.savingRef.current, false);
  assert.equal(state.session.day.id, "day-a");
});

test("an acknowledged partial workout clears the draft and ends its rest timer", async () => {
  const state = harness();
  state.rest = { deadline: 45_000 };
  await state.saveWorkout();
  assert.equal(state.saved, true);
  assert.equal(state.session, undefined);
  assert.equal(state.rest, undefined);
  assert.equal(Object.keys(state.drafts).length, 0);
});

test("pending refresh blocks both session start and a duplicate save", async () => {
  const state = harness();
  state.refreshPending = true;
  state.onComplete = async () => assert.fail("duplicate workout POST");
  await state.saveWorkout();
  state.session = undefined;
  state.startWorkout();
  assert.equal(state.session, undefined);
  assert.equal(state.drafts.squat[0].completed, true);
});

test("a retried save repeats the same key and sends exercises added during the workout", async () => {
  const state = harness();
  const sent = [];
  state.sessionExercises = [{ id: "added-1", catalogId: "x", sets: 3, reps: "8-12회", restSeconds: 90 }];
  state.sessionNote = "  어깨 뻐근  ";
  state.onComplete = async (input) => { sent.push(input); return sent.length > 1; };
  await state.saveWorkout();
  await state.saveWorkout();
  assert.deepEqual(sent.map((input) => input.idempotencyKey), ["workout-1", "workout-1"]);
  assert.equal(sent[1].sessionExercises[0].id, "added-1");
  assert.equal(sent[1].note, "어깨 뻐근");
  assert.equal(sent[1].performedOn, "2026-12-24");
  assert.equal(state.session, undefined);
});

test("a workout chosen in the chat is saved as a free one under its own name, with all of its exercises", async () => {
  const state = harness();
  state.session = undefined;
  state.nextDay = { id: "free", title: "등 운동", exercises: [{ id: "chat-1" }, { id: "chat-2" }] };
  state.startWorkout();
  assert.equal(state.session.planId, "routines-p");
  assert.deepEqual([...state.session.added], ["chat-1", "chat-2"]);
  const sent = [];
  state.onComplete = async (input) => sent.push(input);
  await state.saveWorkout();
  assert.equal(sent[0].sessionTitle, "등 운동");
  // A day of the regular plan keeps the name the server knows.
  state.session = { planId: "plan-a", day: { id: "day-a", title: "전신" }, key: "k", added: [] };
  await state.saveWorkout();
  assert.equal(sent[1].sessionTitle, undefined);
});
