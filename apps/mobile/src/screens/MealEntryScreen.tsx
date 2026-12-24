import type { ChatState, EditableMeal, MealEstimate, MealLibrary, MealSource, MealType, NutritionTarget } from "@cal-ai/shared";
import { Plus, Star, Trash2 } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { ApiClientError, type CalAiApiClient } from "../api";
import { AiTextConsent } from "../components/AiTextConsent";
import { Choices, confirmAction, Field, FormScroll, Notice, PrimaryButton, ScreenHeader, Segments, showMessage, ui, uiColors } from "../components/ui";
import { caloriesFromMacros, clockTime, dayTitle, mealTypeOptions, nutritionDraft, nutritionFields, parseClock, parseNutritionDraft, requestKeys, scaleNutrition, shiftDate, type NutritionDraft } from "../flow/diary";
import { mealTypeForTime } from "../flow/mealTypeForTime";
import { freshGreen } from "../theme";
import { ConsentCheckbox } from "./PrivacyConsentScreen";

/** Values from an AI answer the user chose to correct before saving. */
export type MealPrefill = { readonly name: string; readonly mealType: MealType; readonly nutrition: NutritionTarget; readonly source: MealSource; readonly chatReplyId?: string };
export type MealEntryMode = "manual" | "text" | "library";

const modes = [
  { value: "library", label: "내 음식" },
  { value: "text", label: "글로 계산" },
  { value: "manual", label: "직접 입력" }
] as const;
const amounts = [{ value: 0.5, label: "절반" }, { value: 1, label: "그대로" }, { value: 1.5, label: "1.5배" }, { value: 2, label: "2배" }] as const;

export function MealEntryScreen({ api, profileId, date, today, initialMode, meal, prefill, onClose, onSaved }: {
  readonly api: CalAiApiClient;
  readonly profileId: string;
  readonly date: string;
  readonly today: string;
  readonly initialMode: MealEntryMode;
  /** Set when an existing record is being corrected. */
  readonly meal?: EditableMeal;
  readonly prefill?: MealPrefill;
  readonly onClose: () => void;
  readonly onSaved: (date: string) => void;
}) {
  const [mode, setMode] = useState<MealEntryMode>(meal ? "manual" : initialMode);
  const [day, setDay] = useState(date);
  const [mealType, setMealType] = useState<MealType>(() => meal?.mealType ?? prefill?.mealType ?? mealTypeForTime(new Date()));
  const [name, setName] = useState(meal?.name ?? prefill?.name ?? "");
  const [draft, setDraft] = useState<NutritionDraft>(() => nutritionDraft(meal ? meal.nutrition ?? { caloriesKcal: meal.caloriesKcal, proteinG: 0, carbsG: 0, fatG: 0 } : prefill?.nutrition));
  const [time, setTime] = useState(meal ? meal.eatenAt ?? "" : date === today ? clockTime() : "");
  const [source, setSource] = useState<MealSource>(prefill?.source ?? "manual");
  const [base, setBase] = useState<NutritionTarget | undefined>(meal?.nutrition ?? prefill?.nutrition);
  const [amount, setAmount] = useState<number>(1);
  const [favorite, setFavorite] = useState(false);
  const [estimate, setEstimate] = useState<MealEstimate>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [calculating, setCalculating] = useState(false);
  const [keys] = useState(() => requestKeys("meal"));

  const nutrition = parseNutritionDraft(draft);
  const locked = busy || calculating;
  const eatenAt = parseClock(time);
  const showForm = mode === "manual" || (mode === "text" && estimate !== undefined);
  const macroCalories = nutrition ? caloriesFromMacros(nutrition) : 0;
  const macrosDiffer = nutrition !== undefined && macroCalories > 0 && Math.abs(macroCalories - nutrition.caloriesKcal) > Math.max(80, nutrition.caloriesKcal * 0.25);

  function fill(next: { name: string; nutrition: NutritionTarget }, from: MealSource): void {
    setName(next.name);
    setDraft(nutritionDraft(next.nutrition));
    setBase(next.nutrition);
    setAmount(1);
    setSource(from);
  }

  async function save(input: { name: string; nutrition: NutritionTarget; source: MealSource }): Promise<void> {
    if (busy || eatenAt === undefined) return;
    Keyboard.dismiss();
    setBusy(true);
    setError(undefined);
    const record = { name: input.name.trim(), nutrition: input.nutrition, mealType, loggedOn: day, eatenAt: eatenAt || undefined };
    try {
      if (meal) await api.updateMeal(profileId, meal.id, record);
      else await api.addMeal(profileId, { ...record, source: input.source, idempotencyKey: keys.for([record, input.source]), chatReplyId: input.source === "ai_chat" ? prefill?.chatReplyId : undefined });
      // The meal itself is saved, so this must not look like a failed save.
      if (favorite) await api.addFavoriteMeal(profileId, { name: record.name, nutrition: record.nutrition }).catch((reason: unknown) =>
        showMessage("식사는 기록했어요", `'내 음식'에는 저장하지 못했어요. ${reason instanceof ApiClientError ? reason.userMessage : "잠시 후 다시 시도해 주세요."}`));
      onSaved(day);
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "식사를 저장하지 못했어요. 다시 시도해 주세요.");
      setBusy(false);
    }
  }

  const form = (
    <>
      <Field label="음식 이름" value={name} onChange={setName} placeholder="예: 닭가슴살 샐러드" maxLength={120} disabled={locked} />
      {base ? <Choices label="먹은 양" options={amounts} value={amount} disabled={locked} onChange={(value) => { setAmount(value); setDraft(nutritionDraft(scaleNutrition(base, value))); }} /> : null}
      <View style={styles.grid}>
        {nutritionFields.map(({ key, label, unit }) => (
          <View key={key} style={styles.gridCell}>
            <Field label={key === "caloriesKcal" ? `${label} (필수)` : label} unit={unit} keyboard="number-pad" maxLength={4} value={draft[key]} disabled={locked} onChange={(value) => setDraft((current) => ({ ...current, [key]: value }))} />
          </View>
        ))}
      </View>
      {!nutrition && draft.caloriesKcal ? <Text style={ui.caption}>숫자만 입력해 주세요. 칼로리는 5,000kcal까지 넣을 수 있어요.</Text> : null}
      {macrosDiffer ? <Text style={ui.caption}>영양소를 더하면 약 {macroCalories.toLocaleString()}kcal예요. 칼로리와 차이가 있으니 한 번 더 확인해 주세요.</Text> : null}
      <Text style={ui.caption}>비워 둔 영양소는 0g으로 저장해요.</Text>
      {!meal ? <ConsentCheckbox label="내 음식에 저장해 두고 다시 쓰기" checked={favorite} disabled={locked} onChange={() => setFavorite((value) => !value)} /> : null}
      {error ? <Notice tone="error" text={error} /> : null}
      <PrimaryButton label={meal ? "수정 저장" : "식사 기록"} busy={busy} disabled={calculating || !nutrition || !name.trim() || eatenAt === undefined} onPress={() => { if (nutrition) void save({ name, nutrition, source }); }} />
    </>
  );

  return (
    <View style={ui.screen}>
      <ScreenHeader title={meal ? "식사 수정" : "식사 기록"} onBack={onClose} />
      <FormScroll>
        <View style={styles.when}>
          <Choices label="먹은 날" options={dayOptions(day, today)} value={day} onChange={setDay} disabled={busy} />
          <Choices label="식사 구분" options={mealTypeOptions} value={mealType} onChange={setMealType} disabled={busy} />
          <Field label="먹은 시간 (선택)" value={time} onChange={setTime} keyboard="numbers-and-punctuation" placeholder="예: 12:30" maxLength={5} disabled={busy} />
          {eatenAt === undefined ? <Text style={ui.caption}>12:30처럼 24시간 형식으로 입력해 주세요.</Text> : null}
        </View>
        {!meal ? <Segments label="식사 입력 방법" options={modes} value={mode} onChange={(value) => { setMode(value); setCalculating(false); setError(undefined); }} /> : null}
        {mode === "library" ? (
          <LibraryPanel api={api} profileId={profileId} busy={busy || eatenAt === undefined} error={error}
            onPick={(item, from) => { fill(item, from); setMode("manual"); }}
            onQuickAdd={(item, from) => void save({ ...item, source: from })} />
        ) : null}
        {mode === "text" ? (
          <TextEstimatePanel api={api} profileId={profileId} mealType={mealType} estimate={estimate} onBusy={setCalculating}
            onEstimate={(value) => { setEstimate(value); if (value) fill(value, "ai_text"); }} />
        ) : null}
        {showForm ? form : null}
      </FormScroll>
    </View>
  );
}

function dayOptions(day: string, today: string): { value: string; label: string }[] {
  const days = [today, shiftDate(today, -1), shiftDate(today, -2)];
  return (days.includes(day) ? days : [...days, day]).map((value) => ({ value, label: dayTitle(value, today) }));
}

type LibraryItem = { name: string; nutrition: NutritionTarget };

function LibraryPanel({ api, profileId, busy, error, onPick, onQuickAdd }: {
  readonly api: CalAiApiClient; readonly profileId: string; readonly busy: boolean; readonly error?: string;
  readonly onPick: (item: LibraryItem, source: MealSource) => void; readonly onQuickAdd: (item: LibraryItem, source: MealSource) => void;
}) {
  const [query, setQuery] = useState("");
  const [library, setLibrary] = useState<MealLibrary>();
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      setFailure(undefined);
      api.getMealLibrary(profileId, query.trim()).then((value) => { if (current) setLibrary(value); })
        .catch((reason: unknown) => { if (current) setFailure(reason instanceof ApiClientError ? reason.userMessage : "내 음식을 불러오지 못했어요."); });
    }, library ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [api, profileId, query, attempt]);

  async function removeFavorite(favoriteId: string): Promise<void> {
    try {
      await api.deleteFavoriteMeal(profileId, favoriteId);
      setAttempt((value) => value + 1);
    } catch (reason) {
      setFailure(reason instanceof ApiClientError ? reason.userMessage : "삭제하지 못했어요. 다시 시도해 주세요.");
    }
  }

  const empty = library && !library.favorites.length && !library.frequent.length;
  return (
    <>
      <Field label="기록했던 음식 찾기" value={query} onChange={setQuery} placeholder="음식 이름" maxLength={60} />
      {error ? <Notice tone="error" text={error} /> : null}
      {failure ? <Notice tone="error" text={failure} onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {!library && !failure ? <ActivityIndicator color={freshGreen.indicator} /> : null}
      {empty ? <Text style={ui.body}>{query.trim() ? "찾는 음식이 없어요. 직접 입력이나 글로 계산을 이용해 주세요." : "식사를 기록하면 자주 먹는 음식이 여기에 모여요. 한 번에 다시 기록할 수 있어요."}</Text> : null}
      {library?.favorites.length ? (
        <View>
          <Text style={ui.sectionTitle} accessibilityRole="header">저장한 음식</Text>
          {library.favorites.map((item) => (
            <LibraryRow key={item.id} item={item} detail={macroText(item.nutrition)} busy={busy} favorite onPick={() => onPick(item, "favorite")} onQuickAdd={() => onQuickAdd(item, "favorite")}
              onRemove={() => confirmAction("저장한 음식에서 뺄까요?", `${item.name}의 지난 식사 기록은 그대로 남아요.`, "빼기", () => void removeFavorite(item.id))} />
          ))}
        </View>
      ) : null}
      {library?.frequent.length ? (
        <View>
          <Text style={ui.sectionTitle} accessibilityRole="header">자주 먹는 음식</Text>
          {library.frequent.map((item) => (
            <LibraryRow key={item.name} item={item} detail={`${item.timesLogged}번 기록 · ${macroText(item.nutrition)}`} busy={busy} onPick={() => onPick(item, "repeat")} onQuickAdd={() => onQuickAdd(item, "repeat")} />
          ))}
        </View>
      ) : null}
    </>
  );
}

function macroText({ proteinG, carbsG, fatG }: NutritionTarget): string {
  return `단 ${proteinG} · 탄 ${carbsG} · 지 ${fatG}g`;
}

function LibraryRow({ item, detail, busy, favorite, onPick, onQuickAdd, onRemove }: {
  readonly item: LibraryItem; readonly detail: string; readonly busy: boolean; readonly favorite?: boolean;
  readonly onPick: () => void; readonly onQuickAdd: () => void; readonly onRemove?: () => void;
}) {
  return (
    <View style={styles.libraryRow}>
      <TouchableOpacity style={styles.libraryCopy} onPress={onPick} accessibilityRole="button" accessibilityLabel={`${item.name} ${item.nutrition.caloriesKcal}킬로칼로리`} accessibilityHint="양을 고쳐서 기록합니다">
        <View style={styles.nameRow}>
          {favorite ? <Star size={13} color={freshGreen.indicator} fill={freshGreen.fill} /> : null}
          <Text style={[ui.strong, { flexShrink: 1 }]}>{item.name}</Text>
        </View>
        <Text style={ui.caption}>{item.nutrition.caloriesKcal.toLocaleString()}kcal · {detail}</Text>
      </TouchableOpacity>
      {onRemove ? <TouchableOpacity style={ui.iconButton} onPress={onRemove} accessibilityRole="button" accessibilityLabel={`${item.name} 저장한 음식에서 빼기`}><Trash2 size={17} color={uiColors.weak} /></TouchableOpacity> : null}
      <TouchableOpacity style={[styles.addButton, busy && ui.disabled]} disabled={busy} onPress={onQuickAdd} accessibilityRole="button" accessibilityLabel={`${item.name} 바로 기록`}>
        <Plus size={18} color={freshGreen.onFill} />
      </TouchableOpacity>
    </View>
  );
}

function TextEstimatePanel({ api, profileId, mealType, estimate, onBusy, onEstimate }: {
  readonly api: CalAiApiClient; readonly profileId: string; readonly mealType: MealType; readonly estimate?: MealEstimate; readonly onBusy: (busy: boolean) => void; readonly onEstimate: (estimate?: MealEstimate) => void;
}) {
  const [state, setState] = useState<ChatState>();
  const [text, setText] = useState("");
  const [question, setQuestion] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setError(undefined);
    api.getChat(profileId).then((value) => { if (current) setState(value); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof ApiClientError ? reason.userMessage : "AI 설정을 불러오지 못했어요."); });
    return () => { current = false; };
  }, [api, profileId, attempt]);

  // An answer that arrives after the user moved on to typing the values must not replace what they typed.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  async function run<T>(action: () => Promise<T>, done: (value: T) => void): Promise<void> {
    if (busy) return;
    Keyboard.dismiss();
    setBusy(true);
    onBusy(true);
    setError(undefined);
    try {
      const value = await action();
      if (open.current) done(value);
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "요청을 처리하지 못했어요. 다시 시도해 주세요.");
      if (reason instanceof ApiClientError && reason.status === 403) setAttempt((value) => value + 1);
    } finally {
      setBusy(false);
      if (open.current) onBusy(false);
    }
  }

  if (!state) return error ? <Notice tone="error" text={error} onRetry={() => setAttempt((value) => value + 1)} /> : <ActivityIndicator color={freshGreen.indicator} />;
  if (!state.consented) {
    return <AiTextConsent busy={busy} error={error} onAccept={() => void run(() => api.setChatConsent(profileId, true, state.policyVersion), setState)} />;
  }
  return (
    <>
      <Field label="먹은 음식을 글로 써 주세요" value={text} onChange={setText} multiline maxLength={500} placeholder="예: 김치찌개 1인분이랑 공깃밥 하나, 계란말이 두 조각" disabled={busy} />
      <PrimaryButton label={estimate ? "다시 계산" : "칼로리 계산"} busy={busy} disabled={!text.trim()} onPress={() => void run(() => api.estimateMeal(profileId, text.trim(), mealType), (result) => {
        onEstimate(result.estimate);
        setQuestion(result.estimate ? undefined : result.question ?? "음식 이름과 양을 조금 더 자세히 써 주세요.");
      })} />
      {question ? <Notice text={question} /> : null}
      {error ? <Notice tone="error" text={error} /> : null}
      {estimate ? (
        <View style={styles.estimate}>
          <Text style={ui.caption}>AI 추정</Text>
          <Text style={styles.range}>{estimate.caloriesLow.toLocaleString()}~{estimate.caloriesHigh.toLocaleString()} <Text style={ui.caption}>kcal</Text></Text>
          <Text style={ui.body}>{estimate.assumption}</Text>
          <Text style={ui.caption}>아래 값을 확인하고 필요하면 고친 뒤 기록해 주세요.</Text>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  when: { gap: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  gridCell: { flexGrow: 1, flexBasis: "45%" },
  libraryRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 62, borderBottomWidth: 1, borderBottomColor: uiColors.line, paddingVertical: 6 },
  libraryCopy: { flex: 1, minWidth: 0, minHeight: 48, justifyContent: "center", gap: 2 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  addButton: { width: 40, height: 40, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: freshGreen.fill },
  estimate: { gap: 4, borderRadius: 8, backgroundColor: freshGreen.tint, padding: 14 },
  range: { color: uiColors.ink, fontSize: 24, lineHeight: 31, fontWeight: "800", fontVariant: ["tabular-nums"] }
});
