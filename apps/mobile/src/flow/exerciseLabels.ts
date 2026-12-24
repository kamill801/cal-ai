import type { BodyPart, CatalogExercise, ExerciseEquipment, ExerciseMeasure } from "@cal-ai/shared";

export const bodyPartOptions = [
  { value: "chest", label: "가슴" }, { value: "back", label: "등" }, { value: "shoulders", label: "어깨" },
  { value: "arms", label: "팔" }, { value: "legs", label: "하체" }, { value: "glutes", label: "엉덩이" },
  { value: "core", label: "코어" }, { value: "cardio", label: "유산소" }, { value: "other", label: "기타" }
] as const satisfies readonly { value: BodyPart; label: string }[];

export const equipmentTypeOptions = [
  { value: "gym", label: "바벨" }, { value: "dumbbells", label: "덤벨" }, { value: "machine", label: "머신" }, { value: "cable", label: "케이블" },
  { value: "kettlebell", label: "케틀벨" }, { value: "bodyweight", label: "맨몸" }, { value: "other", label: "기타" }
] as const satisfies readonly { value: ExerciseEquipment; label: string }[];

export const measureOptions = [
  { value: "reps", label: "횟수" }, { value: "seconds", label: "버티는 시간" }, { value: "minutes", label: "유산소 시간" }
] as const satisfies readonly { value: ExerciseMeasure; label: string }[];

export function bodyPartLabel(value?: BodyPart): string {
  return bodyPartOptions.find((option) => option.value === value)?.label ?? "기타";
}

export function equipmentLabel(value: ExerciseEquipment): string {
  return equipmentTypeOptions.find((option) => option.value === value)?.label ?? "기타";
}

/** Other everyday names, keyed by a word in the listed name. Written without spaces, in lower case. */
const otherNames: Readonly<Record<string, readonly string[]>> = {
  "달리기": ["러닝", "런닝", "조깅", "뛰기", "러닝머신", "런닝머신", "트레드밀"],
  "트레드밀": ["러닝머신", "런닝머신", "인클라인걷기"],
  "걷기": ["산책", "워킹"],
  "자전거": ["사이클", "싸이클", "스피닝"],
  "일립티컬": ["엘립티컬", "크로스트레이너"],
  "천국의계단": ["스텝밀", "계단오르기"],
  "푸시업": ["팔굽혀펴기", "푸쉬업"],
  "풀업": ["턱걸이", "친업"],
  "크런치": ["윗몸일으키기", "싯업"],
  "레터럴레이즈": ["사이드레이즈", "사레레"],
  "오버헤드프레스": ["밀리터리프레스", "ohp"],
  "프레스다운": ["푸시다운", "푸쉬다운"],
  "루마니안": ["rdl"],
  "쓰러스트": ["힙스러스트", "힙쓰러스트"],
  "맨몸스쿼트": ["에어스쿼트"],
  "트라이셉스": ["삼두"],
  "바벨컬": ["이두"],
  "덤벨컬": ["이두"],
  "해머컬": ["이두"],
  "케이블컬": ["이두"],
  "프리처컬": ["이두"]
};

const searchKey = (text: string) => text.replace(/\s/g, "").toLowerCase();

function matchesName(name: string, wanted: string): boolean {
  const key = searchKey(name);
  return key.includes(wanted) || Object.entries(otherNames).some(([word, names]) => key.includes(word) && names.some((other) => other.includes(wanted)));
}

/** Matches with or without spaces, since "랫 풀다운" and "랫풀다운" are both common, and by everyday names such as "러닝". */
export function findExercises(exercises: readonly CatalogExercise[], query: string, bodyPart?: BodyPart | "custom"): CatalogExercise[] {
  const wanted = searchKey(query);
  return exercises.filter((exercise) => (
    (!wanted || matchesName(exercise.name, wanted))
    && (!bodyPart || (bodyPart === "custom" ? exercise.custom : exercise.bodyPart === bodyPart))
  ));
}
