import { useState } from "react";
import { Linking, Text, View } from "react-native";
import { ApiClientError, getApiBaseUrl } from "../api";
import { spacing } from "../theme";
import { Notice, OutlineButton, PrimaryButton, TextButton, ui } from "./ui";

/** Asked once, before the first photo analysis, AI chat or text estimate. One agreement covers all three. */
export function AiConsent({ onAccept, onDecline }: { readonly onAccept: () => Promise<void>; readonly onDecline?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function accept(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onAccept();
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.userMessage : "동의를 저장하지 못했어요. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: spacing.md }}>
      <Text style={ui.sectionTitle} accessibilityRole="header">AI 기능을 쓰기 전에 한 번만 확인해 주세요</Text>
      <Text style={ui.body}>사진 분석, AI 대화, 글로 계산은 Anthropic의 AI(Claude)가 처리해요. 이 기능을 쓸 때만 아래 내용을 Anthropic에 보내요.</Text>
      <Text style={ui.body}>• 사진 분석: 고른 음식 사진과 식사 종류{"\n"}• 글로 계산: 직접 쓴 식사 설명과 식사 종류{"\n"}• AI 대화: 직접 쓴 글과 최근 대화, 내 기록의 요약(나이·성별·키·체중·목표·활동량, 식사·물·공복 시간, 수면·에너지·근육통, 운동 경력·장비·기록·계획)</Text>
      <Text style={ui.body}>이름과 이메일은 보내지 않아요. 사진과 글에 얼굴이나 연락처, 다른 사람의 정보는 담지 말아 주세요.</Text>
      <Text style={ui.body}>동의하지 않아도 직접 입력과 다른 기록 기능은 그대로 쓸 수 있어요. 동의한 뒤에는 다시 묻지 않고, 코치 화면의 AI 설정에서 언제든 끌 수 있어요.</Text>
      {error ? <Notice tone="error" text={error} /> : null}
      <PrimaryButton label="동의하고 계속" busy={busy} onPress={() => void accept()} />
      {onDecline ? <OutlineButton muted label="동의하지 않고 돌아가기" disabled={busy} onPress={onDecline} /> : null}
      <TextButton label="개인정보처리방침 보기" onPress={() => void Linking.openURL(`${getApiBaseUrl()}/privacy`).catch(() => setError("개인정보처리방침을 열지 못했어요."))} />
    </View>
  );
}
