import type { ExerciseRecord, TrainingStats, WorkoutHistoryItem } from "@cal-ai/shared";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import { CalculationSources } from "../components/CalculationSources";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { ApiClientError, type CalAiApiClient } from "../api";
import { confirmAction, Notice, OutlineButton, TextButton, ui, uiColors } from "../components/ui";
import { dayTitle, shiftDate, weekOf } from "../flow/diary";
import { bodyPartLabel } from "../flow/exerciseLabels";
import { setLogText, setTypeOptions, workoutIntensityLabel } from "../flow/workoutLog";
import { freshGreen } from "../theme";

const PAGE = 10;
const weekdays = ["월", "화", "수", "목", "금", "토", "일"];

export function TrainingRecordsPanel({ api, profileId, today, refreshKey, onDeleted }: {
  readonly api: CalAiApiClient;
  readonly profileId: string;
  readonly today: string;
  /** Changes when a workout is saved or removed. */
  readonly refreshKey: unknown;
  readonly onDeleted: () => void;
}) {
  const [stats, setStats] = useState<TrainingStats>();
  const [sessions, setSessions] = useState<readonly WorkoutHistoryItem[]>();
  const [shown, setShown] = useState(PAGE);
  const [allRecords, setAllRecords] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const latestApi = useRef(api);
  latestApi.current = api;

  useEffect(() => {
    let current = true;
    setError(undefined);
    Promise.all([latestApi.current.getTrainingStats(profileId, today), latestApi.current.getWorkoutHistory(profileId, 100)]).then(([nextStats, history]) => {
      if (!current) return;
      setStats(nextStats);
      setSessions(history.sessions);
    }).catch((reason: unknown) => { if (current) setError(reason instanceof ApiClientError ? reason.userMessage : "운동 기록을 불러오지 못했어요."); });
    return () => { current = false; };
  }, [profileId, today, refreshKey, attempt]);

  async function remove(sessionId: string): Promise<void> {
    setError(undefined);
    try {
      await latestApi.current.deleteWorkoutSession(profileId, sessionId);
      setSessions((current) => current?.filter((item) => item.sessionId !== sessionId));
      setAttempt((value) => value + 1);
      onDeleted();
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "운동 기록을 삭제하지 못했어요.");
    }
  }

  if (!stats || !sessions) return error ? <Notice tone="error" text={error} onRetry={() => setAttempt((value) => value + 1)} /> : <ActivityIndicator style={styles.loading} color={freshGreen.indicator} />;
  const change = Math.round(stats.weekVolumeKg - stats.previousWeekVolumeKg);
  const parts = stats.bodyParts.filter((item) => item.sets > 0);
  const mostSets = Math.max(1, ...parts.map((item) => item.sets));
  const records = allRecords ? stats.records : stats.records.slice(0, 5);
  return (
    <View>
      {error ? <Notice tone="error" text={error} /> : null}
      <View style={styles.section}>
        <Text style={ui.sectionTitle} accessibilityRole="header">최근 7일</Text>
        <View style={styles.facts}>
          <Fact label="운동" value={`${stats.weekSessions}회`} />
          <Fact label="시간" value={`${stats.weekMinutes}분`} />
          <Fact label="세트" value={`${stats.weekSets}세트`} />
          <Fact label="총 무게" value={`${Math.round(stats.weekVolumeKg).toLocaleString()}kg`} />
        </View>
        {stats.previousWeekVolumeKg > 0 ? <Text style={ui.caption}>들어 올린 무게가 그 전 7일보다 {change === 0 ? "같아요" : `${Math.abs(change).toLocaleString()}kg ${change > 0 ? "늘었어요" : "줄었어요"}`}.</Text> : null}
        {stats.activeWeeksInARow > 1 ? <Text style={ui.caption}>{stats.activeWeeksInARow}주 연속으로 운동했어요.</Text> : null}
      </View>

      <View style={styles.section}>
        <Text style={ui.sectionTitle} accessibilityRole="header">운동한 날</Text>
        <TrainedDays trained={stats.trainedDays} today={today} />
      </View>

      {parts.length ? (
        <View style={styles.section}>
          <Text style={ui.sectionTitle} accessibilityRole="header">부위별 세트 · 최근 7일</Text>
          {parts.map((item) => (
            <View key={item.bodyPart} style={styles.partRow} accessible accessibilityLabel={`${bodyPartLabel(item.bodyPart)} ${item.sets}세트`}>
              <Text style={[ui.caption, styles.partName]}>{bodyPartLabel(item.bodyPart)}</Text>
              <View style={styles.partTrack}><View style={[styles.partBar, { width: `${item.sets / mostSets * 100}%` }]} /></View>
              <Text style={[ui.caption, styles.partValue]}>{item.sets}세트</Text>
            </View>
          ))}
        </View>
      ) : null}

      {stats.records.length ? (
        <View style={styles.section}>
          <Text style={ui.sectionTitle} accessibilityRole="header">종목별 최고 기록</Text>
          {records.map((record) => <RecordRow key={record.name} record={record} today={today} />)}
          {stats.records.length > 5 ? <TextButton label={allRecords ? "접기" : `${stats.records.length}개 모두 보기`} onPress={() => setAllRecords((value) => !value)} /> : null}
          <Text style={ui.caption}>{stats.note}</Text>
          <CalculationSources />
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={ui.sectionTitle} accessibilityRole="header">지난 운동</Text>
        {!sessions.length ? <Text style={ui.body}>아직 저장한 운동이 없어요. 운동을 마치면 세트와 무게가 여기에 쌓여요.</Text> : null}
        {sessions.slice(0, shown).map((item) => <SessionRow key={item.sessionId} item={item} today={today} onDelete={() => confirmAction("운동 기록을 삭제할까요?", "이 운동으로 계산한 최고 기록과 다음 목표도 다시 계산해요.", "삭제", () => void remove(item.sessionId))} />)}
        {sessions.length > shown ? <OutlineButton label="더 보기" onPress={() => setShown((value) => value + PAGE)} /> : null}
      </View>
    </View>
  );
}

function Fact({ label, value }: { readonly label: string; readonly value: string }) {
  return <View style={styles.fact}><Text style={ui.caption}>{label}</Text><Text style={styles.factValue}>{value}</Text></View>;
}

function TrainedDays({ trained, today }: { readonly trained: readonly string[]; readonly today: string }) {
  const days = [3, 2, 1, 0].flatMap((weeks) => weekOf(shiftDate(today, -7 * weeks)));
  const count = days.filter((day) => trained.includes(day)).length;
  return (
    <View accessible accessibilityLabel={`최근 4주 동안 ${count}일 운동했어요`}>
      <View style={styles.calendar}>
        {weekdays.map((name) => <Text key={name} style={[ui.caption, styles.weekday]}>{name}</Text>)}
        {days.map((day) => {
          const done = trained.includes(day);
          return (
            <View key={day} style={styles.dayCell}>
              <View style={[styles.day, done && styles.dayDone, day === today && styles.dayToday]}>
                <Text allowFontScaling={false} style={[styles.dayText, done && styles.dayTextDone, day > today && styles.dayFuture]}>{Number(day.slice(8))}</Text>
              </View>
            </View>
          );
        })}
      </View>
      <Text style={ui.caption}>최근 4주 · {count}일 운동했어요</Text>
    </View>
  );
}

function RecordRow({ record, today }: { readonly record: ExerciseRecord; readonly today: string }) {
  const [open, setOpen] = useState(false);
  const points = record.history.slice(-8);
  const top = Math.max(1, ...points.map((point) => point.estimated1rmKg));
  return (
    <View style={styles.listRow}>
      <TouchableOpacity style={styles.listHeader} onPress={() => setOpen((value) => !value)} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <View style={ui.column}>
          <Text style={ui.strong}>{record.name}</Text>
          <Text style={ui.caption}>{bodyPartLabel(record.bodyPart)} · {dayTitle(record.achievedOn, today)}</Text>
        </View>
        <View style={styles.right}>
          <Text style={ui.strong}>{record.bestLoadKg}kg × {record.bestReps}회</Text>
          <Text style={ui.caption}>1회 최대 약 {Math.round(record.estimated1rmKg)}kg</Text>
        </View>
        {open ? <ChevronUp size={18} color={uiColors.muted} /> : <ChevronDown size={18} color={uiColors.muted} />}
      </TouchableOpacity>
      {open ? points.map((point) => (
        <View key={point.performedOn} style={styles.partRow} accessible accessibilityLabel={`${dayTitle(point.performedOn, today)} 1회 최대 약 ${Math.round(point.estimated1rmKg)}킬로그램`}>
          <Text style={[ui.caption, styles.pointDate]}>{dayTitle(point.performedOn, today)}</Text>
          <View style={styles.partTrack}><View style={[styles.partBar, { width: `${point.estimated1rmKg / top * 100}%` }]} /></View>
          <Text style={[ui.caption, styles.partValue]}>{Math.round(point.estimated1rmKg)}kg</Text>
        </View>
      )) : null}
    </View>
  );
}

function SessionRow({ item, today, onDelete }: { readonly item: WorkoutHistoryItem; readonly today: string; readonly onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.listRow}>
      <TouchableOpacity style={styles.listHeader} onPress={() => setOpen((value) => !value)} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <View style={ui.column}>
          <Text style={ui.strong}>{item.workoutTitle}</Text>
          <Text style={ui.caption}>{[dayTitle(item.performedOn, today), `${item.durationMinutes}분`, workoutIntensityLabel(item.sessionRpe)].filter(Boolean).join(" · ")}</Text>
        </View>
        <View style={styles.right}>
          <Text style={ui.caption}>{item.setsCompleted ? `${item.setsCompleted}세트` : `${item.exerciseCount}종목`}</Text>
          {item.totalVolumeKg > 0 ? <Text style={ui.caption}>{Math.round(item.totalVolumeKg).toLocaleString()}kg</Text> : null}
        </View>
        {open ? <ChevronUp size={18} color={uiColors.muted} /> : <ChevronDown size={18} color={uiColors.muted} />}
      </TouchableOpacity>
      {open ? (
        <View style={styles.details}>
          {item.exercises?.map((exercise, index) => (
            <View key={`${exercise.name}-${index}`}>
              <Text style={ui.strong}>{exercise.name}</Text>
              {exercise.sets.map((set) => {
                const type = setTypeOptions.find((option) => option.value === set.setType)?.mark;
                return <Text key={set.setNumber} style={ui.caption}>{type || `${set.setNumber}세트`} · {setLogText(set) || "완료"}</Text>;
              })}
              {exercise.note ? <Text style={ui.caption}>메모: {exercise.note}</Text> : null}
            </View>
          ))}
          {item.energy ? <Text style={ui.caption}>소모 열량 추정 {item.energy.lowKcal}~{item.energy.highKcal}kcal</Text> : null}
          {item.note ? <Text style={ui.body}>{item.note}</Text> : null}
          <OutlineButton muted label="이 기록 삭제" onPress={onDelete} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { paddingVertical: 48 },
  section: { gap: 10, paddingVertical: 18, borderBottomWidth: 1, borderBottomColor: uiColors.line },
  facts: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  fact: { flexGrow: 1, flexBasis: 64, gap: 2 },
  factValue: { color: uiColors.ink, fontSize: 17, lineHeight: 23, fontWeight: "800", fontVariant: ["tabular-nums"] },
  calendar: { flexDirection: "row", flexWrap: "wrap", marginBottom: 6 },
  weekday: { width: "14.28%", textAlign: "center", paddingBottom: 4 },
  dayCell: { width: "14.28%", alignItems: "center", paddingVertical: 3 },
  day: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "transparent" },
  dayDone: { backgroundColor: freshGreen.fill },
  dayToday: { borderColor: freshGreen.indicator },
  dayText: { color: uiColors.muted, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  dayTextDone: { color: freshGreen.onFill, fontWeight: "800" },
  dayFuture: { opacity: 0.4 },
  partRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 26 },
  partName: { width: 48 },
  pointDate: { width: 72 },
  partTrack: { flex: 1, height: 10 },
  partBar: { height: 10, borderTopRightRadius: 4, borderBottomRightRadius: 4, backgroundColor: freshGreen.indicator },
  partValue: { width: 52, textAlign: "right", fontVariant: ["tabular-nums"] },
  listRow: { borderBottomWidth: 1, borderBottomColor: uiColors.line, paddingVertical: 4 },
  listHeader: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 54 },
  right: { alignItems: "flex-end" },
  details: { gap: 10, paddingBottom: 12 }
});
