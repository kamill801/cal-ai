import type { MealEstimate, WeeklyCoachReport } from "@cal-ai/shared";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { CalAiApiClient } from "../api";
import { Segments, ui, uiColors } from "../components/ui";
import type { FlowError, RequestStatus } from "../flow/scanToSaveFlow";
import { ChatPanel } from "./ChatPanel";
import { WeeklyCoachScreen } from "./WeeklyCoachScreen";

const TAB_HEIGHT = 61;
const tabs = [{ value: "chat", label: "AI 대화" }, { value: "week", label: "이번 주 요약" }] as const;

export function CoachScreen({ api, profileId, today, visible, aiConsented, onAiConsent, report, status, error, onRetry, onMealSaved, onEditMeal }: {
  readonly api: CalAiApiClient;
  readonly profileId: string;
  readonly today: string;
  readonly visible: boolean;
  readonly aiConsented: boolean;
  readonly onAiConsent: (accepted: boolean) => Promise<void>;
  readonly report?: WeeklyCoachReport;
  readonly status: RequestStatus;
  readonly error?: FlowError;
  readonly onRetry: () => void;
  readonly onMealSaved: () => void;
  readonly onEditMeal: (estimate: MealEstimate, chatReplyId: string) => void;
}) {
  const [tab, setTab] = useState<"chat" | "week">("chat");
  return (
    <View style={ui.screen}>
      <View style={styles.tabs}><Segments label="코치 화면" options={tabs} value={tab} onChange={setTab} /></View>
      <View style={[ui.column, tab !== "chat" && styles.hidden]}>
        <ChatPanel api={api} profileId={profileId} today={today} visible={visible && tab === "chat"} topInset={TAB_HEIGHT} aiConsented={aiConsented} onAiConsent={onAiConsent} onMealSaved={onMealSaved} onEditMeal={onEditMeal} />
      </View>
      {tab === "week" ? <WeeklyCoachScreen report={report} status={status} error={error} onRetry={onRetry} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { height: TAB_HEIGHT, justifyContent: "center", paddingHorizontal: 22, borderBottomWidth: 1, borderBottomColor: uiColors.line },
  hidden: { display: "none" }
});
