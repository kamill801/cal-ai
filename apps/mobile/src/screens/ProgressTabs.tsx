import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Segments, ui, uiColors } from "../components/ui";

const tabs = [{ value: "progress", label: "내 변화" }, { value: "week", label: "이번 주 요약" }] as const;

export function ProgressTabs({ progress, week }: { readonly progress: ReactNode; readonly week: ReactNode }) {
  const [tab, setTab] = useState<(typeof tabs)[number]["value"]>("progress");
  return (
    <View style={ui.screen}>
      <View style={styles.tabs}><Segments label="변화 화면" options={tabs} value={tab} onChange={setTab} /></View>
      {tab === "progress" ? progress : week}
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { minHeight: 61, justifyContent: "center", paddingHorizontal: 22, borderBottomWidth: 1, borderBottomColor: uiColors.line }
});
