import type { WaterDay } from "@cal-ai/shared";
import { Droplet, Undo2 } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ApiClientError, type CalAiApiClient } from "../api";
import { requestKeys } from "../flow/diary";
import { BottomSheet } from "./BottomSheet";
import { Field, Notice, OutlineButton, PrimaryButton, ui, uiColors } from "./ui";

const WATER = "#5B9BB8";

export function WaterCard({ api, profileId, date, water, onChange }: {
  readonly api: Pick<CalAiApiClient, "logWater" | "deleteWater">;
  readonly profileId: string;
  readonly date: string;
  readonly water: WaterDay;
  readonly onChange: (water: WaterDay, date: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [entering, setEntering] = useState(false);
  const [amount, setAmount] = useState("");
  const [keys] = useState(() => requestKeys("water"));
  const percent = Math.min(100, Math.round(water.totalMl / water.goalMl * 100));
  const validAmount = /^\d+$/.test(amount.trim()) && +amount >= 10 && +amount <= 2000;

  async function run(action: () => Promise<WaterDay>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onChange(await action(), date);
      setEntering(false);
      setAmount("");
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "물 기록을 저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  }

  /** The last record is part of the content: once this glass shows in the total, the same amount is a new glass. */
  function add(ml: number): Promise<void> {
    const glass = [date, ml, water.lastLogId];
    return run(async () => {
      const next = await api.logWater(profileId, date, ml, keys.for(glass));
      keys.saved(glass);
      return next;
    });
  }

  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Droplet size={18} color={WATER} />
        <Text style={styles.title} accessibilityRole="header">물</Text>
        <Text style={styles.amount}><Text style={styles.total}>{water.totalMl.toLocaleString()}</Text> / {water.goalMl.toLocaleString()}ml</Text>
      </View>
      <View style={styles.track} accessible accessibilityRole="progressbar" accessibilityLabel="물 섭취 진행률" accessibilityValue={{ min: 0, max: 100, now: percent }}>
        <View style={[styles.fill, { width: `${percent}%` }]} />
      </View>
      <View style={ui.row}>
        {[200, 500].map((ml) => (
          <OutlineButton key={ml} grow label={`+${ml}ml`} disabled={busy} accessibilityLabel={`물 ${ml}밀리리터 추가`} onPress={() => void add(ml)} />
        ))}
        <OutlineButton grow label="직접 입력" disabled={busy} onPress={() => { setError(undefined); setEntering(true); }} />
        {water.lastLogId ? (
          <OutlineButton muted icon={Undo2} label="취소" accessibilityLabel="마지막 물 기록 취소" disabled={busy} onPress={() => void run(() => api.deleteWater(profileId, water.lastLogId!))} />
        ) : null}
      </View>
      {error && !entering ? <Notice tone="error" text={error} /> : null}
      <BottomSheet visible={entering} title="마신 물 입력" onClose={() => setEntering(false)}>
        <Field label="마신 양" unit="ml" keyboard="number-pad" maxLength={4} value={amount} onChange={setAmount} placeholder="예: 350" autoFocus />
        {amount && !validAmount ? <Text style={ui.caption}>10~2,000ml 사이로 입력해 주세요.</Text> : null}
        {error ? <Notice tone="error" text={error} /> : null}
        <PrimaryButton label="추가" busy={busy} disabled={!validAmount} onPress={() => void add(+amount)} />
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10, paddingVertical: 16, borderTopWidth: 1, borderTopColor: uiColors.line },
  heading: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, color: uiColors.ink, fontSize: 15, lineHeight: 20, fontWeight: "800" },
  amount: { color: uiColors.muted, fontSize: 12, fontVariant: ["tabular-nums"] },
  total: { color: uiColors.ink, fontSize: 16, fontWeight: "800" },
  track: { height: 5, borderRadius: 3, overflow: "hidden", backgroundColor: uiColors.track },
  fill: { height: "100%", backgroundColor: WATER }
});
