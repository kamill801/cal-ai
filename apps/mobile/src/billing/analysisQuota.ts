// Free plan: limited photo analyses per Korean day (server decides the limit and the count).
export function dailyAnalysisUsageTitle(limit: number, used: number): string {
  const remaining = Math.max(0, limit - used);
  return remaining > 0 ? `오늘 무료 사진 분석 ${remaining}회 남았어요` : "오늘 무료 사진 분석을 모두 썼어요";
}
