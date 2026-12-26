import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const ts = createRequire(import.meta.url)("typescript");
const mobile = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = () => new Promise((done) => setImmediate(done));

function loader(overrides = {}) {
  const cache = new Map();
  return function load(file) {
    const path = resolve(mobile, file);
    if (cache.has(path)) return cache.get(path);
    const exports = {};
    cache.set(path, exports);
    const code = ts.transpileModule(readFileSync(path, "utf8"), { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
    runInNewContext(code, {
      exports, React: overrides.react, Date, Math, JSON, Promise, AbortController, setTimeout, clearTimeout, process: { env: {} },
      require(name) {
        if (name in overrides) return overrides[name];
        if (name === "@cal-ai/shared") return load("../../packages/shared/src/index.ts");
        const next = resolve(dirname(path), name);
        const found = [next, `${next}.ts`, `${next}.tsx`, resolve(next, "index.ts")].find((item) => /\.tsx?$/.test(item) && existsSync(item));
        if (!found) throw new Error(`Unexpected module ${name}`);
        return load(found);
      }
    });
    return exports;
  };
}

class ApiClientError extends Error {
  constructor({ message = "문제가 생겼어요.", code = "x", status = 500, retryable = true } = {}) { super(message); Object.assign(this, { userMessage: message, code, status, retryable }); }
}
const pure = loader({ "../api/client": { ApiClientError }, "../api/imageUpload": { uploadImageToStorage: async () => assert.fail("upload must be passed in") } });
const chat = pure("src/flow/chat.ts");
const photoFlow = pure("src/flow/chatPhoto.ts");

test("a stored conversation replaces the local one but keeps a question that got no answer", () => {
  let entries = chat.applyChatEvent(chat.askQuestion([], "첫 질문", "c1"), "c1", { type: "start", messageId: "m1", replyId: "m1-reply" });
  entries = chat.applyChatEvent(entries, "c1", { type: "done", reply: { id: "m1-reply", role: "assistant", text: "답", status: "complete", createdAt: "x" }, usedToday: 1 });
  const stored = [{ id: "m1", role: "user", text: "첫 질문", status: "complete", createdAt: "x" }, { id: "m1-reply", role: "assistant", text: "답", status: "complete", createdAt: "x" }];
  assert.deepEqual(plain(chat.mergeMessages(entries, stored)).map((entry) => [entry.id, entry.clientMessageId]), [["m1", "c1"], ["m1-reply", "c1"]], "nothing is shown twice");

  const pending = chat.askQuestion(entries, "둘째 질문", "c2");
  const note = { id: "note", role: "assistant", text: "점심은 드셨어요?", status: "complete", fromApp: true, createdAt: "x" };
  assert.deepEqual(plain(chat.mergeMessages(pending, [...stored, note])).map((entry) => entry.id), ["m1", "m1-reply", "note", "local-c2", "local-c2-reply"]);

  // The server kept the question but could not answer it, so it can be asked again.
  let failed = chat.applyChatEvent(pending, "c2", { type: "start", messageId: "m2", replyId: "m2-reply" });
  failed = chat.applyChatEvent(failed, "c2", { type: "error", message: "실패", usedToday: 1 });
  const merged = chat.mergeMessages(failed, [...stored, { id: "m2", role: "user", text: "둘째 질문", status: "complete", createdAt: "x" }]);
  assert.deepEqual(plain(merged.at(-1)), { id: "m2", role: "user", text: "둘째 질문", status: "failed", createdAt: "x", clientMessageId: "c2" });
  assert.deepEqual(plain(chat.mergeMessages(entries, [])), [], "a cleared conversation stays empty");
});

test("today's workout is told in a few words", () => {
  const say = (today) => chat.workoutStatusText(today);
  assert.equal(say(undefined), "정하기 전");
  assert.equal(say({ status: "undecided", time: "evening", fromPlan: false }), "저녁");
  assert.equal(say({ status: "planned", time: "19:00", fromPlan: false, day: { title: "등 운동" } }), "19:00 등 운동");
  assert.equal(say({ status: "planned", fromPlan: true, day: { title: "전신 A" } }), "전신 A");
  assert.deepEqual([say({ status: "rest", fromPlan: false }), say({ status: "done", fromPlan: false })], ["쉬는 날", "완료"]);
  assert.deepEqual(plain(chat.chatMoment(new Date(2026, 11, 27, 0, 5))), { loggedOn: "2026-12-27", hour: 0 });
});

const question = { questionKey: "portion", question: "양이 어느 정도였나요?", helperText: "", type: "single_choice", options: [{ value: "half", label: "반 공기" }, { value: "unknown", label: "모름" }] };
const analysis = { id: "r1", mealName: "비빔밥", detectedFoods: [{ id: "f" }] };
const start = { image: { uri: "file://a.jpg" }, mealType: "lunch", loggedOn: "2026-12-27" };

function photoApi(jobs, overrides = {}) {
  const calls = [];
  const track = (name, result) => async (input) => { calls.push([name, input]); return typeof result === "function" ? result(input) : result; };
  return {
    calls,
    api: {
      createAnalysisJob: track("create", { analysisJobId: "j1" }), getAnalysisJob: track("read", () => jobs.shift()),
      submitClarification: track("clarify", { result: { ...analysis, mealName: "비빔밥 반 공기", clarificationQuestion: question } }),
      saveMealLog: track("save", { mealLogId: "meal-1" }), ...overrides
    },
    options: { upload: async () => { calls.push(["upload"]); return { imageUploadId: "u1" }; }, wait: async (ms) => { calls.push(["wait", ms]); } }
  };
}

test("a clear photo is analysed and saved without any further tap", async () => {
  const { calls, api, options } = photoApi([{ status: "queued" }, { status: "completed", result: { ...analysis, clarificationQuestion: question } }]);
  const seen = [];
  const done = await photoFlow.advanceChatPhoto(api, "p", start, (photo) => seen.push(photoFlow.chatPhotoStep(photo)), options);
  assert.equal(photoFlow.chatPhotoStep(done), "saved");
  assert.deepEqual(calls.map(([name]) => name), ["upload", "create", "read", "wait", "read", "save"]);
  assert.deepEqual(plain(calls.at(-1)[1]), { analysisJobId: "j1", resultId: "r1", clarificationValue: "unknown", profileId: "p", loggedOn: "2026-12-27" });
  assert.deepEqual(seen, ["working", "working", "saved"]);
});

test("an unclear photo waits for one answer, and not knowing is an answer too", async () => {
  const waiting = async (api, options) => photoFlow.advanceChatPhoto(api, "p", start, () => {}, options);
  const first = photoApi([{ status: "needs_clarification", result: { ...analysis, clarificationQuestion: question } }]);
  const asked = await waiting(first.api, first.options);
  assert.equal(photoFlow.chatPhotoStep(asked), "question");
  assert.ok(!first.calls.some(([name]) => name === "save"));
  const saved = await photoFlow.advanceChatPhoto(first.api, "p", { ...asked, answer: "half" }, () => {}, first.options);
  assert.equal(photoFlow.chatPhotoStep(saved), "saved");
  assert.deepEqual(first.calls.slice(-2).map(([name]) => name), ["clarify", "save"]);
  assert.equal(first.calls.at(-1)[1].clarificationValue, "half");

  const second = photoApi([]);
  await photoFlow.advanceChatPhoto(second.api, "p", { ...asked, answer: "unknown" }, () => {}, second.options);
  assert.deepEqual(second.calls.map(([name]) => name), ["save"]);
});

test("a photo without food is not saved", async () => {
  const { calls, api, options } = photoApi([{ status: "completed", result: { ...analysis, detectedFoods: [] } }]);
  assert.equal(photoFlow.chatPhotoStep(await photoFlow.advanceChatPhoto(api, "p", start, () => {}, options)), "empty");
  assert.ok(!calls.some(([name]) => name === "save"));
});

test("a retry goes on where it stopped, so it costs no second analysis", async () => {
  let offline = true;
  const { calls, api, options } = photoApi([{ status: "completed", result: analysis }], { saveMealLog: async () => { if (offline) throw new ApiClientError(); return { mealLogId: "meal-1" }; } });
  let reached = start;
  await assert.rejects(photoFlow.advanceChatPhoto(api, "p", start, (photo) => { reached = photo; }, options));
  offline = false;
  const before = calls.length;
  assert.equal(photoFlow.chatPhotoStep(await photoFlow.advanceChatPhoto(api, "p", reached, () => {}, options)), "saved");
  assert.equal(calls.length, before);

  // Only a failed job is started again, and a slow one is asked about again.
  const broken = photoApi([{ status: "failed", error: { message: "분석 실패" } }]);
  await assert.rejects(photoFlow.advanceChatPhoto(broken.api, "p", start, (photo) => { reached = photo; }, broken.options), /분석 실패/);
  assert.equal(reached.jobId, undefined);
  const slow = photoApi(Array.from({ length: 9 }, () => ({ status: "analyzing" })));
  await assert.rejects(photoFlow.advanceChatPhoto(slow.api, "p", start, (photo) => { reached = photo; }, slow.options), /오래 걸리고/);
  assert.equal(reached.jobId, "j1");
});

function hooks() {
  const slots = [];
  let cursor = 0;
  let dirty = true;
  const effects = [];
  const same = (left, right) => left && right && left.length === right.length && left.every((item, index) => Object.is(item, right[index]));
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), Fragment: "Fragment", memo: (component) => component,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => {
        const next = typeof value === "function" ? value(slots[index]) : value;
        if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; }
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useCallback(callback, dependencies) {
      const index = cursor++;
      if (!same(slots[index]?.dependencies, dependencies)) slots[index] = { callback, dependencies };
      return slots[index].callback;
    },
    useEffect(effect, dependencies) {
      const index = cursor++;
      if (same(slots[index]?.dependencies, dependencies)) return;
      const previous = slots[index];
      slots[index] = { dependencies };
      effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = effect(); });
    }
  };
  return { React, render(component, props) { cursor = 0; dirty = false; return component(props); }, run() { effects.splice(0).forEach((effect) => effect()); }, isDirty: () => dirty };
}

function nodes(tree) {
  return tree && typeof tree === "object" ? [tree, ...tree.children.flat(Infinity).flatMap(nodes)] : [];
}

const message = (id, extra = {}) => ({ id, role: "assistant", text: id, status: "complete", createdAt: new Date().toISOString(), ...extra });
const conversation = (extra = {}) => ({ consented: false, dailyLimit: 30, usedToday: 0, messages: [], savedReplyIds: [], meals: [], ...extra });

/** The real screen and its logic; only phones' parts and the server are replaced. */
function home({ api = {}, ...props } = {}) {
  const h = hooks();
  const calls = [];
  const component = (name) => name;
  const load = loader({
    react: h.React,
    "react-native": {
      ...Object.fromEntries(["ActivityIndicator", "KeyboardAvoidingView", "ScrollView", "Text", "TextInput", "TouchableOpacity", "View"].map((name) => [name, name])),
      AppState: { addEventListener: () => ({ remove() {} }) }, Keyboard: { addListener: () => ({ remove() {} }), dismiss() {} }, Linking: {}, StyleSheet: { create: (value) => value }
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 50, bottom: 0 }) },
    "lucide-react-native": { ArrowUp: "ArrowUp", Camera: "Camera", Images: "Images", Settings2: "Settings2", Square: "Square" },
    "../api": { ApiClientError, getApiBaseUrl: () => "" }, "../api/client": { ApiClientError }, "../api/imageUpload": { uploadImageToStorage: async () => ({ imageUploadId: "u1" }) },
    "../components/AiConsent": { AiConsent: component("AiConsent") }, "../components/BottomSheet": { BottomSheet: component("BottomSheet") },
    "../components/ChatBubble": { ChatBubble: component("ChatBubble"), ChatChoices: component("ChatChoices"), PhotoBubble: component("PhotoBubble"), TextBubble: component("TextBubble") },
    "../components/ChatCharacter": { ChatCharacter: component("ChatCharacter") }, "../components/ChatSummary": { ChatSummary: component("ChatSummary") },
    "../components/ui": { confirmAction: (_title, _text, _label, run) => run(), Notice: "Notice", OutlineButton: "OutlineButton", ui: {}, uiColors: {} },
    "../theme": { colors: {}, freshGreen: {} }
  });
  const { ChatScreen } = load("src/screens/ChatScreen.tsx");
  const track = (name, action) => async (...input) => { calls.push([name, ...input.slice(1)]); return action?.(...input); };
  const answers = { checkInChat: async () => conversation(), ...api };
  const all = {
    profileId: "p", today: load("src/flow/diary.ts").localDate(new Date()), visible: true, aiConsented: true,
    api: Object.fromEntries(Object.entries(answers).map(([name, action]) => [name, track(name, action)])),
    onAiConsent: async (value) => { calls.push(["consent", value]); all.aiConsented = value; }, onPickPhoto: async (source) => { calls.push(["pick", source]); return { uri: "file://a.jpg" }; },
    onPhotoEvent: (name) => calls.push(["event", name]), onRecordsChanged: (impact) => calls.push(["changed", Boolean(impact)]),
    onEditEstimate() {}, onEditMeal() {}, onOpenDiet() {}, onOpenTraining: () => calls.push(["training"]), onOpenSafety() {}, ...props
  };
  let tree;
  const settle = async () => {
    for (let round = 0; round < 25; round += 1) {
      tree = h.render(ChatScreen, all);
      h.run();
      for (let index = 0; index < 4; index += 1) await tick();
      if (!h.isDirty()) return;
    }
    throw new Error("the screen did not settle");
  };
  const all_nodes = () => nodes(tree).flatMap((node) => typeof node.type === "function" ? [node, ...nodes(node.type(node.props))] : [node]);
  return {
    calls, props: all, settle, names: () => calls.map(([name]) => name),
    find: (type, match = () => true) => all_nodes().find((node) => node.type === type && match(node.props)),
    bubbles: () => all_nodes().filter((node) => node.type === "ChatBubble").map((node) => node.props),
    button: (label) => all_nodes().find((node) => node.props.accessibilityLabel === label || node.props.label === label)?.props
  };
}

const asked = conversation({ messages: [message("hello"), message("q1", { fromApp: true, choices: [{ id: "time:evening", label: "저녁" }, { id: "camera", label: "사진 찍기", action: "camera", mealType: "lunch" }, { id: "record", label: "기록할게요", action: "open_workout" }] })], openQuestionId: "q1" });

test("a workout that was undone or replaced says so on its card", async () => {
  const workout = { title: "하체 운동", exercises: ["스쿼트"] };
  const messages = [message("legs", { fromApp: true, workout }), message("back", { fromApp: true, workout: { ...workout, title: "등 운동" } })];
  const screen = home({ api: { checkInChat: async () => conversation({ messages, workoutMessageId: "back" }), undoChatWorkout: async () => conversation({ messages }) } });
  await screen.settle();
  assert.deepEqual(screen.bubbles().map((item) => item.workoutState), ["removed", "active"]);
  screen.bubbles()[1].actions.undoWorkout();
  await screen.settle();
  assert.deepEqual(screen.bubbles().map((item) => item.workoutState), ["removed", "removed"]);
});

test("the app speaks first and buttons work without the AI notice", async () => {
  const next = conversation({ messages: [...asked.messages, message("q1-answer", { role: "user", text: "저녁", fromApp: true }), message("q2", { choices: [{ id: "part:back", label: "등" }] })], openQuestionId: "q2" });
  const screen = home({ aiConsented: false, api: { checkInChat: async () => asked, answerChat: async () => next } });
  await screen.settle();
  assert.deepEqual(screen.bubbles().map((bubble) => [bubble.entry.id, bubble.open]), [["hello", false], ["q1", true]]);
  const open = screen.bubbles()[1];
  open.actions.choose(open.entry, open.entry.choices[0]);
  await screen.settle();
  const sent = screen.calls.find(([name]) => name === "answerChat")[1];
  assert.deepEqual([sent.questionId, sent.choiceId], ["q1", "time:evening"]);
  assert.deepEqual(screen.bubbles().map((bubble) => [bubble.entry.id, bubble.open]), [["hello", false], ["q1", false], ["q1-answer", false], ["q2", true]]);
  assert.ok(screen.names().includes("changed"));
  assert.equal(screen.find("AiConsent"), undefined);
  open.actions.choose(open.entry, open.entry.choices[2]);
  await screen.settle();
  assert.ok(screen.names().includes("training"));
});

test("an answer that could not be sent is taken back, and an outdated one reloads the conversation", async () => {
  let failure = new ApiClientError({ message: "잠시 후 다시" });
  const screen = home({ api: { checkInChat: async () => asked, answerChat: async () => { throw failure; } } });
  await screen.settle();
  const choose = async () => { const open = screen.bubbles()[1]; open.actions.choose(open.entry, open.entry.choices[0]); await screen.settle(); };
  await choose();
  assert.deepEqual(screen.bubbles().map((bubble) => bubble.entry.id), ["hello", "q1"]);
  assert.equal(screen.find("Notice").props.text, "잠시 후 다시");
  assert.equal(screen.bubbles()[1].open, true);
  failure = new ApiClientError({ message: "지나간 질문", status: 409 });
  const before = screen.names().filter((name) => name === "checkInChat").length;
  assert.ok(!screen.names().includes("changed"));
  await choose();
  assert.equal(screen.names().filter((name) => name === "checkInChat").length, before + 1);
  assert.ok(screen.names().includes("changed"), "another device may have changed the records");
});

test("a proposed meal keeps the app quiet only for a while", async () => {
  const proposal = { name: "김밥", mealType: "lunch", nutrition: { caloriesKcal: 480 } };
  for (const [minutes, reads] of [[5, "getChat"], [60, "checkInChat"]]) {
    const state = conversation({ messages: [message("reply", { proposal, createdAt: new Date(Date.now() - minutes * 60_000).toISOString() })] });
    const screen = home({ api: { checkInChat: async () => state, getChat: async () => state } });
    await screen.settle();
    screen.props.visible = false;
    await screen.settle();
    screen.props.visible = true;
    await screen.settle();
    assert.equal(screen.names().at(-1), reads);
  }
});

test("the AI notice comes up once, before the first photo, and then the photo goes on into the diary", async () => {
  const meal = { id: "meal-1", name: "비빔밥", mealType: "lunch", caloriesKcal: 620 };
  const noted = conversation({ messages: [message("note-photo", { role: "user", photo: true, mealId: "meal-1", fromApp: true }), message("note-meal", { mealId: "meal-1", fromApp: true })], meals: [meal] });
  const screen = home({
    aiConsented: false,
    api: {
      createAnalysisJob: async () => ({ analysisJobId: "j1" }), getAnalysisJob: async () => ({ status: "completed", result: analysis }),
      saveMealLog: async () => ({ mealLogId: "meal-1", dashboard: { date: "2026-12-27" } }), noteChatMeal: async () => noted
    }
  });
  await screen.settle();
  screen.button("음식 사진 찍기").onPress();
  await screen.settle();
  assert.ok(screen.find("AiConsent") && !screen.names().includes("pick"));
  await screen.find("AiConsent").props.onAccept();
  await screen.settle();
  assert.deepEqual(screen.names(), ["checkInChat", "consent", "pick", "event", "createAnalysisJob", "getAnalysisJob", "event", "saveMealLog", "changed", "noteChatMeal"]);
  assert.deepEqual(screen.calls.filter(([name]) => name === "changed"), [["changed", true]]);
  const sent = screen.calls.at(-1)[1];
  assert.deepEqual([sent.mealId, sent.photo, sent.dayOver], ["meal-1", true, false]);
  assert.deepEqual(screen.bubbles().map((bubble) => [bubble.entry.id, bubble.meal?.id, bubble.photoUri]), [["note-photo", "meal-1", "file://a.jpg"], ["note-meal", "meal-1", "file://a.jpg"]]);
  assert.equal(screen.find("PhotoBubble"), undefined, "the sent photo is shown once");
  screen.button("앨범에서 음식 사진 고르기").onPress();
  await screen.settle();
  assert.equal(screen.names().filter((name) => name === "consent").length, 1);
  assert.deepEqual(screen.calls.filter(([name]) => name === "pick").map(([, source]) => source), ["camera", "album"]);
});

test("a question about the photo is answered in the chat, and nothing else is asked meanwhile", async () => {
  const job = { status: "needs_clarification", result: { ...analysis, clarificationQuestion: question } };
  let sent;
  const screen = home({
    api: {
      checkInChat: async () => asked, createAnalysisJob: async (input) => { sent = input; return { analysisJobId: "j1" }; }, getAnalysisJob: async () => job,
      submitClarification: async () => ({ result: analysis }), saveMealLog: async () => ({ mealLogId: "meal-1", dashboard: {} }), noteChatMeal: async () => conversation()
    }
  });
  await screen.settle();
  screen.button("음식 사진 찍기").onPress();
  await screen.settle();
  assert.ok(screen.bubbles().every((bubble) => !bubble.open));
  const choices = screen.find("ChatChoices").props;
  assert.deepEqual(plain(choices.choices).map((choice) => choice.label), ["반 공기", "잘 모르겠어요"]);
  assert.equal(sent.mealType, "lunch", "the photo answers the question about lunch, whatever the clock says");
  screen.props.today = "2026-12-28";
  await screen.settle();
  assert.equal(screen.names().filter((name) => name === "checkInChat").length, 1, "coming back does not ask about the meal being recorded");
  choices.onChoose(choices.choices[0]);
  await screen.settle();
  assert.deepEqual(screen.names().slice(-4), ["submitClarification", "saveMealLog", "changed", "noteChatMeal"]);

  // The wrong photo can be dropped at the question, and nothing is recorded.
  screen.button("음식 사진 찍기").onPress();
  await screen.settle();
  screen.button("기록하지 않기").onPress();
  await screen.settle();
  assert.equal(screen.find("PhotoBubble"), undefined);
  assert.equal(screen.names().filter((name) => name === "saveMealLog").length, 1);
});

test("a photo that cannot be analysed says why, offers a retry only when it helps, and can be dropped", async () => {
  let failure = new ApiClientError({ message: "연결이 끊겼어요." });
  const screen = home({ api: { createAnalysisJob: async () => { throw failure; } } });
  await screen.settle();
  screen.button("음식 사진 찍기").onPress();
  await screen.settle();
  assert.equal(screen.find("TextBubble").props.text, "연결이 끊겼어요.");
  failure = new ApiClientError({ message: "오늘 사진 분석을 모두 썼어요.", retryable: false, status: 429 });
  screen.button("다시 시도").onPress();
  await screen.settle();
  assert.equal(screen.find("TextBubble").props.text, "오늘 사진 분석을 모두 썼어요.");
  assert.equal(screen.button("다시 시도"), undefined);
  screen.button("그만두기").onPress();
  await screen.settle();
  assert.equal(screen.find("PhotoBubble"), undefined);
  assert.equal(screen.button("음식 사진 찍기").disabled, false);
});

test("a written answer updates today's numbers only when it changed them, and a proposed meal is not asked about", async () => {
  let done = { type: "done", reply: message("m1-reply", { text: "넣어 뒀어요." }), usedToday: 1, recordsChanged: true };
  let stored = [];
  const screen = home({
    api: {
      checkInChat: async () => conversation({ messages: stored }), getChat: async () => conversation({ messages: stored }),
      streamChat: async (_profile, input, { onEvent }) => {
        onEvent({ type: "start", messageId: `m-${input.message}`, replyId: done.reply.id });
        onEvent(done);
        stored = [...stored, message(`m-${input.message}`, { role: "user" }), done.reply];
        return "finished";
      },
      addMeal: async () => ({ mealLogId: "meal-1" }), noteChatMeal: async () => conversation({ messages: stored, savedReplyIds: ["m2-reply"] })
    }
  });
  await screen.settle();
  const say = async (text) => {
    screen.find("TextInput").props.onChangeText(text);
    await screen.settle();
    screen.button("보내기").onPress();
    await screen.settle();
  };
  await say("등 할래요");
  assert.deepEqual(screen.names(), ["checkInChat", "streamChat", "changed", "checkInChat"]);
  assert.equal(screen.bubbles().length, 2);

  const proposal = { name: "김밥", mealType: "lunch", nutrition: { caloriesKcal: 480 } };
  done = { type: "done", reply: message("m2-reply", { proposal }), usedToday: 2, recordsChanged: false };
  await say("김밥 먹었어");
  assert.equal(screen.names().at(-1), "getChat", "the app does not ask about lunch while it is waiting to be saved");
  assert.equal(screen.names().filter((name) => name === "changed").length, 1);
  const card = screen.bubbles().at(-1);
  await card.actions.saveProposal(card.entry);
  await screen.settle();
  assert.deepEqual(screen.names().slice(-3), ["addMeal", "changed", "noteChatMeal"]);
  assert.equal(screen.bubbles().at(-1).saved, true);
});
