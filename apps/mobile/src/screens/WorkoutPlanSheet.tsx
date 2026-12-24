import type { WorkoutPlanOptions } from "@cal-ai/shared";
import { useState } from "react";
import { Text } from "react-native";
import { BottomSheet } from "../components/BottomSheet";
import { Choices, PrimaryButton, ui } from "../components/ui";

const profileDefault = { value: "profile", label: "내 정보대로" } as const;
const dayOptions = [profileDefault, ...[1, 2, 3, 4, 5, 6].map((value) => ({ value: String(value), label: `주 ${value}일` }))];
const minuteOptions = [profileDefault, ...[30, 45, 60, 75, 90].map((value) => ({ value: String(value), label: `${value}분` }))];
const equipmentOptions = [profileDefault, { value: "gym", label: "헬스장" }, { value: "dumbbells", label: "덤벨" }, { value: "bodyweight", label: "맨몸" }] as const;
const splitOptions = [{ value: "full_body", label: "전신" }, { value: "upper_lower", label: "상체·하체" }, { value: "push_pull_legs", label: "밀기·당기기·하체" }] as const;

export function WorkoutPlanSheet({ visible, replacing, onClose, onSubmit }: {
  readonly visible: boolean;
  readonly replacing: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (options: WorkoutPlanOptions) => void;
}) {
  const [days, setDays] = useState<string>("profile");
  const [minutes, setMinutes] = useState<string>("profile");
  const [equipment, setEquipment] = useState<(typeof equipmentOptions)[number]["value"]>("profile");
  const [split, setSplit] = useState<NonNullable<WorkoutPlanOptions["split"]>>("full_body");
  return (
    <BottomSheet visible={visible} title="어떤 계획으로 만들까요?" onClose={onClose}>
      <Choices label="일주일에 운동할 날" options={dayOptions} value={days} onChange={setDays} />
      <Choices label="한 번에 운동할 시간" options={minuteOptions} value={minutes} onChange={setMinutes} />
      <Choices label="쓸 수 있는 장비" options={equipmentOptions} value={equipment} onChange={setEquipment} />
      <Choices label="나누는 방법" options={splitOptions} value={split} onChange={setSplit} />
      {replacing ? <Text style={ui.caption}>지금 계획은 새 계획으로 바뀌어요. 지난 운동 기록과 내 루틴은 그대로 남아요.</Text> : null}
      <PrimaryButton label={replacing ? "새 계획으로 바꾸기" : "계획 만들기"} onPress={() => onSubmit({
        daysPerWeek: days === "profile" ? undefined : +days,
        sessionMinutes: minutes === "profile" ? undefined : +minutes,
        equipment: equipment === "profile" ? undefined : equipment,
        split
      })} />
    </BottomSheet>
  );
}
