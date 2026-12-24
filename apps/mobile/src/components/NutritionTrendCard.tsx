import type { DayNutrition, NutritionTrend } from "@cal-ai/shared";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { ApiClientError, type CalAiApiClient } from "../api";
import { dayTitle } from "../flow/diary";
import { freshGreen } from "../theme";
import { Notice, Segments, ui, uiColors } from "./ui";

const ranges = [{ value: 7, label: "7일" }, { value: 28, label: "28일" }] as const;
const PLOT_HEIGHT = 132;

export function NutritionTrendCard({ api, profileId, today, refreshKey }: {
  readonly api: Pick<CalAiApiClient, "getNutritionTrend">;
  readonly profileId: string;
  readonly today: string;
  /** Changes when meals change, so the chart reads the records again. */
  readonly refreshKey: unknown;
}) {
  const [range, setRange] = useState<number>(7);
  const [trend, setTrend] = useState<NutritionTrend>();
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setError(undefined);
    api.getNutritionTrend(profileId, today, range).then((value) => { if (current) setTrend(value); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof ApiClientError ? reason.userMessage : "섭취 추세를 불러오지 못했어요."); });
    return () => { current = false; };
  }, [api, profileId, today, range, refreshKey, attempt]);

  const day = trend?.days.find((item) => item.loggedOn === selected && item.mealsLogged > 0);
  const average = trend?.average;
  const change = average && trend.previousAverage ? average.caloriesKcal - trend.previousAverage.caloriesKcal : undefined;

  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Text style={[ui.sectionTitle, ui.column]} accessibilityRole="header">섭취 추세</Text>
        <View style={styles.range}><Segments label="섭취 추세 기간" options={ranges} value={range} onChange={(value) => { setRange(value); setSelected(undefined); }} /></View>
      </View>
      {error ? <Notice tone="error" text={error} onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {!trend && !error ? <ActivityIndicator color={freshGreen.indicator} /> : null}
      {trend && !average ? (
        <>
          <Text style={styles.metric}>기록 없음</Text>
          <Text style={ui.body}>{trend.summary}</Text>
        </>
      ) : null}
      {trend && average ? (
        <>
          <Text style={styles.metric}>{average.caloriesKcal.toLocaleString()} <Text style={ui.body}>kcal · 기록한 날 평균</Text></Text>
          <View style={styles.legend}>
            <View style={styles.goalKey} />
            <Text style={[ui.caption, ui.column]}>
              목표 {trend.target.caloriesKcal.toLocaleString()}kcal
              {change !== undefined ? ` · 이전 ${range}일보다 ${change === 0 ? "변화 없음" : `${Math.abs(change).toLocaleString()}kcal ${change > 0 ? "많음" : "적음"}`}` : ""}
            </Text>
          </View>
          <Bars trend={trend} selected={selected} today={today} onSelect={(value) => setSelected((current) => current === value ? undefined : value)} />
          {day ? (
            <View style={styles.selected} accessibilityLiveRegion="polite">
              <Text style={ui.strong}>{dayTitle(day.loggedOn, today)} · {day.nutrition.caloriesKcal.toLocaleString()}kcal</Text>
              <Text style={ui.caption}>단백질 {day.nutrition.proteinG}g · 탄수화물 {day.nutrition.carbsG}g · 지방 {day.nutrition.fatG}g · 물 {day.waterMl.toLocaleString()}ml</Text>
            </View>
          ) : <Text style={ui.caption}>막대를 누르면 그날의 영양소를 볼 수 있어요.</Text>}
          <View style={styles.facts}>
            <Fact label="평균 단백질" value={`${average.proteinG}g`} goal={`/ ${trend.target.proteinG}g`} />
            <Fact label="목표에 가까운 날" value={`${trend.daysOnTarget}일`} goal={`/ ${trend.daysLogged}일`} />
            <Fact label="기록한 날" value={`${trend.daysLogged}일`} goal={`/ ${range}일`} />
          </View>
          <Text style={ui.body}>{trend.summary}</Text>
        </>
      ) : null}
    </View>
  );
}

function Fact({ label, value, goal }: { readonly label: string; readonly value: string; readonly goal: string }) {
  return (
    <View style={styles.fact}>
      <Text style={ui.caption}>{label}</Text>
      <Text style={styles.factValue}>{value} <Text style={ui.caption}>{goal}</Text></Text>
    </View>
  );
}

function Bars({ trend, selected, today, onSelect }: { readonly trend: NutritionTrend; readonly selected?: string; readonly today: string; readonly onSelect: (date: string) => void }) {
  const goal = trend.target.caloriesKcal;
  const top = Math.max(goal * 1.25, ...trend.days.map((item) => item.nutrition.caloriesKcal));
  const goalOffset = goal / top * PLOT_HEIGHT;
  const dense = trend.days.length > 14;
  return (
    <View>
      <View style={styles.plot}>
        {trend.days.map((item) => (
          <TouchableOpacity key={item.loggedOn} style={styles.slot} activeOpacity={0.7} disabled={!item.mealsLogged} onPress={() => onSelect(item.loggedOn)}
            accessibilityRole="button" accessibilityState={{ selected: selected === item.loggedOn }} accessibilityLabel={barLabel(item, today)}>
            <View style={[styles.bar, { height: Math.max(item.mealsLogged ? 3 : 0, item.nutrition.caloriesKcal / top * PLOT_HEIGHT), marginHorizontal: dense ? 1 : 8 }, selected !== undefined && selected !== item.loggedOn && styles.barDimmed]} />
          </TouchableOpacity>
        ))}
        <View pointerEvents="none" style={[styles.goal, { bottom: goalOffset }]} />
      </View>
      <View style={styles.axis}>
        {trend.days.map((item, index) => (
          <View key={item.loggedOn} style={styles.axisSlot}>
            {!dense || index % 7 === 6 ? <Text allowFontScaling={false} numberOfLines={1} style={[styles.axisLabel, dense && styles.axisLabelWide]}>{dense ? shortDate(item.loggedOn) : Number(item.loggedOn.slice(8))}</Text> : null}
          </View>
        ))}
      </View>
    </View>
  );
}

function shortDate(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
}

function barLabel(item: DayNutrition, today: string): string {
  return item.mealsLogged ? `${dayTitle(item.loggedOn, today)} ${item.nutrition.caloriesKcal}킬로칼로리, 식사 ${item.mealsLogged}건` : `${dayTitle(item.loggedOn, today)} 기록 없음`;
}

const styles = StyleSheet.create({
  section: { gap: 10, paddingTop: 20, marginTop: 20, borderTopWidth: 1, borderTopColor: uiColors.line },
  heading: { flexDirection: "row", alignItems: "center", gap: 12 },
  range: { width: 132 },
  metric: { color: uiColors.ink, fontSize: 30, lineHeight: 37, fontWeight: "800", fontVariant: ["tabular-nums"] },
  plot: { height: PLOT_HEIGHT, flexDirection: "row", alignItems: "flex-end", borderBottomWidth: 1, borderBottomColor: uiColors.outline, marginTop: 6 },
  slot: { flex: 1, height: "100%", justifyContent: "flex-end" },
  bar: { borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: freshGreen.indicator },
  barDimmed: { opacity: 0.35 },
  goal: { position: "absolute", left: 0, right: 0, height: 1, backgroundColor: uiColors.muted },
  legend: { flexDirection: "row", alignItems: "center", gap: 6 },
  goalKey: { width: 14, height: 2, backgroundColor: uiColors.muted },
  axis: { flexDirection: "row", marginTop: 4, height: 15 },
  axisSlot: { flex: 1, alignItems: "center" },
  axisLabel: { color: uiColors.weak, fontSize: 10, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
  axisLabelWide: { width: 40, textAlign: "right", marginRight: 26 },
  selected: { gap: 2, borderRadius: 8, backgroundColor: freshGreen.tint, padding: 12 },
  facts: { flexDirection: "row", gap: 12, paddingVertical: 4 },
  fact: { flex: 1, minWidth: 0, gap: 2 },
  factValue: { color: uiColors.ink, fontSize: 16, lineHeight: 22, fontWeight: "800", fontVariant: ["tabular-nums"] }
});
