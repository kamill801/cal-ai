import { useState } from "react";
import { Text, View } from "react-native";
import { ConsentCheckbox } from "../screens/PrivacyConsentScreen";
import { spacing } from "../theme";
import { Notice, PrimaryButton, ui } from "./ui";

/** Asked once before any typed text or record summary goes to OpenAI. Separate from the photo consent. */
export function AiTextConsent({ busy, error, onAccept }: { readonly busy: boolean; readonly error?: string; readonly onAccept: () => void }) {
  const [accepted, setAccepted] = useState(false);
  return (
    <View style={{ gap: spacing.md }}>
      <Text style={ui.sectionTitle} accessibilityRole="header">AI에 보내기 전에 확인해 주세요</Text>
      <Text style={ui.body}>직접 쓴 글은 OpenAI에 보내 답변과 영양 추정에 사용해요. AI 대화에서는 아래 기록도 함께 보내요.</Text>
      <Text style={ui.body}>• 나이, 성별, 키, 체중, 목표와 활동량{"\n"}• 식사와 영양 목표, 물, 공복 시간{"\n"}• 운동 경력과 쓸 수 있는 장비, 최근 운동과 운동 계획{"\n"}• 수면·에너지·근육통 기록{"\n"}• 최근 대화 내용</Text>
      <Text style={ui.body}>이름, 이메일, 사진은 보내지 않아요. 악용을 막기 위해 계정을 알아볼 수 없게 바꾼 값은 함께 보내요. OpenAI의 AI 모델 학습에는 공유하지 않아요. 연락처나 다른 사람의 정보는 쓰지 마세요.</Text>
      <Text style={ui.body}>동의하지 않아도 직접 입력과 다른 기록 기능은 그대로 쓸 수 있어요. 동의는 코치 화면에서 언제든 취소할 수 있어요.</Text>
      <ConsentCheckbox label="위 내용을 OpenAI에 보내 AI 답변과 영양 추정에 사용하는 데 동의합니다 (선택)" checked={accepted} disabled={busy} onChange={() => setAccepted((value) => !value)} />
      {error ? <Notice tone="error" text={error} /> : null}
      <PrimaryButton label="동의하고 시작" busy={busy} disabled={!accepted} onPress={onAccept} />
    </View>
  );
}
