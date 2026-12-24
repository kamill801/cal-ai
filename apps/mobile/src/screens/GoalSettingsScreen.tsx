import type { NutritionTarget, OnboardingRequest, ProfileSettings } from "@cal-ai/shared";
import { useEffect, useState } from "react";
import { CalculationSources } from "../components/CalculationSources";
import { ActivityIndicator, Keyboard, StyleSheet, Text, View } from "react-native";
import { ApiClientError, type CalAiApiClient } from "../api";
import { Choices, Field, FormScroll, Notice, OutlineButton, PrimaryButton, ScreenHeader, ui, uiColors } from "../components/ui";
import { nutritionDraft, nutritionFields, parseNutritionDraft, targetForCalories, targetProblem, type NutritionDraft } from "../flow/diary";
import { freshGreen } from "../theme";
import { activityOptions, equipmentOptions, experienceOptions, goalOptions, sexOptions, trainingOptions } from "./OnboardingScreen";

type Section = "target" | "profile" | "water";

export function GoalSettingsScreen({ api, profileId, latestWeightKg, proposedKcal, onBack, onChanged }: {
  readonly api: CalAiApiClient;
  readonly profileId: string;
  /** The newest weight on the 변화 screen, offered here because a target should use it. */
  readonly latestWeightKg?: number;
  /** Calories suggested on the 변화 screen, filled in but not saved. */
  readonly proposedKcal?: number;
  readonly onBack: () => void;
  readonly onChanged: () => void;
}) {
  const [settings, setSettings] = useState<ProfileSettings>();
  const [draft, setDraft] = useState<NutritionDraft>(() => nutritionDraft());
  const [profile, setProfile] = useState<OnboardingRequest>();
  const [numbers, setNumbers] = useState({ age: "", heightCm: "", currentWeightKg: "", targetWeightKg: "", sessionMinutes: "" });
  const [water, setWater] = useState("");
  const [busy, setBusy] = useState<Section>();
  const [message, setMessage] = useState<{ section: Section; text: string; error?: boolean }>();
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  /** Fills the form. After one section is saved, unsaved edits in the others stay. */
  function show(next: ProfileSettings, only?: Section): void {
    setSettings(next);
    if (!only || only === "target") setDraft(nutritionDraft(next.target));
    if (!only || only === "profile") {
      setProfile(next.onboarding);
      setNumbers({
        age: String(next.onboarding.age), heightCm: String(next.onboarding.heightCm), currentWeightKg: String(next.onboarding.currentWeightKg),
        targetWeightKg: next.onboarding.targetWeightKg === undefined ? "" : String(next.onboarding.targetWeightKg), sessionMinutes: String(next.onboarding.sessionMinutes ?? 60)
      });
    }
    if (!only || only === "water") setWater(String(next.waterGoalMl));
  }

  useEffect(() => {
    let current = true;
    setLoadError(undefined);
    api.getSettings(profileId).then((value) => {
      if (!current) return;
      show(value);
      if (!proposedKcal || proposedKcal === value.target.caloriesKcal) return;
      setDraft(nutritionDraft(targetForCalories(value.target, proposedKcal)));
      setMessage({ section: "target", text: `제안한 ${proposedKcal.toLocaleString()}kcal를 넣어 뒀어요. 확인하고 저장하면 목표가 바뀌어요.` });
    })
      .catch((reason: unknown) => { if (current) setLoadError(reason instanceof ApiClientError ? reason.userMessage : "목표를 불러오지 못했어요."); });
    return () => { current = false; };
  }, [api, profileId, proposedKcal, attempt]);

  async function save(section: Section, action: () => Promise<ProfileSettings>, done: string): Promise<void> {
    if (busy) return;
    Keyboard.dismiss();
    setBusy(section);
    setMessage(undefined);
    try {
      show(await action(), section);
      setMessage({ section, text: done });
      onChanged();
    } catch (reason) {
      setMessage({ section, error: true, text: reason instanceof ApiClientError ? reason.userMessage : "저장하지 못했어요. 다시 시도해 주세요." });
    } finally {
      setBusy(undefined);
    }
  }

  const target = parseNutritionDraft(draft);
  const problem = target ? targetProblem(target) : "숫자만 입력해 주세요.";
  const answers = profile ? readProfile(profile, numbers) : undefined;
  const waterGoal = /^\d+$/.test(water.trim()) && +water >= 500 && +water <= 4000 ? +water : undefined;
  const messageFor = (section: Section) => message?.section === section ? <Notice text={message.text} tone={message.error ? "error" : "info"} /> : null;
  const suggested = settings?.suggestedTarget;
  const differs = settings && suggested && !sameTarget(settings.target, suggested);

  return (
    <View style={ui.screen}>
      <ScreenHeader title="목표와 내 정보" onBack={onBack} />
      <FormScroll>
        {loadError ? <Notice tone="error" text={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : null}
        {!settings && !loadError ? <ActivityIndicator color={freshGreen.indicator} /> : null}
        {settings && profile && suggested ? (
          <>
            <View style={styles.section}>
              <Text style={ui.sectionTitle} accessibilityRole="header">하루 영양 목표</Text>
              <View style={styles.grid}>
                {nutritionFields.map(({ key, label, unit }) => (
                  <View key={key} style={styles.cell}><Field label={label} unit={unit} keyboard="number-pad" maxLength={4} value={draft[key]} onChange={(value) => setDraft((current) => ({ ...current, [key]: value }))} /></View>
                ))}
              </View>
              {problem ? <Text style={ui.caption} accessibilityLiveRegion="polite">{problem}</Text> : null}
              {target && target.caloriesKcal >= 1200 && problem ? <OutlineButton label="탄수화물을 칼로리에 맞추기" onPress={() => setDraft(nutritionDraft(targetForCalories({ ...settings.target, proteinG: Math.max(20, target.proteinG), fatG: Math.max(20, target.fatG) }, target.caloriesKcal)))} /> : null}
              {messageFor("target")}
              <PrimaryButton label="이 목표로 저장" busy={busy === "target"} disabled={Boolean(busy) || !target || Boolean(problem) || sameTarget(target, settings.target)} onPress={() => { if (target) void save("target", () => api.updateTarget(profileId, target), "목표를 바꿨어요. 오늘 남은 칼로리에 바로 반영돼요."); }} />
              {differs ? (
                <View style={styles.suggestion}>
                  <Text style={ui.strong}>내 정보로 계산한 추천 목표</Text>
                  <Text style={ui.body}>{suggested.caloriesKcal.toLocaleString()}kcal · 단백질 {suggested.proteinG}g · 탄수화물 {suggested.carbsG}g · 지방 {suggested.fatG}g</Text>
                  <OutlineButton label="추천 목표로 바꾸기" disabled={Boolean(busy)} onPress={() => void save("target", () => api.updateSettings(profileId, settings.onboarding, true), "추천 목표로 바꿨어요.")} />
                </View>
              ) : null}
              {settings.warnings.map((warning) => <Text key={warning} style={ui.caption}>{warning}</Text>)}
              <CalculationSources />
            </View>

            <View style={styles.section}>
              <Text style={ui.sectionTitle} accessibilityRole="header">내 정보</Text>
              <Text style={ui.caption}>바꿔도 지금 목표는 그대로예요. 저장하면 추천 목표를 다시 계산해서 보여드려요.</Text>
              <View style={styles.grid}>
                <View style={styles.cell}><Field label="만 나이" unit="세" keyboard="number-pad" maxLength={3} value={numbers.age} onChange={(age) => setNumbers((current) => ({ ...current, age }))} /></View>
                <View style={styles.cell}><Field label="키" unit="cm" keyboard="decimal-pad" maxLength={5} value={numbers.heightCm} onChange={(heightCm) => setNumbers((current) => ({ ...current, heightCm }))} /></View>
                <View style={styles.cell}><Field label="현재 체중" unit="kg" keyboard="decimal-pad" maxLength={5} value={numbers.currentWeightKg} onChange={(currentWeightKg) => setNumbers((current) => ({ ...current, currentWeightKg }))} /></View>
                <View style={styles.cell}><Field label="목표 체중 (선택)" unit="kg" keyboard="decimal-pad" maxLength={5} value={numbers.targetWeightKg} onChange={(targetWeightKg) => setNumbers((current) => ({ ...current, targetWeightKg }))} /></View>
              </View>
              {latestWeightKg !== undefined && latestWeightKg !== Number(numbers.currentWeightKg) ? (
                <OutlineButton label={`최근 기록한 ${latestWeightKg}kg으로 채우기`} disabled={Boolean(busy)} onPress={() => setNumbers((current) => ({ ...current, currentWeightKg: String(latestWeightKg) }))} />
              ) : null}
              <Choices label="성별" options={sexOptions} value={profile.sex} onChange={(sex) => setProfile({ ...profile, sex })} />
              <Choices label="목표" options={goalOptions} value={profile.goalType} onChange={(goalType) => setProfile({ ...profile, goalType })} />
              <Choices label="활동량" options={activityOptions} value={profile.activityLevel} onChange={(activityLevel) => setProfile({ ...profile, activityLevel })} />
              <Choices label="운동 빈도" options={trainingOptions} value={profile.trainingFrequency} onChange={(trainingFrequency) => setProfile({ ...profile, trainingFrequency })} />
              <Choices label="운동 경력" options={experienceOptions} value={profile.experienceLevel} onChange={(experienceLevel) => setProfile({ ...profile, experienceLevel })} />
              <Choices label="사용할 수 있는 장비" options={equipmentOptions} value={profile.availableEquipment ?? []} onChange={(item) => {
                const current = profile.availableEquipment ?? [];
                setProfile({ ...profile, availableEquipment: current.includes(item) ? current.filter((value) => value !== item) : [...current, item] });
              }} />
              <Field label="한 번에 운동할 시간" unit="분" keyboard="number-pad" maxLength={3} value={numbers.sessionMinutes} onChange={(sessionMinutes) => setNumbers((current) => ({ ...current, sessionMinutes }))} />
              {!answers ? <Text style={ui.caption}>나이 18~100세, 키 100~230cm, 체중 30~250kg, 운동 시간 20~120분으로 입력하고 장비를 하나 이상 골라 주세요.</Text> : null}
              {messageFor("profile")}
              <PrimaryButton label="내 정보 저장" busy={busy === "profile"} disabled={Boolean(busy) || !answers} onPress={() => { if (answers) void save("profile", () => api.updateSettings(profileId, answers, false), "내 정보를 저장했어요. 위의 추천 목표를 확인해 주세요."); }} />
            </View>

            <View style={styles.section}>
              <Text style={ui.sectionTitle} accessibilityRole="header">물 목표</Text>
              <Field label="하루 물 목표" unit="ml" keyboard="number-pad" maxLength={4} value={water} onChange={setWater} />
              {waterGoal === undefined ? <Text style={ui.caption}>500~4,000ml 사이로 정해 주세요.</Text> : null}
              <Text style={ui.caption}>신장·심장 질환처럼 물 섭취를 조절해야 하는 상황이라면 의료진이 정한 양을 따라 주세요.</Text>
              {messageFor("water")}
              <PrimaryButton label="물 목표 저장" busy={busy === "water"} disabled={Boolean(busy) || waterGoal === undefined || waterGoal === settings.waterGoalMl} onPress={() => { if (waterGoal) void save("water", () => api.setWaterGoal(profileId, waterGoal), "물 목표를 바꿨어요."); }} />
            </View>
          </>
        ) : null}
      </FormScroll>
    </View>
  );
}

function sameTarget(a: NutritionTarget, b: NutritionTarget): boolean {
  return nutritionFields.every(({ key }) => a[key] === b[key]);
}

function readProfile(profile: OnboardingRequest, numbers: Record<"age" | "heightCm" | "currentWeightKg" | "targetWeightKg" | "sessionMinutes", string>): OnboardingRequest | undefined {
  const read = (value: string, low: number, high: number, whole = false) => {
    const number = Number(value.trim().replace(",", "."));
    return value.trim() && Number.isFinite(number) && number >= low && number <= high && (!whole || Number.isInteger(number)) ? number : undefined;
  };
  const age = read(numbers.age, 18, 100, true);
  const heightCm = read(numbers.heightCm, 100, 230);
  const currentWeightKg = read(numbers.currentWeightKg, 30, 250);
  const targetWeightKg = read(numbers.targetWeightKg, 30, 250);
  const sessionMinutes = read(numbers.sessionMinutes, 20, 120, true);
  if (age === undefined || heightCm === undefined || currentWeightKg === undefined || sessionMinutes === undefined || (numbers.targetWeightKg.trim() && targetWeightKg === undefined) || !profile.availableEquipment?.length) return undefined;
  return { ...profile, age, heightCm, currentWeightKg, targetWeightKg, sessionMinutes };
}

const styles = StyleSheet.create({
  section: { gap: 14, paddingBottom: 24, borderBottomWidth: 1, borderBottomColor: uiColors.line },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  cell: { flexGrow: 1, flexBasis: "45%" },
  suggestion: { gap: 8, borderRadius: 8, backgroundColor: freshGreen.tint, padding: 14 }
});
