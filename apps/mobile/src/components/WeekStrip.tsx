import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { dayTitle, shiftDate, weekOf } from "../flow/diary";
import { colors, freshGreen } from "../theme";
import { uiColors } from "./ui";

const weekdays = ["월", "화", "수", "목", "금", "토", "일"];

export function WeekStrip({ date, today, loggedDays, onSelect }: {
  readonly date: string;
  readonly today: string;
  readonly loggedDays: readonly string[];
  readonly onSelect: (date: string) => void;
}) {
  const days = weekOf(date);
  const nextWeek = shiftDate(date, 7);
  const isLatestWeek = days[6] >= today;
  return (
    <View style={styles.row}>
      <TouchableOpacity style={styles.arrow} onPress={() => onSelect(shiftDate(date, -7))} accessibilityRole="button" accessibilityLabel="지난주 보기">
        <ChevronLeft size={18} color={uiColors.muted} />
      </TouchableOpacity>
      {days.map((day, index) => {
        const selected = day === date;
        const future = day > today;
        const logged = loggedDays.includes(day);
        return (
          <TouchableOpacity key={day} style={[styles.day, selected && styles.daySelected]} disabled={future} onPress={() => onSelect(day)}
            accessibilityRole="button" accessibilityState={{ selected, disabled: future }} accessibilityLabel={`${dayTitle(day, today)} ${weekdays[index]}요일${logged ? ", 식사 기록 있음" : ""}`}>
            <Text style={[styles.weekday, future && styles.future]}>{weekdays[index]}</Text>
            <Text style={[styles.number, selected && styles.numberSelected, future && styles.future]}>{Number(day.slice(8))}</Text>
            <View style={[styles.dot, logged && styles.dotLogged]} />
          </TouchableOpacity>
        );
      })}
      <TouchableOpacity style={styles.arrow} disabled={isLatestWeek} onPress={() => onSelect(nextWeek > today ? today : nextWeek)} accessibilityRole="button" accessibilityLabel="다음 주 보기" accessibilityState={{ disabled: isLatestWeek }}>
        <ChevronRight size={18} color={isLatestWeek ? uiColors.outline : uiColors.muted} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", paddingVertical: 8, marginHorizontal: -8, borderBottomWidth: 1, borderBottomColor: uiColors.line },
  arrow: { width: 28, minHeight: 52, alignItems: "center", justifyContent: "center" },
  day: { flex: 1, minHeight: 54, alignItems: "center", justifyContent: "center", gap: 2, borderRadius: 8 },
  daySelected: { backgroundColor: freshGreen.tint },
  weekday: { color: uiColors.weak, fontSize: 11, lineHeight: 14, fontWeight: "600" },
  number: { color: colors.ink, fontSize: 15, lineHeight: 19, fontWeight: "700", fontVariant: ["tabular-nums"] },
  numberSelected: { color: freshGreen.ink, fontWeight: "800" },
  future: { color: uiColors.outline },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: "transparent" },
  dotLogged: { backgroundColor: freshGreen.indicator }
});
