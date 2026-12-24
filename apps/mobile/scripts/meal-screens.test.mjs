import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";

const ts = createRequire(import.meta.url)("typescript");
// The real date and meal-type helpers, so the screen is tested with the labels people see.
const diary = {};
runInNewContext(ts.transpileModule(readFileSync(new URL("../src/flow/diary.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports: diary, Date, Math });
function screen(name, overrides = {}) {
  const source = ts.createSourceFile(`${name}.tsx`, readFileSync(new URL(`../src/screens/${name}.tsx`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = source.statements.filter(ts.isImportDeclaration);
  const names = imports.flatMap((node) => node.importClause?.namedBindings?.elements?.filter((element) => !element.isTypeOnly).map((element) => element.name.text) ?? []);
  const globals = Object.fromEntries(names.map((name) => [name, name]));
  for (const name of ["colors", "radii", "shadows", "spacing", "typography", "freshGreen", "homeColors", "styles"]) globals[name] = {};
  const module = { exports: {} };
  const context = {
    ...globals, ...diary, module, exports: module.exports,
    React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) },
    useState: (initial) => [initial, () => {}], useEffect() {},
    StyleSheet: { create: (style) => style }, confidenceLabelText: (label) => label,
    initialDashboard: { meals: [] },
    ...overrides,
  };
  const code = ts.transpileModule(source.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(source)).join("\n"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
  runInNewContext(code, context);
  return module.exports[name];
}
function nodes(tree) {
  return tree && typeof tree === "object" ? [tree, ...tree.children.flat(Infinity).flatMap(nodes)] : [];
}
function text(tree) {
  if (tree == null || typeof tree === "boolean") return "";
  return typeof tree === "object" ? tree.children.flat(Infinity).map(text).join("") : String(tree);
}
const summary = { caloriesKcal: 550, proteinG: 34, carbsG: 54, fatG: 22, calorieRange: { low: 460, midpoint: 550, high: 640 }, confidenceGroup: "estimated", confidenceLabel: "medium" };
const analysis = { mealName: "두부 덮밥", summary, detectedFoods: [], uncertaintyReasons: [] };
const saveButton = (tree) => nodes(tree).find((node) => node.props.onPress === "save");

test("review blocks unrecognized food, permits manual values, and blocks loading/permanent errors", () => {
  const Review = screen("ReviewResultScreen");
  let returned = 0;
  const props = { analysis, status: "success", onSave: "save", onReturnHome: () => returned++ };
  const unknown = Review(props);
  assert.equal(saveButton(unknown).props.disabled, true);
  assert.ok(nodes(unknown).some((node) => node.props.title === "음식을 확인하지 못했어요"));
  nodes(unknown).find((node) => node.props.onPress === props.onReturnHome).props.onPress();
  assert.equal(returned, 1);
  const manual = { ...analysis, summary: { ...summary, confidenceGroup: "manual" } };
  assert.equal(saveButton(Review({ ...props, analysis: manual })).props.disabled, false);
  assert.equal(saveButton(Review({ ...props, analysis: manual, status: "loading" })).props.disabled, true);
  assert.equal(saveButton(Review({ ...props, analysis: manual, error: { retryable: false } })).props.disabled, true);
});

test("home renders saved calories and meals even while a later refresh reports an error", () => {
  const Home = screen("TodayDashboardScreen");
  const nutrition = { target: { caloriesKcal: 2000, proteinG: 130, carbsG: 240, fatG: 60 }, consumed: summary, remaining: { caloriesKcal: 1450, proteinG: 96, carbsG: 186, fatG: 38 }, guidance: "다음 식사 안내" };
  const meals = [{ id: "saved-meal", name: "두부 덮밥", mealType: "dinner", caloriesKcal: 550, confidenceLabel: "medium" }];
  const tree = Home({ dashboard: { meals: [] }, coachDashboard: { date: "2026-12-04", nutrition, meals, nextAction: { title: "기록했어요", detail: "다음 식사 안내" } }, status: "error", error: { title: "조회 실패" } });
  assert.match(text(tree), /1,450/);
  assert.match(text(tree), /550/);
  assert.ok(nodes(tree).some((node) => node.props.meal?.id === "saved-meal"));
});

test("home shows an earlier day by its own name, groups meals and leaves today's cards out", () => {
  const Home = screen("TodayDashboardScreen");
  const nutrition = { target: { caloriesKcal: 2000, proteinG: 130, carbsG: 240, fatG: 60 }, consumed: { ...summary, caloriesKcal: 2300 }, remaining: { caloriesKcal: 0, proteinG: 96, carbsG: 186, fatG: 38 }, guidance: "" };
  const meals = [{ id: "a", name: "샐러드", mealType: "lunch", caloriesKcal: 300 }, { id: "b", name: "토스트", mealType: "breakfast", caloriesKcal: 250 }];
  const calls = [];
  const shared = { api: {}, profileId: "p", today: "2026-12-24", loggedDays: [], onSelectDate() {}, onAddMeal: (mode) => calls.push(mode), onWater() {}, onFasting() {}, onOpenGoals() {} };
  const dashboard = (date) => ({ date, nutrition, meals, water: { totalMl: 0, goalMl: 2000, logs: [] }, nextAction: { title: "다음 행동", detail: "" } });
  const at = (date) => Home({ dashboard: { meals: [] }, coachDashboard: dashboard(date), status: "success", diary: { ...shared, date } });
  const past = at("2026-12-23");
  assert.match(text(past), /어제의 식사/);
  assert.match(text(past), /목표보다 더 먹은 칼로리300/);
  assert.doesNotMatch(text(past), /다음 행동/);
  assert.ok(!nodes(past).some((node) => node.type === "FastingCard"));
  assert.equal(nodes(past).find((node) => node.type === "WaterCard").props.date, "2026-12-23");
  assert.deepEqual(nodes(past).filter((node) => node.props.meal).map((node) => node.props.meal.id), ["b", "a"], "breakfast comes before lunch");
  const today = at("2026-12-24");
  assert.match(text(today), /오늘의 식사/);
  assert.ok(nodes(today).some((node) => node.type === "FastingCard"));
  nodes(today).filter((node) => node.type === "OutlineButton" && node.props.grow).forEach((node) => node.props.onPress());
  assert.deepEqual(calls, ["text", "library", "manual"]);
});

const LIMIT = "daily_analysis_limit_reached";
const limitError = { kind: "validation", title: "오늘 무료 사진 분석을 모두 썼어요", message: "오늘 무료 사진 분석 2회를 모두 썼어요. 내일 다시 이용하거나 Pro로 제한 없이 분석할 수 있어요.", code: LIMIT, retryable: false };

test("home never fills another day with the last saved photo's day", () => {
  const Home = screen("TodayDashboardScreen");
  const saved = { date: "2026-12-24", target: { caloriesKcal: 2000, proteinG: 130, carbsG: 240, fatG: 60 }, consumed: summary, nextMealGuidance: { explanation: "", menuTypeRecommendations: [] }, meals: [{ id: "today-meal", name: "김밥", mealType: "lunch", caloriesKcal: 400 }] };
  const day = (date) => Home({ dashboard: saved, status: "loading", diary: { date, today: "2026-12-24", loggedDays: [], api: {}, profileId: "owner" } });
  assert.ok(nodes(day("2026-12-24")).some((node) => node.props.meal?.id === "today-meal"));
  assert.ok(!nodes(day("2026-12-22")).some((node) => node.props.meal));
});

test("home shows the plan link only where Pro is offered", () => {
  const Home = screen("TodayDashboardScreen");
  const nutrition = { target: { caloriesKcal: 2000, proteinG: 130, carbsG: 240, fatG: 60 }, consumed: summary, remaining: { caloriesKcal: 1450, proteinG: 96, carbsG: 186, fatG: 38 }, guidance: "다음 식사 안내" };
  const props = { dashboard: { meals: [] }, coachDashboard: { date: "2026-12-16", nutrition, meals: [], nextAction: { title: "기록했어요", detail: "다음 식사 안내" } }, status: "success" };
  const links = (tree) => nodes(tree).filter((node) => (node.type === "HomeLink" || node.type?.name === "HomeLink")).map((node) => node.props.title);
  assert.ok(links(Home({ ...props, onOpenPlan: () => {} })).includes("플랜·결제"));
  assert.ok(!links(Home(props)).includes("플랜·결제"));
});

test("daily limit offers Pro only where it can be bought, and never mentions Pro otherwise", () => {
  const Analyze = screen("AnalyzeEvidenceScreen", { DAILY_ANALYSIS_LIMIT_CODE: LIMIT });
  const base = { status: "error", error: limitError, onClarify() {}, onRetry() {}, onCancel() {} };
  const card = (tree) => nodes(tree).find((node) => node.type === "FlowStatusCard");

  const offered = Analyze({ ...base, onOpenPlan: () => {} });
  assert.match(text(offered), /Pro 알아보기/);
  assert.equal(card(offered).props.error.message, limitError.message);

  const free = Analyze(base);
  assert.doesNotMatch(text(free), /Pro/);
  assert.doesNotMatch(card(free).props.error.message, /Pro/);
  assert.match(card(free).props.error.message, /내일 0시부터 다시 분석/);

  const other = { ...limitError, code: "analysis_provider_unavailable", message: "다른 오류" };
  assert.equal(card(Analyze({ ...base, error: other })).props.error.message, "다른 오류");
});
