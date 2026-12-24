import { ExternalLink } from "lucide-react-native";
import { useState } from "react";
import { Linking, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { freshGreen, spacing } from "../theme";
import { BottomSheet } from "./BottomSheet";
import { Notice, TextButton, ui } from "./ui";

type Source = { readonly label: string; readonly url: string };
type Method = { readonly title: string; readonly body: string; readonly sources: readonly Source[] };

/** How the app gets its health numbers. Keep in step with services/api/app/services/targets.py. */
export const calculationMethods: readonly Method[] = [
  {
    title: "하루에 쓰는 에너지",
    body: "키, 체중, 나이, 성별을 Mifflin-St Jeor 식에 넣어 가만히 있을 때 쓰는 에너지를 추정해요. 여기에 활동량에 따라 1.2~1.9를 곱해요. 이 배수는 널리 쓰는 어림값이라 실제로 쓰는 에너지와 다를 수 있어요.",
    sources: [
      { label: "Mifflin 외, 미국임상영양학회지 (1990)", url: "https://pubmed.ncbi.nlm.nih.gov/2305711/" },
      { label: "FAO·WHO·UNU, 사람의 에너지 필요량", url: "https://www.fao.org/4/y5686e/y5686e07.htm" }
    ]
  },
  {
    title: "감량·증량 칼로리",
    body: "추정한 에너지에서 감량은 400kcal를 빼고, 체지방 줄이고 근육 늘리기는 150kcal를 빼고, 증량은 250kcal를 더해요. 미국 국립보건원 지침의 감량 폭(하루 500~1,000kcal)보다 완만하게 정한 값이에요. 추천 목표는 1,200kcal보다 낮게 정하지 않아요. 체질량지수(체중 kg ÷ 키 m의 제곱)가 18.5보다 낮은 저체중이면 감량을 골라도 칼로리를 줄이지 않고 지금 체중을 유지하는 값을 추천해요.",
    sources: [
      { label: "미국 국립보건원, 과체중·비만 관리 실무 지침 (2000)", url: "https://www.nhlbi.nih.gov/files/docs/guidelines/prctgd_c.pdf" },
      { label: "미국 국립보건원, 체질량지수 분류", url: "https://www.nhlbi.nih.gov/health/educational/lose_wt/BMI/bmicalc.htm" }
    ]
  },
  {
    title: "단백질·지방·탄수화물",
    body: "단백질은 체중 1kg당 1.6g, 주 3회 이상 운동하면 1.8g으로 잡고 전체 칼로리의 35%를 넘지 않게 해요. 근력 운동을 하는 사람을 기준으로 해서 한국인 영양소 섭취기준의 단백질 비율(10~20%)보다 높을 수 있어요. 지방은 약 27%, 나머지는 탄수화물이에요. 콩팥 질환이 있다면 단백질 목표를 의료진과 먼저 상의해 주세요.",
    sources: [
      { label: "Morton 외, 영국스포츠의학회지 (2018)", url: "https://pubmed.ncbi.nlm.nih.gov/28698222/" },
      { label: "보건복지부, 2025 한국인 영양소 섭취기준", url: "https://www.mohw.go.kr/board.es?mid=a10503010100&bid=0027&act=view&list_no=1488441&tag=&nPage=1" }
    ]
  },
  {
    title: "운동량",
    body: "세계보건기구는 성인에게 일주일에 중간 강도 유산소 운동 150~300분과, 2일 이상의 근력 운동을 권해요. 1회 최대 무게는 Epley 식(무게 × (1 + 횟수 ÷ 30))으로 계산한 추정치예요. 실제로 최대 무게를 들어 보라는 뜻이 아니에요.",
    sources: [{ label: "세계보건기구 유럽, 신체활동 안내", url: "https://www.who.int/europe/news-room/fact-sheets/item/physical-activity" }]
  },
  {
    title: "물과 공복 시간",
    body: "물 목표 2,000ml는 처음에 넣어 둔 값이고 의학적 권장량이 아니에요. 공복 시간은 기록을 돕는 기능이며 단식을 권하는 것이 아니에요.",
    sources: []
  },
  {
    title: "사진과 AI가 추정한 영양값",
    body: "음식 사진이나 글로 OpenAI의 AI가 추정한 값이에요. 조리법과 먹은 양에 따라 달라져요. 저장하기 전에 확인하고 고칠 수 있어요.",
    sources: []
  }
];

/** A link that opens the methods and sources behind the numbers on this screen. */
export function CalculationSources() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  return (
    <>
      <TextButton label="계산 방법과 출처 보기" onPress={() => { setError(false); setOpen(true); }} />
      <BottomSheet visible={open} title="계산 방법과 출처" onClose={() => setOpen(false)}>
        <Text style={ui.body}>말차의 숫자는 건강한 성인을 위한 어림값이에요. 진단이나 치료를 대신하지 않아요. 질환이 있거나 임신·수유 중이라면 의료진과 먼저 상의해 주세요.</Text>
        {error ? <Notice tone="error" text="출처 페이지를 열지 못했어요." /> : null}
        {calculationMethods.map((method) => (
          <View key={method.title} style={styles.method}>
            <Text style={ui.strong} accessibilityRole="header">{method.title}</Text>
            <Text style={ui.body}>{method.body}</Text>
            {method.sources.map((source) => (
              <TouchableOpacity key={source.url} style={styles.source} onPress={() => { void Linking.openURL(source.url).catch(() => setError(true)); }} accessibilityRole="link" accessibilityLabel={`출처: ${source.label}`}>
                <ExternalLink size={15} color={freshGreen.ink} />
                <Text style={styles.sourceText}>{source.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        ))}
      </BottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  method: { gap: spacing.xs, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: "#E2E8E7" },
  source: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  sourceText: { flex: 1, color: freshGreen.ink, fontSize: 13, lineHeight: 18, fontWeight: "700", textDecorationLine: "underline" }
});
