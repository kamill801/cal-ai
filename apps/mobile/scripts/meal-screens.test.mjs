import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";

const ts = createRequire(import.meta.url)("typescript");
function screen(name) {
  const source = ts.createSourceFile(`${name}.tsx`, readFileSync(new URL(`../src/screens/${name}.tsx`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = source.statements.filter(ts.isImportDeclaration);
  const names = imports.flatMap((node) => node.importClause?.namedBindings?.elements?.filter((element) => !element.isTypeOnly).map((element) => element.name.text) ?? []);
  const globals = Object.fromEntries(names.map((name) => [name, name]));
  for (const name of ["colors", "radii", "shadows", "spacing", "typography", "freshGreen", "homeColors", "styles"]) globals[name] = {};
  const module = { exports: {} };
  const context = {
    ...globals, module, exports: module.exports,
    React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) },
    useState: (initial) => [initial, () => {}], useEffect() {},
    StyleSheet: { create: (style) => style }, confidenceLabelText: (label) => label,
    initialDashboard: { meals: [] },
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
