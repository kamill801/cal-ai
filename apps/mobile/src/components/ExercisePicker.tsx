import type { BodyPart, CatalogExercise, CustomExerciseInput } from "@cal-ai/shared";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react-native";
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from "react-native";
import { ApiClientError } from "../api";
import { bodyPartLabel, bodyPartOptions, equipmentLabel, equipmentTypeOptions, findExercises, measureOptions } from "../flow/exerciseLabels";
import { freshGreen, spacing } from "../theme";
import type { ExerciseLibrary } from "../training/useExerciseLibrary";
import { BottomSheet } from "./BottomSheet";
import { Choices, confirmAction, Field, Notice, OutlineButton, PrimaryButton, TextButton, ui, uiColors } from "./ui";

type Filter = BodyPart | "custom" | "all";
const filters: readonly { value: Filter; label: string }[] = [{ value: "all", label: "전체" }, ...bodyPartOptions.filter(({ value }) => value !== "other"), { value: "custom", label: "내 운동" }];

export function ExercisePicker({ visible, title, library, usedIds, initialPart, onPick, onClose }: {
  readonly visible: boolean;
  readonly title: string;
  readonly library: ExerciseLibrary;
  /** Exercises already in the list, which cannot be picked twice. */
  readonly usedIds: readonly (string | undefined)[];
  readonly initialPart?: BodyPart;
  readonly onPick: (exercise: CatalogExercise) => void;
  readonly onClose: () => void;
}) {
  return (
    <BottomSheet visible={visible} title={title} onClose={onClose} scroll={false}>
      <PickerContent library={library} usedIds={usedIds} initialPart={initialPart} onPick={onPick} />
    </BottomSheet>
  );
}

function PickerContent({ library, usedIds, initialPart, onPick }: {
  readonly library: ExerciseLibrary; readonly usedIds: readonly (string | undefined)[]; readonly initialPart?: BodyPart; readonly onPick: (exercise: CatalogExercise) => void;
}) {
  const { height } = useWindowDimensions();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(initialPart && initialPart !== "other" ? initialPart : "all");
  const [open, setOpen] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const found = useMemo(() => findExercises(library.exercises ?? [], query, filter === "all" ? undefined : filter), [library.exercises, query, filter]);

  async function remove(exercise: CatalogExercise): Promise<void> {
    setError(undefined);
    try {
      await library.remove(exercise.id);
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "운동을 삭제하지 못했어요.");
    }
  }

  if (creating) {
    return (
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        <CustomExerciseForm initialName={query.trim()} initialPart={filter === "all" || filter === "custom" ? undefined : filter} onCancel={() => setCreating(false)} onSubmit={async (input) => onPick(await library.add(input))} />
      </ScrollView>
    );
  }
  return (
    <View style={[styles.body, { height: height * 0.72 }]}>
      <View style={styles.search}><Field label="운동 찾기" value={query} onChange={setQuery} placeholder="예: 스쿼트" maxLength={40} /></View>
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.filters}>
          {filters.map((option) => (
            <TouchableOpacity key={option.value} style={[ui.choice, filter === option.value && ui.choiceSelected]} onPress={() => setFilter(option.value)} accessibilityRole="radio" accessibilityState={{ checked: filter === option.value }}>
              <Text style={[ui.choiceText, filter === option.value && ui.choiceTextSelected]}>{option.label}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>
      {error || library.error ? <View style={styles.search}><Notice tone="error" text={error ?? library.error ?? ""} onRetry={error ? undefined : library.reload} /></View> : null}
      {!library.exercises && !library.error ? <ActivityIndicator color={freshGreen.indicator} /> : null}
      <FlatList style={ui.column} data={found} keyExtractor={(item) => item.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={styles.list} initialNumToRender={14}
        ListEmptyComponent={library.exercises ? <Text style={[ui.body, styles.empty]}>찾는 운동이 없어요. 직접 만들어서 쓸 수 있어요.</Text> : null}
        ListFooterComponent={library.exercises ? <OutlineButton icon={Plus} label="내 운동 만들기" onPress={() => setCreating(true)} /> : null}
        renderItem={({ item }) => {
          const used = usedIds.includes(item.id);
          const expanded = open === item.id;
          return (
            <View style={styles.row}>
              <View style={styles.rowMain}>
                <TouchableOpacity style={styles.copy} disabled={used} onPress={() => { Keyboard.dismiss(); onPick(item); }} accessibilityRole="button" accessibilityState={{ disabled: used }} accessibilityLabel={`${item.name} 선택`}>
                  <Text style={[ui.strong, used && { color: uiColors.weak }]}>{item.name}</Text>
                  <Text style={ui.caption}>{bodyPartLabel(item.bodyPart)} · {equipmentLabel(item.equipment)}{used ? " · 이미 들어 있어요" : ""}</Text>
                </TouchableOpacity>
                {item.cues.length ? (
                  <TouchableOpacity style={ui.iconButton} onPress={() => setOpen(expanded ? undefined : item.id)} accessibilityRole="button" accessibilityLabel={`${item.name} 자세 설명`} accessibilityState={{ expanded }}>
                    {expanded ? <ChevronUp size={19} color={uiColors.muted} /> : <ChevronDown size={19} color={uiColors.muted} />}
                  </TouchableOpacity>
                ) : null}
                {item.custom && !used ? (
                  <TouchableOpacity style={ui.iconButton} accessibilityRole="button" accessibilityLabel={`${item.name} 삭제`} onPress={() => confirmAction("내 운동을 삭제할까요?", "이미 만든 루틴과 지난 기록은 그대로 남아요.", "삭제", () => void remove(item))}>
                    <Trash2 size={17} color={uiColors.weak} />
                  </TouchableOpacity>
                ) : null}
              </View>
              {expanded ? item.cues.map((cue) => <Text key={cue} style={ui.caption}>• {cue}</Text>) : null}
            </View>
          );
        }} />
    </View>
  );
}

function CustomExerciseForm({ initialName, initialPart, onCancel, onSubmit }: {
  readonly initialName: string; readonly initialPart?: BodyPart; readonly onCancel: () => void; readonly onSubmit: (input: CustomExerciseInput) => Promise<void>;
}) {
  const [input, setInput] = useState<CustomExerciseInput>({ name: initialName, bodyPart: initialPart ?? "chest", equipment: "dumbbells", measure: initialPart === "cardio" ? "minutes" : "reps" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(): Promise<void> {
    if (busy) return;
    Keyboard.dismiss();
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit({ ...input, name: input.name.trim() });
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "운동을 만들지 못했어요. 다시 시도해 주세요.");
      setBusy(false);
    }
  }

  return (
    <>
      <Field label="운동 이름" value={input.name} onChange={(name) => setInput({ ...input, name })} maxLength={40} placeholder="예: 와이드 스쿼트" />
      <Choices label="부위" options={bodyPartOptions} value={input.bodyPart} onChange={(bodyPart) => setInput({ ...input, bodyPart, measure: bodyPart === "cardio" ? "minutes" : input.measure === "minutes" ? "reps" : input.measure })} />
      <Choices label="장비" options={equipmentTypeOptions} value={input.equipment} onChange={(equipment) => setInput({ ...input, equipment })} />
      <Choices label="기록 방법" options={measureOptions} value={input.measure} onChange={(measure) => setInput({ ...input, measure })} />
      {error ? <Notice tone="error" text={error} /> : null}
      <PrimaryButton label="만들고 추가" busy={busy} disabled={!input.name.trim()} onPress={() => void submit()} />
      <TextButton label="목록으로 돌아가기" disabled={busy} onPress={onCancel} />
    </>
  );
}

const styles = StyleSheet.create({
  body: { flexShrink: 1, gap: spacing.md },
  search: { paddingHorizontal: spacing.lg },
  filters: { gap: spacing.sm, paddingHorizontal: spacing.lg },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  empty: { paddingVertical: spacing.lg },
  row: { borderBottomWidth: 1, borderBottomColor: uiColors.line, paddingVertical: 6 },
  rowMain: { flexDirection: "row", alignItems: "center" },
  copy: { flex: 1, minWidth: 0, minHeight: 48, justifyContent: "center", gap: 2 },
  form: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.lg }
});
