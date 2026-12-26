import { Dumbbell, MessageCircle, TrendingUp, Utensils, type LucideIcon } from "lucide-react-native";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { colors, freshGreen, spacing, typography } from "../theme";

export type MainTab = "chat" | "today" | "training" | "progress";

const tabs: readonly { readonly id: MainTab; readonly label: string; readonly icon: LucideIcon }[] = [
  { id: "chat", label: "말차", icon: MessageCircle },
  { id: "today", label: "식단", icon: Utensils },
  { id: "training", label: "운동", icon: Dumbbell },
  { id: "progress", label: "변화", icon: TrendingUp }
];

export function AppBottomNav({ activeTab, onSelect }: { readonly activeTab: MainTab; readonly onSelect: (tab: MainTab) => void }) {
  return (
    <View style={[styles.bar, styles.quietBar]}>
      {tabs.map((tab) => <TabButton key={tab.id} tab={tab} active={activeTab === tab.id} onPress={() => onSelect(tab.id)} />)}
    </View>
  );
}

function TabButton({ tab, active, onPress }: { readonly tab: (typeof tabs)[number]; readonly active: boolean; readonly onPress: () => void }) {
  const Icon = tab.icon;
  return (
    <TouchableOpacity style={styles.tab} activeOpacity={0.78} onPress={onPress} accessibilityRole="tab" accessibilityLabel={`${tab.label} 탭`} accessibilityHint={`${tab.label} 화면으로 이동합니다`} accessibilityState={{ selected: active }}>
      <View style={styles.tabIcon}><Icon color={active ? freshGreen.indicator : colors.muted} size={20} strokeWidth={active ? 2.5 : 2} /></View>
      <Text style={[styles.tabLabel, active && styles.tabTextActive]}>{tab.label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  bar: { width: "100%", alignItems: "center", flexDirection: "row", borderTopColor: colors.hairline, borderTopWidth: 1, backgroundColor: colors.surface, paddingHorizontal: spacing.xs, paddingBottom: spacing.sm, paddingTop: spacing.xs, overflow: "hidden" },
  quietBar: { borderTopColor: "#e2e8e7" },
  tab: { flex: 1, minWidth: 0, minHeight: 54, alignItems: "center", justifyContent: "center", gap: 2 },
  tabIcon: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  tabLabel: { color: colors.muted, ...typography.caption },
  tabTextActive: { color: freshGreen.ink }
});
