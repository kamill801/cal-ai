import type { CatalogExercise, ExerciseMeasure, RoutineExerciseInput, RoutineInput, WorkoutExercise } from "@cal-ai/shared";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react-native";
import { useState } from "react";
import { Keyboard, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { ApiClientError } from "../api";
import { ExercisePicker } from "../components/ExercisePicker";
import { confirmAction, Field, FormScroll, Notice, OutlineButton, PrimaryButton, ScreenHeader, ui, uiColors } from "../components/ui";
import { amountLimits, exerciseMeasure, maxSessionExercises, measureUnits, moveItem, parseGoal, routineExerciseFor } from "../flow/workoutLog";
import type { ExerciseLibrary } from "../training/useExerciseLibrary";

interface Row {
  readonly key: string;
  readonly id?: string;
  readonly catalogId: string;
  readonly name: string;
  readonly measure: ExerciseMeasure;
  readonly side: string;
  readonly sets: string;
  readonly reps: string;
  readonly rest: string;
  readonly note: string;
}

export function RoutineEditorScreen({ heading, initialTitle, initialExercises, library, onSave, onDelete, onClose }: {
  readonly heading: string;
  readonly initialTitle: string;
  readonly initialExercises: readonly WorkoutExercise[];
  readonly library: ExerciseLibrary;
  readonly onSave: (input: RoutineInput) => Promise<void>;
  readonly onDelete?: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [rows, setRows] = useState<readonly Row[]>(() => initialExercises.map((exercise) => rowFor(exercise.id, exercise.name, {
    id: exercise.id, catalogId: exercise.catalogId ?? "", sets: exercise.sets, reps: exercise.reps, restSeconds: exercise.restSeconds, note: exercise.note
  })));
  const [picking, setPicking] = useState(false);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inputs = rows.map(inputFor);
  const invalid = rows.filter((_, index) => !inputs[index]);

  function update(next: readonly Row[]): void {
    setChanged(true);
    setRows(next);
  }

  function edit(key: string, patch: Partial<Row>): void {
    update(rows.map((row) => row.key === key ? { ...row, ...patch } : row));
  }

  function add(exercise: CatalogExercise): void {
    setPicking(false);
    update([...rows, rowFor(`new-${exercise.id}`, exercise.name, routineExerciseFor(exercise))]);
  }

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    Keyboard.dismiss();
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "저장하지 못했어요. 다시 시도해 주세요.");
      setBusy(false);
    }
  }

  return (
    <View style={ui.screen}>
      <ScreenHeader title={heading} onBack={() => changed ? confirmAction("저장하지 않고 나갈까요?", "바꾼 내용이 사라져요.", "나가기", onClose) : onClose()} />
      <FormScroll>
        <Field label="이름" value={title} onChange={(value) => { setChanged(true); setTitle(value); }} maxLength={40} placeholder="예: 가슴과 삼두" disabled={busy} />
        {rows.map((row, index) => (
          <View key={row.key} style={styles.row}>
            <View style={styles.rowHeader}>
              <Text style={[ui.strong, ui.column]}>{index + 1}. {row.name}</Text>
              <TouchableOpacity style={[ui.iconButton, !index && ui.disabled]} disabled={!index || busy} onPress={() => update(moveItem(rows, index, index - 1))} accessibilityRole="button" accessibilityLabel={`${row.name} 위로 옮기기`}><ArrowUp size={18} color={uiColors.muted} /></TouchableOpacity>
              <TouchableOpacity style={[ui.iconButton, index === rows.length - 1 && ui.disabled]} disabled={index === rows.length - 1 || busy} onPress={() => update(moveItem(rows, index, index + 1))} accessibilityRole="button" accessibilityLabel={`${row.name} 아래로 옮기기`}><ArrowDown size={18} color={uiColors.muted} /></TouchableOpacity>
              <TouchableOpacity style={ui.iconButton} disabled={busy} onPress={() => update(rows.filter((item) => item.key !== row.key))} accessibilityRole="button" accessibilityLabel={`${row.name} 빼기`}><Trash2 size={17} color={uiColors.weak} /></TouchableOpacity>
            </View>
            <View style={ui.row}>
              <View style={ui.column}><Field label="세트" keyboard="number-pad" maxLength={2} value={row.sets} onChange={(sets) => edit(row.key, { sets })} disabled={busy} /></View>
              <View style={styles.wide}><Field label={row.side ? "한쪽 목표" : "목표"} unit={measureUnits[row.measure]} keyboard="numbers-and-punctuation" maxLength={7} value={row.reps} onChange={(reps) => edit(row.key, { reps })} disabled={busy} /></View>
              <View style={styles.wide}><Field label="휴식" unit="초" keyboard="number-pad" maxLength={3} value={row.rest} onChange={(rest) => edit(row.key, { rest })} disabled={busy} /></View>
            </View>
            {!inputs[index] ? <Text style={ui.caption}>{row.catalogId ? `세트는 1~10, 목표는 10 또는 8-12처럼 ${amountLimits[row.measure]}${measureUnits[row.measure]}까지, 휴식은 0~600초로 입력해 주세요.` : "지금은 쓰지 않는 운동이에요. 빼고 목록에서 다시 골라 주세요."}</Text> : null}
            <Field label="메모 (선택)" value={row.note} onChange={(note) => edit(row.key, { note })} maxLength={200} placeholder="예: 벤치 2번 구멍" disabled={busy} />
          </View>
        ))}
        {!rows.length ? <Text style={ui.body}>운동을 추가해서 순서대로 구성해 보세요.</Text> : null}
        {rows.length < maxSessionExercises ? <OutlineButton icon={Plus} label="운동 추가" disabled={busy} onPress={() => { Keyboard.dismiss(); setPicking(true); }} /> : <Text style={ui.caption}>운동은 {maxSessionExercises}개까지 넣을 수 있어요.</Text>}
        {error ? <Notice tone="error" text={error} /> : null}
        <PrimaryButton label="저장" busy={busy} disabled={!title.trim() || !rows.length || invalid.length > 0} onPress={() => void run(() => onSave({ title: title.trim(), exercises: inputs.filter((item) => item !== undefined) }))} />
        {onDelete ? <OutlineButton muted label="루틴 삭제" disabled={busy} onPress={() => confirmAction("루틴을 삭제할까요?", "지난 운동 기록은 그대로 남아요.", "삭제", () => void run(onDelete))} /> : null}
      </FormScroll>
      <ExercisePicker visible={picking} title="운동 추가" library={library} usedIds={rows.map((row) => row.catalogId)} onPick={add} onClose={() => setPicking(false)} />
    </View>
  );
}

function rowFor(key: string, name: string, input: RoutineExerciseInput): Row {
  const side = input.reps.includes("/측") ? "/측" : "";
  return {
    key, id: input.id, catalogId: input.catalogId, name, side, measure: exerciseMeasure(input),
    sets: String(input.sets), reps: input.reps.replace(/[^\d-]/g, ""), rest: String(input.restSeconds), note: input.note ?? ""
  };
}

function inputFor(row: Row): RoutineExerciseInput | undefined {
  const goal = parseGoal(row.reps, row.measure);
  if (!row.catalogId || !goal) return undefined;
  if (!/^\d+$/.test(row.sets.trim()) || +row.sets < 1 || +row.sets > 10 || !/^\d+$/.test(row.rest.trim()) || +row.rest > 600) return undefined;
  return { id: row.id, catalogId: row.catalogId, sets: +row.sets, reps: `${goal}${measureUnits[row.measure]}${row.side}`, restSeconds: +row.rest, note: row.note.trim() || undefined };
}

const styles = StyleSheet.create({
  row: { gap: 8, paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: uiColors.line },
  rowHeader: { flexDirection: "row", alignItems: "center" },
  wide: { flex: 1.5, minWidth: 0 }
});
