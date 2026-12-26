import type { CoachDashboard } from "@cal-ai/shared";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { workoutStatusText } from "../flow/chat";
import { colors, freshGreen } from "../theme";
import { uiColors } from "./ui";

/** The day's numbers stay above the conversation, so they never have to be asked for. */
export function ChatSummary({ dashboard, onOpenDiet, onOpenTraining }: { readonly dashboard?: CoachDashboard; readonly onOpenDiet: () => void; readonly onOpenTraining: () => void }) {
  const nutrition = dashboard?.nutrition;
  const over = nutrition ? nutrition.consumed.caloriesKcal - nutrition.target.caloriesKcal : 0;
  return (
    <View style={styles.row}>
      <Cell label={over > 0 ? "목표보다 더" : "남은 칼로리"} value={nutrition ? `${(over > 0 ? over : nutrition.remaining.caloriesKcal).toLocaleString()}kcal` : "–"} hint="식단 화면을 열어요" onPress={onOpenDiet} strong />
      <Cell label="단백질" value={nutrition ? `${nutrition.consumed.proteinG}/${nutrition.target.proteinG}g` : "–"} hint="식단 화면을 열어요" onPress={onOpenDiet} />
      <Cell label="오늘 운동" value={dashboard ? workoutStatusText(dashboard.training.today) : "–"} hint="운동 화면을 열어요" onPress={onOpenTraining} />
    </View>
  );
}

function Cell({ label, value, hint, onPress, strong }: { readonly label: string; readonly value: string; readonly hint: string; readonly onPress: () => void; readonly strong?: boolean }) {
  return (
    <TouchableOpacity style={styles.cell} activeOpacity={0.7} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label} ${value}`} accessibilityHint={hint}>
      <Text style={styles.label} numberOfLines={1}>{label}</Text>
      <Text style={[styles.value, strong && styles.strong]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{value}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", width: "100%", maxWidth: 640, alignSelf: "center", gap: 8, paddingHorizontal: 14, paddingBottom: 10 },
  cell: { flex: 1, minWidth: 0, minHeight: 52, justifyContent: "center", borderWidth: 1, borderColor: uiColors.line, borderRadius: 10, backgroundColor: colors.surface, paddingHorizontal: 10, paddingVertical: 6 },
  label: { color: uiColors.muted, fontSize: 11, lineHeight: 15, fontWeight: "600" },
  value: { color: uiColors.ink, fontSize: 14, lineHeight: 20, fontWeight: "800", fontVariant: ["tabular-nums"] },
  strong: { color: freshGreen.ink }
});
