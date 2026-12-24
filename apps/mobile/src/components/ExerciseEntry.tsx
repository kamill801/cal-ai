import type { WorkoutEffort, WorkoutExercise } from "@cal-ai/shared";
import { ArrowLeftRight, Check, ChevronDown, ChevronUp, Minus, Plus, Trash2 } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { Text, TextInput, TouchableOpacity, View } from "react-native";
import { draftFromLog, effortOptions, exerciseMeasure, maxWorkoutSets, nextSetType, parseSetDraft, setLogText, setProblem, setTypeOptions, type SetDraft } from "../flow/workoutLog";
import { styles } from "../screens/TrainingScreen.styles";
import { colors, freshGreen } from "../theme";
import { Field } from "./ui";

export interface ExerciseActions {
  readonly onUpdate: (index: number, patch: Partial<SetDraft>) => void;
  readonly onCheck: (index: number) => void;
  readonly onSetCount: (add: boolean) => void;
  readonly onEffort: (effort: WorkoutEffort) => void;
  readonly onNote: (note: string) => void;
  readonly onRest: (seconds: number) => void;
  readonly onSwap: () => void;
  readonly onRemove: () => void;
}

export function ExerciseEntry({ exercise, cues, sets, expanded, effort, note, onExpand, actions }: {
  readonly exercise: WorkoutExercise;
  readonly cues?: readonly string[];
  readonly sets: readonly SetDraft[];
  readonly expanded: boolean;
  readonly effort?: WorkoutEffort;
  readonly note?: string;
  readonly onExpand: () => void;
  /** Absent before the workout starts. */
  readonly actions?: ExerciseActions;
}) {
  const measure = exerciseMeasure(exercise);
  const counted = measure === "reps";
  const last = exercise.lastPerformance;
  const count = sets.filter((item) => item.completed).length;
  const total = actions ? sets.length : exercise.sets;
  const target = [counted && exercise.recommendedLoadKg !== undefined ? `${exercise.recommendedLoadKg}kg` : undefined,
    counted && exercise.recommendedReps !== undefined ? `${exercise.recommendedReps}회` : exercise.reps].filter(Boolean).join(" × ");
  return (
    <View style={styles.exercise}>
      <TouchableOpacity onPress={onExpand} accessibilityRole="button" aria-expanded={expanded} style={[styles.exerciseHeader, expanded && styles.exerciseHeaderExpanded]}>
        <View style={styles.headerCopy}>
          <Text style={expanded ? styles.sectionTitle : styles.strong}>{exercise.name}</Text>
          {expanded || !actions ? <Text style={styles.caption}>{total}세트 · {target}</Text> : null}
        </View>
        {actions ? <Text style={count === total ? styles.eyebrow : styles.caption}>{count}/{total}</Text> : null}
        {expanded ? <ChevronUp size={19} color={colors.muted} /> : <ChevronDown size={19} color={colors.muted} />}
      </TouchableOpacity>
      {expanded ? (
        <View style={styles.exerciseBody}>
          {counted ? <Text style={styles.caption}>{exercise.targetRir === 0 ? "추가 반복 여유 없음" : `${exercise.targetRir}회 정도 더 할 수 있을 때 멈춰요`}</Text> : null}
          {exercise.recommendationReason ? <Text style={styles.caption}>{exercise.recommendationReason}</Text> : null}
          {exercise.note ? <Text style={styles.caption}>메모: {exercise.note}</Text> : null}
          {cues?.map((cue) => <Text key={cue} style={styles.cue}>• {cue}</Text>)}
          {last && !last.completedSets ? (
            <Text style={styles.previous}>지난번 · {[last.loadKg !== undefined ? `${last.loadKg}kg` : "", last.repsCompleted !== undefined ? `${last.repsCompleted}회` : "", `${last.setsCompleted}세트`].filter(Boolean).join(" · ")}</Text>
          ) : null}
          {actions ? <SetTable exercise={exercise} sets={sets} count={count} effort={effort} note={note ?? ""} actions={actions} /> : (
            <Text style={styles.caption}>{exercise.rationale}{exercise.restSeconds ? ` · 세트 사이 ${exercise.restSeconds}초 휴식` : ""}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

function SetTable({ exercise, sets, count, effort, note, actions }: {
  readonly exercise: WorkoutExercise; readonly sets: readonly SetDraft[]; readonly count: number; readonly effort?: WorkoutEffort; readonly note: string; readonly actions: ExerciseActions;
}) {
  const [showEffort, setShowEffort] = useState(false);
  const [showNote, setShowNote] = useState(Boolean(note));
  const measure = exerciseMeasure(exercise);
  const units = exercise.reps.includes("/측") ? { reps: "한쪽 횟수", seconds: "한쪽 초", minutes: "한쪽 분" } : { reps: "횟수", seconds: "시간(초)", minutes: "시간(분)" };
  const unit = units[measure];
  const nextSetIndex = sets.findIndex((item) => !item.completed);
  const selectedEffort = effortOptions.find((option) => option.key === effort)?.score;
  return (
    <>
      <View style={[styles.setRow, styles.tableHeader]}>
        <Text style={[styles.columnLabel, styles.setNumber]}>세트</Text>
        <Text style={[styles.columnLabel, styles.previousColumn]}>지난번</Text>
        {measure !== "seconds" ? <Text style={[styles.columnLabel, styles.inputColumn]}>{measure === "reps" ? "무게(kg)" : "거리(km)"}</Text> : null}
        <Text style={[styles.columnLabel, styles.inputColumn]}>{unit}</Text>
        <Text style={[styles.columnLabel, styles.checkColumn]}>완료</Text>
      </View>
      {sets.map((item, index) => {
        const previous = exercise.lastPerformance?.completedSets?.find((prior) => prior.setNumber === index + 1);
        const invalid = parseSetDraft(item, index, measure) === null;
        const type = setTypeOptions.find((option) => option.value === (item.type ?? "normal")) ?? setTypeOptions[0];
        const label = `${exercise.name} ${index + 1}세트`;
        return (
          <View key={index}>
            <View style={[styles.setRow, styles.setValues, index === nextSetIndex && styles.nextSetRow]}>
              <TouchableOpacity style={styles.setNumberButton} hitSlop={4} onPress={() => actions.onUpdate(index, { type: nextSetType(item.type) })} accessibilityRole="button" accessibilityLabel={`${label} ${type.label}`} accessibilityHint="누르면 웜업, 드롭세트, 실패 세트로 바뀌어요">
                <Text style={type.mark ? styles.setMark : styles.strong}>{type.mark || index + 1}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.previousColumn} disabled={!previous || item.completed} hitSlop={4} onPress={() => { if (previous) actions.onUpdate(index, draftFromLog(previous, measure)); }} accessibilityRole="button" accessibilityLabel={previous ? `${label} 지난번 ${setLogText(previous)}` : `${label} 지난 기록 없음`} accessibilityHint={previous ? "누르면 지난번 값을 채워요" : undefined}>
                <Text style={[styles.previous, styles.centered]}>{previous && setLogText(previous) || "—"}</Text>
              </TouchableOpacity>
              {measure === "reps" ? <View style={styles.inputColumn}><SetInput label={`${label} 무게(kg)`} completed={item.completed} decimal value={item.load} onChange={(load) => actions.onUpdate(index, { load })} /></View> : null}
              {measure === "minutes" ? <View style={styles.inputColumn}><SetInput label={`${label} 거리(km)`} completed={item.completed} decimal value={item.distance ?? ""} onChange={(distance) => actions.onUpdate(index, { distance })} /></View> : null}
              <View style={styles.inputColumn}><SetInput label={`${label} ${unit}`} completed={item.completed} value={item.amount} onChange={(amount) => actions.onUpdate(index, { amount })} /></View>
              <TouchableOpacity accessibilityRole="checkbox" accessibilityLabel={`${label} 완료`} aria-checked={item.completed} hitSlop={2} disabled={invalid && !item.completed} onPress={() => actions.onCheck(index)} style={[styles.checkButton, item.completed && styles.checkedButton, invalid && !item.completed && styles.disabled]}>
                {item.completed ? <Check size={18} strokeWidth={2.5} color={freshGreen.onFill} /> : null}
              </TouchableOpacity>
            </View>
            {invalid ? <Text style={styles.validation}>{setProblem(measure)}</Text> : null}
          </View>
        );
      })}
      <View style={styles.setActions}>
        <Action icon={<Plus size={16} color={freshGreen.ink} />} label="세트 추가" strong disabled={sets.length >= maxWorkoutSets} onPress={() => actions.onSetCount(true)} />
        {sets.length > 1 && !sets[sets.length - 1].completed ? <Action icon={<Minus size={14} color={colors.muted} />} label="마지막 세트 빼기" onPress={() => actions.onSetCount(false)} /> : null}
        {count > 0 ? <Action label={showEffort ? "체감 접기" : "종목 체감"} expanded={showEffort} onPress={() => setShowEffort((value) => !value)} /> : null}
        <Action label={showNote ? "메모 접기" : "메모"} expanded={showNote} onPress={() => setShowNote((value) => !value)} />
      </View>
      {showEffort && count > 0 ? (
        <EffortChoices selected={selectedEffort} onSelect={(score) => {
          const option = effortOptions.find((value) => value.score === score);
          if (option) actions.onEffort(option.key);
        }} />
      ) : null}
      {showNote ? <Field label={`${exercise.name} 메모`} value={note} onChange={actions.onNote} maxLength={300} placeholder="예: 다음엔 2.5kg 올려보기" /> : null}
      <View style={styles.setActions}>
        <View style={styles.restSetting}>
          <Text style={styles.caption}>휴식 {exercise.restSeconds}초</Text>
          <TouchableOpacity style={[styles.stepButton, exercise.restSeconds <= 0 && styles.disabled]} disabled={exercise.restSeconds <= 0} onPress={() => actions.onRest(Math.max(0, exercise.restSeconds - 15))} accessibilityRole="button" accessibilityLabel={`${exercise.name} 휴식 15초 줄이기`}><Minus size={15} color={colors.muted} /></TouchableOpacity>
          <TouchableOpacity style={[styles.stepButton, exercise.restSeconds >= 600 && styles.disabled]} disabled={exercise.restSeconds >= 600} onPress={() => actions.onRest(Math.min(600, exercise.restSeconds + 15))} accessibilityRole="button" accessibilityLabel={`${exercise.name} 휴식 15초 늘리기`}><Plus size={15} color={colors.muted} /></TouchableOpacity>
        </View>
        {count === 0 ? <Action icon={<ArrowLeftRight size={14} color={colors.muted} />} label="다른 운동으로" onPress={actions.onSwap} /> : null}
        {count === 0 ? <Action icon={<Trash2 size={14} color={colors.muted} />} label="빼기" accessibilityLabel={`${exercise.name} 오늘 운동에서 빼기`} onPress={actions.onRemove} /> : null}
      </View>
    </>
  );
}

function Action({ label, icon, strong, disabled, expanded, accessibilityLabel, onPress }: {
  readonly label: string; readonly icon?: ReactNode; readonly strong?: boolean; readonly disabled?: boolean; readonly expanded?: boolean; readonly accessibilityLabel?: string; readonly onPress: () => void;
}) {
  return (
    <TouchableOpacity style={[styles.textButton, disabled && styles.disabled]} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} aria-expanded={expanded} onPress={onPress}>
      {icon}<Text style={strong ? styles.eyebrow : styles.caption}>{label}</Text>
    </TouchableOpacity>
  );
}

export function EffortChoices({ selected, disabled, onSelect }: { readonly selected?: number; readonly disabled?: boolean; readonly onSelect: (value: number) => void }) {
  return (
    <View style={styles.effortRow} accessibilityRole="radiogroup" accessibilityLabel="체감 강도">
      {effortOptions.map((option) => (
        <TouchableOpacity key={option.key} disabled={disabled} accessibilityRole="radio" aria-checked={selected === option.score} onPress={() => onSelect(option.score)} style={[styles.effortButton, selected === option.score && styles.checkedButton]}>
          <Text style={[styles.strong, styles.effortLabel, selected === option.score && styles.primaryText]}>{option.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

export function SetInput({ label, value, onChange, decimal, disabled, completed }: { readonly label: string; readonly value: string; readonly onChange: (value: string) => void; readonly decimal?: boolean; readonly disabled?: boolean; readonly completed?: boolean }) {
  const [focused, setFocused] = useState(false);
  return <TextInput accessibilityLabel={label} value={value} editable={!disabled} onChangeText={onChange} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} inputMode={decimal ? "decimal" : "numeric"} selectTextOnFocus placeholder="—" placeholderTextColor={colors.muted} maxLength={decimal ? 8 : 3} style={[styles.setInput, completed && !focused && styles.completedInput, focused && styles.focusedInput]} />;
}
