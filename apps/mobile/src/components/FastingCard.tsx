import type { FastingRecord, FastingState } from "@cal-ai/shared";
import { Clock3 } from "lucide-react-native";
import { useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { ApiClientError, type CalAiApiClient } from "../api";
import { clockTime, dayTitle, fastingHourOptions, fastingProgress, fastingStart, hoursAndMinutes, localDate, shiftDate } from "../flow/diary";
import { freshGreen } from "../theme";
import { BottomSheet } from "./BottomSheet";
import { Choices, confirmAction, Field, Notice, OutlineButton, PrimaryButton, TextButton, ui, uiColors } from "./ui";

export function FastingCard({ api, profileId, current, onChange }: {
  readonly api: Pick<CalAiApiClient, "getFasting" | "startFasting" | "updateFasting" | "deleteFasting">;
  readonly profileId: string;
  readonly current?: FastingRecord;
  readonly onChange: (current: FastingRecord | undefined) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<FastingState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [hours, setHours] = useState<number>(14);
  const [clock, setClock] = useState("");
  const today = localDate(new Date(now));

  useEffect(() => {
    if (!current) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [current]);

  async function run(action: () => Promise<FastingState>, close = false): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await action();
      setState(next);
      onChange(next.current);
      if (close) setOpen(false);
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "단식 기록을 저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  }

  function openSheet(): void {
    setNow(Date.now());
    setClock(clockTime(current ? new Date(current.startedAt) : new Date()));
    setOpen(true);
    void run(() => api.getFasting(profileId));
  }

  const progress = current ? fastingProgress(current, now) : undefined;
  const start = fastingStart(clock, new Date(), current?.startedAt);
  const startChanged = current && start && Math.abs(start.getTime() - Date.parse(current.startedAt)) >= 60_000;

  return (
    <View style={styles.section}>
      <TouchableOpacity style={styles.heading} onPress={openSheet} accessibilityRole="button" accessibilityHint="단식 시간을 기록하고 지난 기록을 봅니다">
        <Clock3 size={18} color={freshGreen.indicator} />
        <Text style={styles.title}>공복 시간</Text>
        <Text style={styles.value}>
          {progress ? (progress.reached ? `${hoursAndMinutes(progress.elapsedMs)} · 목표 도달` : `${hoursAndMinutes(progress.elapsedMs)} / ${current!.targetHours}시간`) : "시작하기"}
        </Text>
      </TouchableOpacity>
      {progress ? (
        <View style={styles.track} accessible accessibilityRole="progressbar" accessibilityLabel="공복 시간 진행률" accessibilityValue={{ min: 0, max: 100, now: progress.percent }}>
          <View style={[styles.fill, { width: `${progress.percent}%` }]} />
        </View>
      ) : null}

      <BottomSheet visible={open} title={current ? "공복 시간 기록 중" : "공복 시간 기록하기"} onClose={() => setOpen(false)}>
        {progress && current ? (
          <View style={styles.status}>
            <Text style={styles.big}>{hoursAndMinutes(progress.elapsedMs)}</Text>
            <Text style={ui.body}>{progress.reached ? `목표 ${current.targetHours}시간을 채웠어요. 이제 식사해도 괜찮아요.` : `목표 ${current.targetHours}시간까지 ${hoursAndMinutes(progress.leftMs)} 남았어요.`}</Text>
          </View>
        ) : (
          <Choices label="목표 시간" options={fastingHourOptions.map((value) => ({ value, label: `${value}시간` }))} value={hours} onChange={setHours} />
        )}
        <Field label="마지막 식사를 마친 시간" value={clock} onChange={setClock} keyboard="numbers-and-punctuation" maxLength={5} placeholder="예: 20:30" />
        {start ? <Text style={ui.caption}>{dayTitle(localDate(start), today)} {clockTime(start)}부터 계산해요.</Text> : <Text style={ui.caption}>20:30처럼 24시간 형식으로 입력해 주세요.</Text>}
        {error ? <Notice tone="error" text={error} /> : null}
        {current ? (
          <>
            {startChanged ? <OutlineButton label="시작 시간 바꾸기" disabled={busy} onPress={() => void run(() => api.updateFasting(profileId, current.id, start!.toISOString()))} /> : null}
            <PrimaryButton label="지금 끝내기" busy={busy} onPress={() => void run(() => api.updateFasting(profileId, current.id, current.startedAt, new Date().toISOString()), true)} />
            <TextButton label="기록하지 않고 취소" danger disabled={busy} onPress={() => void run(() => api.deleteFasting(profileId, current.id), true)} />
          </>
        ) : (
          <PrimaryButton label="시작" busy={busy} disabled={!start} onPress={() => void run(() => api.startFasting(profileId, start!.toISOString(), hours), true)} />
        )}
        {state?.recent.length ? (
          <View style={styles.history}>
            <Text style={ui.strong}>지난 기록</Text>
            {state.recent.map((record) => (
              <View key={record.id} style={styles.record}>
                <View style={ui.column}>
                  <Text style={ui.strong}>{hoursAndMinutes(fastingProgress(record, now).elapsedMs)}</Text>
                  <Text style={ui.caption}>{recordRange(record, today)} · 목표 {record.targetHours}시간</Text>
                </View>
                <TextButton label="삭제" danger disabled={busy} onPress={() => confirmAction("이 기록을 삭제할까요?", "공복 시간 기록에서 사라져요.", "삭제", () => void run(() => api.deleteFasting(profileId, record.id)))} />
              </View>
            ))}
          </View>
        ) : null}
        <Text style={ui.caption}>{state?.safetyNote ?? "임신·수유 중이거나 당뇨 등 질환이 있거나 섭식장애를 겪은 적이 있다면 단식을 하지 말고 의료진과 상의해 주세요."}</Text>
      </BottomSheet>
    </View>
  );
}

function recordRange(record: FastingRecord, today: string): string {
  const start = new Date(record.startedAt);
  const end = record.endedAt ? new Date(record.endedAt) : undefined;
  const startDay = localDate(start);
  const endDay = end ? localDate(end) : undefined;
  const endText = end && endDay ? `${endDay === startDay ? "" : endDay === shiftDate(startDay, 1) ? "다음 날 " : `${dayTitle(endDay, today)} `}${clockTime(end)}` : "";
  return `${dayTitle(startDay, today)} ${clockTime(start)} ~ ${endText}`;
}

const styles = StyleSheet.create({
  section: { gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: uiColors.line },
  heading: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, color: uiColors.ink, fontSize: 15, lineHeight: 20, fontWeight: "800" },
  value: { color: freshGreen.ink, fontSize: 13, fontWeight: "700", fontVariant: ["tabular-nums"] },
  track: { height: 5, borderRadius: 3, overflow: "hidden", backgroundColor: uiColors.track, marginBottom: 6 },
  fill: { height: "100%", backgroundColor: freshGreen.indicator },
  status: { gap: 4 },
  big: { color: uiColors.ink, fontSize: 30, lineHeight: 37, fontWeight: "800", fontVariant: ["tabular-nums"] },
  history: { gap: 4, borderTopWidth: 1, borderTopColor: uiColors.line, paddingTop: 12 },
  record: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 52 }
});
