import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const ts = createRequire(import.meta.url)("typescript");
const settle = () => new Promise((resolve) => setImmediate(resolve));

function load(file, modules = {}) {
  const exports = {};
  runInNewContext(ts.transpileModule(readFileSync(new URL(`../src/characters/${file}`, import.meta.url), "utf8"), {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React }
  }).outputText, {
    exports, Math, Object, Promise, React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) },
    require(id) {
      if (id in modules) return modules[id];
      if (id.startsWith("../../assets/characters/")) return id;
      throw new Error(`Unexpected module ${id}`);
    }
  });
  return exports;
}

const list = load("characters.ts", { "./eyes": load("eyes.ts") });

/** Just enough of React to run one component or hook again and again. */
function hooks() {
  const state = [], effects = [];
  let cursor = 0;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const slot = (make) => { const index = cursor++; if (!(index in state)) state[index] = make(); return index; };
  const memo = (make, deps) => { const index = slot(() => ({})); if (!same(state[index].deps, deps)) state[index] = { deps, value: make() }; return state[index].value; };
  return {
    react: {
      createContext: (initial) => ({ initial, Provider: "Provider" }), useContext: (context) => context.initial,
      useState(initial) {
        const index = slot(() => (typeof initial === "function" ? initial() : initial));
        return [state[index], (next) => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
      },
      useRef: (initial) => state[slot(() => ({ current: initial }))],
      useMemo: memo, useCallback: (callback, deps) => memo(() => callback, deps),
      useEffect(run, deps) { const index = slot(() => ({})); if (!same(state[index].deps, deps)) { effects.push(() => { state[index].stop?.(); state[index].stop = run(); }); state[index].deps = deps; } }
    },
    render(callback) { cursor = 0; const result = callback(); while (effects.length) effects.shift()(); return result; },
    unmount() { for (const item of state) item?.stop?.(); }
  };
}

test("there are four characters, the square comes first and unknown choices fall back to it", () => {
  assert.deepEqual(Array.from(list.characters, ({ id, name }) => [id, name]), [["square", "네모"], ["round", "동글이"], ["cloud", "구름이"], ["bean", "콩이"]]);
  assert.equal(list.parseCharacterId("bean"), "bean");
  for (const value of [null, undefined, "", "star"]) assert.equal(list.parseCharacterId(value), "square");
});

function provider(getItem, setItem = async () => {}) {
  const h = hooks();
  const { CharacterProvider } = load("CharacterProvider.tsx", { react: h.react, "@react-native-async-storage/async-storage": { default: { getItem, setItem } }, "./characters": list });
  return () => h.render(() => CharacterProvider({ children: null })).props.value;
}

test("the saved character is shown only once it is known, and the square when there is none", async () => {
  for (const [stored, expected] of [["cloud", "cloud"], [null, "square"]]) {
    const value = provider(async () => stored);
    assert.equal(value().character, undefined);
    await settle();
    assert.equal(value().character.id, expected);
  }
  const broken = provider(async () => { throw new Error("storage"); });
  broken();
  await settle();
  assert.equal(broken().character.id, "square");
});

test("a choice applies at once, is saved for next time, and is not undone by a slow read or a failed write", async () => {
  let finishRead;
  const saved = [];
  const value = provider(() => new Promise((resolve) => { finishRead = resolve; }), async (...entry) => { saved.push(entry); throw new Error("disk full"); });
  value().choose("round");
  assert.equal(value().character.id, "round");
  finishRead("bean");
  await settle();
  assert.equal(value().character.id, "round");
  assert.deepEqual(saved, [["cal-ai/character", "round"]]);
});

function motionHarness(reduced = false) {
  const h = hooks();
  const running = new Set();
  const started = [];
  class Value {
    constructor(value) { this.value = value; }
    setValue(value) { this.value = value; }
    stopAnimation() { for (const step of [...running]) if (step.value === this) { running.delete(step); step.done({ finished: false }); } }
  }
  const step = (value, toValue) => { let item; return { start(done = () => {}) { item = { value, toValue, done }; running.add(item); started.push(item); }, stop() { if (running.delete(item)) item.done({ finished: false }); } }; };
  const sequence = (steps) => ({ stop() { for (const item of steps) item.stop(); }, start(done = () => {}) { const next = (index) => (index === steps.length ? done({ finished: true }) : steps[index].start((result) => (result.finished ? next(index + 1) : done(result)))); next(0); } });
  const parallel = (steps) => ({ stop() { for (const item of steps) item.stop(); }, start(done = () => {}) { let left = steps.length, finished = true; for (const item of steps) item.start((result) => { finished &&= result.finished; if (!--left) done({ finished }); }); } });
  const easing = () => (t) => t;
  const { useCharacterMotion } = load("useCharacterMotion.ts", { react: h.react, "react-native": {
    AccessibilityInfo: { isReduceMotionEnabled: async () => reduced, addEventListener: () => ({ remove() {} }) },
    Animated: { Value, timing: (value, { toValue, useNativeDriver }) => { assert.equal(useNativeDriver, true); return step(value, toValue); }, delay: () => step(undefined, 0), sequence, parallel },
    Easing: { inOut: easing, in: easing, out: easing, quad: (t) => t }
  } });
  return {
    running, started, unmount: h.unmount,
    render: (mood, options = {}) => h.render(() => useCharacterMotion(mood, options)),
    /** Finishes everything under way, `rounds` times. */
    play(rounds) { for (let round = 0; round < rounds; round += 1) for (const item of [...running]) if (running.delete(item)) { if (item.value) item.value.value = item.toValue; item.done({ finished: true }); } }
  };
}

test("it keeps blinking and looking around until it leaves the screen", async () => {
  const h = motionHarness();
  const motion = h.render("idle");
  h.play(200);
  assert.ok(h.started.filter(({ value, toValue }) => value === motion.lid && toValue < 0.2).length > 5, "blinks again and again");
  assert.ok(h.started.some(({ value, toValue }) => value === motion.gazeX && Math.abs(toValue) > 0.5), "looks aside");
  h.unmount();
  assert.equal(h.running.size, 0, "nothing keeps running unseen");
});

test("a new mood replaces the old movement and opens the eyes first", () => {
  const h = motionHarness();
  const motion = h.render("idle");
  h.play(2);
  const before = h.started.length;
  h.render("thinking");
  const fresh = h.started.slice(before);
  assert.ok(fresh.some(({ value, toValue }) => value === motion.lid && toValue === 1));
  assert.ok(fresh.some(({ value, toValue }) => value === motion.gazeY && toValue < -0.5), "looks up");
  const names = [...h.running].filter(({ value }) => value).map(({ value }) => value);
  assert.equal(new Set(names).size, names.length, "one movement per value");
});

test("it hops when asked, once per request", () => {
  const h = motionHarness();
  const motion = h.render("idle", { cheers: 0 });
  const hops = () => h.started.filter(({ value, toValue }) => value === motion.lift && toValue === 1).length;
  h.play(20);
  assert.equal(hops(), 0);
  h.render("idle", { cheers: 1 });
  h.play(20);
  h.render("talking", { cheers: 1 });
  h.play(20);
  assert.equal(hops(), 1);
});

test("hidden characters and phones set to reduce motion stay at rest with open eyes", async () => {
  const hidden = motionHarness();
  hidden.render("happy", { still: true });
  assert.equal(hidden.started.length, 0);
  const calm = motionHarness(true);
  const motion = calm.render("happy");
  calm.play(3);
  await settle();
  calm.render("happy");
  assert.equal(calm.running.size, 0);
  assert.deepEqual(Object.values(motion).map(({ value }) => value), [0, 0, 0, 0, 0, 0, 1]);
});
