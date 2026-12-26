import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const readSource = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) });

function loadComponent(file, overrides = {}) {
  const exports = {};
  runInNewContext(ts.transpileModule(readSource(file), {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React }
  }).outputText, {
    exports,
    React: { createElement },
    require(id) {
      if (id in overrides) return overrides[id];
      throw new Error(`Unexpected module ${id}`);
    }
  }, { timeout: 1000 });
  return exports;
}

const poses = ["welcome", "meal", "analysis", "workout", "progress", "coach", "celebrate"];

function trustBuddy(character) {
  return loadComponent("components/TrustBuddy.tsx", {
    "react-native": { View: "View" },
    "../characters/CharacterProvider": { useCharacter: () => ({ character }) },
    "../characters/CharacterView": { CharacterView: "CharacterView" }
  }).TrustBuddy;
}

test("production entry never imports the inert visual preview", () => {
  const entry = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(entry, /import App from "\.\/App"/);
  assert.match(entry, /registerRootComponent\(App\)/);
  assert.doesNotMatch(entry, /kongbi-visual-preview/);
});

test("every pose shows the chosen character with one Korean image label and a fixed size", () => {
  const chosen = { id: "cloud" };
  const TrustBuddy = trustBuddy(chosen);
  const labels = poses.map((pose) => {
    const frame = TrustBuddy({ pose, size: 64 });
    assert.equal(frame.props.accessible, true);
    assert.equal(frame.props.accessibilityRole, "image");
    assert.match(frame.props.accessibilityLabel, /.+말차/);
    assert.deepEqual({ ...frame.props.style }, { width: 64, height: 64, flexShrink: 0 });
    const [view] = frame.children;
    assert.equal(view.type, "CharacterView");
    assert.equal(view.props.character, chosen);
    assert.equal(view.props.size, 64);
    return frame.props.accessibilityLabel;
  });
  assert.equal(new Set(labels).size, poses.length);
  const mood = (pose) => TrustBuddy({ pose }).children[0].props.mood;
  assert.deepEqual(["celebrate", "analysis", "workout", "meal"].map(mood), ["happy", "thinking", "workout", "idle"]);
  assert.equal(TrustBuddy({}).props.style.width, 82);
});

test("until the saved choice is read the space is kept and no character is shown", () => {
  const frame = trustBuddy(undefined)({ size: 70 });
  assert.equal(frame.props.style.height, 70);
  assert.equal(frame.children[0], null);
});

function buddyInstances(file) {
  const source = ts.createSourceFile(file, readSource(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const instances = [];
  function visit(node) {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === "TrustBuddy") {
      const attributes = node.attributes.properties;
      const pose = attributes.find((attribute) => ts.isJsxAttribute(attribute) && attribute.name.text === "pose")?.initializer;
      const size = attributes.find((attribute) => ts.isJsxAttribute(attribute) && attribute.name.text === "size")?.initializer;
      assert.ok(pose && ts.isStringLiteral(pose), `${file} must select an explicit pose`);
      assert.ok(size && ts.isJsxExpression(size) && size.expression && ts.isNumericLiteral(size.expression), `${file} must reserve a fixed mascot size`);
      instances.push({ pose: pose.text, size: Number(size.expression.text) });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return instances;
}

for (const [file, pose] of [
  ["screens/LoginScreen.tsx", "welcome"],
  ["screens/OnboardingScreen.tsx", "welcome"],
  ["screens/AnalyzeEvidenceScreen.tsx", "analysis"],
  ["screens/ReviewResultScreen.tsx", "analysis"],
  ["screens/ClarificationScreen.tsx", "analysis"],
  ["screens/TrainingScreen.tsx", "workout"],
  ["screens/ProgressScreen.tsx", "progress"],
  ["screens/PlanScreen.tsx", "coach"],
  ["screens/WeeklyCoachScreen.tsx", "coach"],
  ["screens/SafetyPrivacyScreen.tsx", "coach"],
  ["screens/PrivacyConsentScreen.tsx", "coach"],
  ["components/SavedImpact.tsx", "celebrate"]
]) {
  test(`${file} has one context-appropriate Malcha without duplicates`, () => {
    const instances = buddyInstances(file);
    assert.equal(instances.length, 1);
    assert.equal(instances[0].pose, pose);
    assert.ok(instances[0].size > 0 && instances[0].size <= 112);
  });
}

test("today uses the meal pose in the header and the coach pose in next-action guidance", () => {
  const instances = buddyInstances("screens/TodayDashboardScreen.tsx");
  assert.deepEqual(instances.map(({ pose }) => pose), ["meal", "coach"]);
  assert.ok(instances.every(({ size }) => size > 0 && size <= 112));
});

test("saved screen uses its existing celebration component without adding a second mascot", () => {
  assert.equal(buddyInstances("screens/SavedImpactScreen.tsx").length, 0);
  assert.match(readSource("screens/SavedImpactScreen.tsx"), /<SavedImpact\s/);
});

test("login shows the character instead of a generic shield", () => {
  assert.ok(!readSource("screens/LoginScreen.tsx").includes("ShieldCheck"));
});

function loginHarness(input = {}) {
  const state = [];
  const calls = [];
  let cursor = 0;
  const { LoginScreen } = loadComponent("screens/LoginScreen.tsx", {
    react: { useRef: (initial) => ({ current: initial }), useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    } },
    "react-native": { ...Object.fromEntries(["ActivityIndicator", "KeyboardAvoidingView", "ScrollView", "Text", "TextInput", "TouchableOpacity", "View"].map((name) => [name, name])),
      Platform: { OS: "ios" }, StyleSheet: { create: (styles) => styles } },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0 }) },
    "expo-apple-authentication": { AppleAuthenticationButton: "AppleAuthenticationButton",
      AppleAuthenticationButtonType: { CONTINUE: 1 }, AppleAuthenticationButtonStyle: { BLACK: 2 } },
    "lucide-react-native": { ChevronDown: "ChevronDown", ChevronUp: "ChevronUp", Eye: "Eye", EyeOff: "EyeOff" },
    "../components/TrustBuddy": { TrustBuddy: "TrustBuddy" },
    "../components/useAndroidKeyboardReveal": { useAndroidKeyboardReveal: () => ({ scrollProps: {}, focusSection() {} }) },
    "../api/config": { getApiBaseUrl: () => "https://fixture.invalid" },
    "../theme": { colors: {}, radii: {}, shadows: {}, spacing: {}, typography: {} }
  });
  const props = { configured: true, loading: false, onKakaoLogin: () => calls.push("kakao"),
    onEmailLogin: async (email, password) => { calls.push([email, password]); }, ...input };
  function render() {
    cursor = 0;
    return LoginScreen(props);
  }
  function nodes(node) {
    return node && typeof node === "object" ? [node, ...node.children.flatMap(nodes)] : [];
  }
  const find = (predicate) => nodes(render()).find(predicate);
  const field = (label) => find((node) => node.type === "TextInput" && node.props.accessibilityLabel === label);
  const button = (label) => find((node) => node.type === "TouchableOpacity" && node.children.some((child) => child?.type === "Text" && child.children.includes(label)));
  const action = (label) => find((node) => node.type === "TouchableOpacity" && node.props.accessibilityLabel === label);
  const apple = () => find((node) => node.type === "AppleAuthenticationButton");
  const appleWrap = () => find((node) => node.type === "View" && node.children.some((child) => child?.type === "AppleAuthenticationButton"));
  return { props, calls, field, button, action, apple, appleWrap };
}

test("login branding preserves Kakao, email, password visibility and password clearing", async () => {
  const h = loginHarness();
  h.button("카카오로 시작하기").props.onPress();
  assert.equal(h.calls[0], "kakao");
  h.button("이메일로 로그인").props.onPress();
  assert.equal(h.button("로그인").props.disabled, true);
  h.field("이메일").props.onChangeText("owner@example.invalid");
  h.field("비밀번호").props.onChangeText("fixture-password");
  assert.equal(h.field("비밀번호").props.secureTextEntry, true);
  h.action("비밀번호 표시").props.onPress();
  assert.equal(h.field("비밀번호").props.secureTextEntry, false);
  h.action("비밀번호 숨기기").props.onPress();
  assert.equal(h.field("비밀번호").props.secureTextEntry, true);
  assert.equal(h.button("로그인").props.disabled, false);
  await h.field("비밀번호").props.onSubmitEditing();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.calls[1], ["owner@example.invalid", "fixture-password"]);
  assert.equal(h.field("비밀번호").props.value, "");
});

test("login remains blocked while unconfigured or busy", () => {
  const h = loginHarness();
  h.button("이메일로 로그인").props.onPress();
  h.field("이메일").props.onChangeText("owner@example.invalid");
  h.field("비밀번호").props.onChangeText("fixture-password");
  for (const pending of [{ configured: false, loading: false }, { configured: true, loading: true }]) {
    Object.assign(h.props, pending);
    assert.equal(h.button("로그인").props.disabled, true);
    assert.equal(h.field("비밀번호").props.editable, false);
    h.field("비밀번호").props.onSubmitEditing();
    assert.equal(h.calls.length, 0);
  }
});

test("Sign in with Apple appears only where the app offers it and follows the busy state", () => {
  assert.equal(loginHarness().apple(), undefined);
  const h = loginHarness({ onAppleLogin: () => h.calls.push("apple") });
  assert.equal(h.apple().props.buttonType, 1);
  h.apple().props.onPress();
  assert.deepEqual(h.calls, ["apple"]);
  assert.equal(h.appleWrap().props.pointerEvents, "auto");
  for (const pending of [{ configured: false, loading: false }, { configured: true, loading: true }]) {
    Object.assign(h.props, pending);
    assert.equal(h.appleWrap().props.pointerEvents, "none");
  }
});
