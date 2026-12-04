import { useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity } from "react-native";
import { ConsentCheckbox } from "./PrivacyConsentScreen";
import { colors, spacing, typography } from "../theme";

export function MealPhotoConsentScreen({ busy, onAccept, onCancel }: {
  readonly busy: boolean;
  readonly onAccept: () => void;
  readonly onCancel: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  const disabled = busy || !accepted;
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text accessibilityRole="header" style={styles.title}>음식 사진을 보내기 전에</Text>
      <Text style={styles.body}>선택한 음식 사진과 식사 구분을 OpenAI에 보내 영양값을 분석해요. 현재 사진 분석 요청과 결과는 OpenAI의 AI 모델 개선·학습에도 공유돼요.</Text>
      <Text style={styles.body}>사람의 얼굴이나 신체, 이름·연락처, 의료 정보가 담긴 사진은 보내지 마세요. 음식만 보이는 사진을 선택해 주세요.</Text>
      <Text style={styles.body}>사진은 서비스의 비공개 저장소에 보관해요. OpenAI가 이미 받은 자료의 보관·삭제에는 해당 제공자의 정책이 적용되며, 앱에서 사진을 삭제해도 제공자 측 자료가 함께 삭제되는 것은 아니에요.</Text>
      <ConsentCheckbox label="이번 음식 사진과 분석 결과를 OpenAI의 분석 및 모델 개선·학습에 공유하는 데 동의합니다"
        checked={accepted} disabled={busy} onChange={() => setAccepted((value) => !value)} />
      <TouchableOpacity style={[styles.primary, disabled && styles.disabled]} disabled={disabled}
        accessibilityRole="button" accessibilityState={{ disabled, busy }} onPress={() => { if (!disabled) onAccept(); }}>
        {busy ? <ActivityIndicator color={colors.surface} /> : <Text style={styles.primaryText}>동의하고 사진 선택</Text>}
      </TouchableOpacity>
      <TouchableOpacity style={styles.cancel} disabled={busy} accessibilityRole="button"
        accessibilityState={{ disabled: busy }} onPress={onCancel}>
        <Text style={styles.cancelText}>사진 보내지 않고 돌아가기</Text>
      </TouchableOpacity>
      <Text style={styles.caption}>사진을 보내지 않아도 운동·체중 기록은 계속 이용할 수 있어요. 사진을 새로 선택할 때마다 동의를 확인해요.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, padding: spacing.xl, paddingBottom: 40, gap: spacing.lg, width: "100%", maxWidth: 560, alignSelf: "center" },
  title: { ...typography.screenTitle, color: colors.ink },
  body: { fontSize: 15, lineHeight: 23, color: colors.body },
  primary: { minHeight: 52, backgroundColor: colors.leaf, borderRadius: 14, alignItems: "center", justifyContent: "center", padding: spacing.md },
  primaryText: { color: colors.surface, fontSize: 16, fontWeight: "700" },
  disabled: { opacity: 0.45 },
  cancel: { minHeight: 48, alignItems: "center", justifyContent: "center" },
  cancelText: { fontSize: 15, color: colors.ink, textDecorationLine: "underline" },
  caption: { fontSize: 13, lineHeight: 20, color: colors.muted }
});
