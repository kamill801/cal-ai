import { ActivityIndicator, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { dailyAnalysisUsageTitle } from "../billing/analysisQuota";
import type { ProPackage } from "../billing/purchases";
import { CoachCard } from "../components/CoachCard";
import { TrustBuddy } from "../components/TrustBuddy";
import { colors, radii, shadows, spacing, typography } from "../theme";

const PLAY_SUBSCRIPTIONS_URL = "https://play.google.com/store/account/subscriptions?package=com.trustfirstnutrition.app";

export function PlanScreen({
  onBack,
  onPurchase,
  onRestore,
  configured,
  entitled = false,
  periodEnd,
  packages = [],
  loading,
  busy = false,
  error,
  notice,
  statusMessage,
  dailyAnalysisLimit,
  dailyAnalysesUsed = 0
}: {
  readonly onBack: () => void;
  readonly onPurchase: (packageId: string) => void;
  readonly onRestore?: () => void;
  readonly configured: boolean;
  readonly entitled?: boolean;
  readonly periodEnd?: string;
  readonly packages?: readonly ProPackage[];
  readonly loading: boolean;
  readonly busy?: boolean;
  readonly error?: string;
  readonly notice?: string;
  readonly statusMessage?: string;
  readonly dailyAnalysisLimit?: number;
  readonly dailyAnalysesUsed?: number;
}) {
  const storeOpen = configured && packages.length > 0 && !entitled;
  const checkoutMessage = statusMessage ?? "현재 앱은 무료 베타 상태예요. 실제 결제 연결이 끝나기 전까지는 체크아웃을 시작하지 않아요.";
  const periodEndLabel = formatPeriodEnd(periodEnd);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <TouchableOpacity style={styles.backButton} onPress={onBack} activeOpacity={0.84} accessibilityRole="button" accessibilityLabel="이전 화면으로 돌아가기">
        <Text style={styles.backText}>← 돌아가기</Text>
      </TouchableOpacity>

      <View style={styles.hero}>
        <View style={styles.heroTop}>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{entitled ? "Pro" : "무료 베타"}</Text>
          </View>
          <TrustBuddy size={64} pose="coach" />
        </View>
        <Text style={styles.title}>말차는 지금 무료로 다듬는 중이에요</Text>
        <Text style={styles.subtitle}>식사 분석, 운동 계획, 주간 코칭을 먼저 안정적으로 만들고 있어요. 결제 화면은 준비된 뒤에만 열어둘게요.</Text>
      </View>

      <CoachCard title="현재 포함된 베타 기능" eyebrow="오늘 바로 사용">
        <View style={styles.featureList}>
          <PlanFeature title="사진 기반 식사 분석" description="칼로리와 매크로 범위를 근거와 함께 보여줘요." />
          <PlanFeature title="기록 기반 코칭" description="식사, 체중, 운동, 회복 기록을 함께 보고 다음 행동을 좁혀요." />
          <PlanFeature title="운동 계획과 완료 기록" description="현재 프로필에 맞춘 루틴을 만들고 세트 완료를 남길 수 있어요." />
        </View>
      </CoachCard>

      <CoachCard title="나중에 Pro로 옮겨갈 수 있는 것" eyebrow="준비 중" tone="leaf">
        <View style={styles.featureList}>
          <PlanFeature title="더 깊은 주간 리포트" description="반복 패턴, 정체 구간, 회복 신호를 더 길게 추적해요." />
          <PlanFeature title="고급 진행 분석" description="사진, 체중, 수행 기록을 묶어 변화의 근거를 더 촘촘히 보여줘요." />
          <PlanFeature title="우선 개선 제안" description="기록이 적은 날에도 가장 영향 큰 한 가지를 먼저 골라줘요." />
        </View>
      </CoachCard>

      {!entitled && dailyAnalysisLimit !== undefined ? (
        <View style={styles.checkoutPanel} accessibilityLabel="오늘 무료 사진 분석 사용량">
          <Text style={styles.checkoutTitle}>{dailyAnalysisUsageTitle(dailyAnalysisLimit, dailyAnalysesUsed)}</Text>
          <Text style={styles.checkoutMessage}>
            무료로는 하루 {dailyAnalysisLimit}회까지 사진을 분석할 수 있고, 매일 0시에 다시 채워져요. Pro는 횟수 제한 없이 분석할 수 있어요.
          </Text>
        </View>
      ) : null}

      <View style={styles.checkoutPanel}>
        {entitled ? (
          <>
            <Text style={styles.checkoutTitle}>Pro를 이용하고 있어요</Text>
            <Text style={styles.checkoutMessage}>
              {periodEndLabel ? `현재 이용 기간은 ${periodEndLabel}까지예요. ` : ""}구독 변경과 해지는 Google Play 구독 메뉴에서 할 수 있어요.
            </Text>
            <TouchableOpacity style={styles.secondaryButton} onPress={() => void Linking.openURL(PLAY_SUBSCRIPTIONS_URL)} accessibilityRole="link">
              <Text style={styles.secondaryButtonText}>Google Play에서 구독 관리</Text>
            </TouchableOpacity>
          </>
        ) : storeOpen ? (
          <>
            <Text style={styles.checkoutTitle}>Pro 시작하기</Text>
            {packages.map((item) => (
              <TouchableOpacity
                key={item.id}
                style={[styles.checkoutButton, busy && styles.checkoutButtonDisabled]}
                onPress={() => onPurchase(item.id)}
                disabled={busy}
                activeOpacity={0.84}
                accessibilityRole="button"
                accessibilityLabel={`${item.title} ${item.priceLabel}, ${item.periodLabel}${item.trialLabel ? `, ${item.trialLabel}` : ""}`}
                accessibilityState={{ disabled: busy, busy }}
              >
                <Text style={styles.checkoutButtonText}>{item.title} · {item.priceLabel}</Text>
                <Text style={styles.packageCaption}>{item.trialLabel ? `${item.trialLabel} 후 ` : ""}{item.periodLabel}</Text>
              </TouchableOpacity>
            ))}
            <Text style={styles.disclosure}>
              결제는 Google Play 계정으로 진행돼요. 구독은 해지하기 전까지 표시된 주기마다 자동으로 갱신되고, Google Play 구독 메뉴에서 언제든 해지할 수 있어요. 해지해도 이미 결제한 기간이 끝날 때까지 Pro를 쓸 수 있어요.
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.checkoutTitle}>결제는 아직 닫혀 있어요</Text>
            <Text style={styles.checkoutMessage}>{checkoutMessage}</Text>
          </>
        )}
        {notice ? <Text style={styles.noticeText}>{notice}</Text> : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {loading || busy ? <ActivityIndicator color={colors.leaf} /> : null}
        {onRestore && !entitled ? (
          <TouchableOpacity onPress={onRestore} disabled={busy} accessibilityRole="button" style={styles.restoreButton}>
            <Text style={styles.restoreText}>구매 내역 복원</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </ScrollView>
  );
}

function formatPeriodEnd(value?: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일`;
}

function PlanFeature({ title, description }: { readonly title: string; readonly description: string }) {
  return (
    <View style={styles.featureRow}>
      <View style={styles.featureDot} />
      <View style={styles.featureCopy}>
        <Text style={styles.featureTitle}>{title}</Text>
        <Text style={styles.featureDescription}>{description}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.lg, padding: spacing.lg, paddingBottom: 112 },
  backButton: { alignSelf: "flex-start", borderRadius: radii.control, paddingVertical: spacing.sm },
  backText: { color: colors.leaf, ...typography.bodyStrong },
  hero: { gap: spacing.md, borderColor: colors.creamDeep, borderRadius: radii.card, borderWidth: 1, backgroundColor: colors.cream, padding: spacing.xl, ...shadows.card },
  heroTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md },
  badge: { alignSelf: "flex-start", borderRadius: radii.pill, backgroundColor: colors.leaf, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  badgeText: { color: colors.surface, ...typography.caption },
  title: { color: colors.ink, ...typography.heroTitle },
  subtitle: { color: colors.body, ...typography.body },
  featureList: { gap: spacing.md },
  featureRow: { flexDirection: "row", gap: spacing.md },
  featureDot: { marginTop: 7, width: 8, height: 8, borderRadius: radii.pill, backgroundColor: colors.leaf },
  featureCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  featureTitle: { color: colors.ink, ...typography.bodyStrong },
  featureDescription: { color: colors.body, ...typography.body },
  checkoutPanel: { gap: spacing.md, borderColor: colors.hairline, borderRadius: radii.card, borderWidth: 1, backgroundColor: colors.surface, padding: spacing.lg },
  checkoutTitle: { color: colors.ink, ...typography.sectionTitle },
  checkoutMessage: { color: colors.body, ...typography.body },
  errorText: { color: colors.danger, ...typography.caption },
  checkoutButton: { minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: radii.control, backgroundColor: colors.black, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  checkoutButtonDisabled: { backgroundColor: colors.mutedSoft },
  checkoutButtonText: { color: colors.surface, fontSize: 15, lineHeight: 20, fontWeight: "800" },
  packageCaption: { color: colors.surface, ...typography.caption },
  disclosure: { color: colors.muted, ...typography.caption },
  noticeText: { color: colors.leaf, ...typography.bodyStrong },
  secondaryButton: { minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: radii.control, borderWidth: 1, borderColor: colors.hairline, paddingHorizontal: spacing.lg },
  secondaryButtonText: { color: colors.ink, ...typography.bodyStrong },
  restoreButton: { alignSelf: "center", paddingVertical: spacing.sm },
  restoreText: { color: colors.leaf, ...typography.caption, textDecorationLine: "underline" }
});
