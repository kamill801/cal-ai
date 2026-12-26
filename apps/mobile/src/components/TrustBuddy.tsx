import { View } from "react-native";
import { useCharacter } from "../characters/CharacterProvider";
import { CharacterView } from "../characters/CharacterView";
import type { CharacterMood } from "../characters/useCharacterMotion";

export type TrustBuddyPose = "welcome" | "meal" | "analysis" | "workout" | "progress" | "coach" | "celebrate";

const poses: Record<TrustBuddyPose, { readonly mood: CharacterMood; readonly label: string }> = {
  welcome: { mood: "happy", label: "첫 기록을 반갑게 맞이하는 말차" },
  meal: { mood: "idle", label: "식사 기록을 응원하는 말차" },
  analysis: { mood: "thinking", label: "식사를 살펴보는 말차" },
  workout: { mood: "workout", label: "운동을 응원하는 말차" },
  progress: { mood: "idle", label: "기록의 변화를 살펴보는 말차" },
  coach: { mood: "idle", label: "다음 행동을 함께 정리하는 말차" },
  celebrate: { mood: "happy", label: "기록 저장을 축하하는 말차" }
};

/** The character the user chose, acting out what this screen is about. */
export function TrustBuddy({ size = 82, pose = "meal", still }: { readonly size?: number; readonly pose?: TrustBuddyPose; readonly still?: boolean }) {
  const { character } = useCharacter();
  const { mood, label } = poses[pose];
  return (
    <View style={{ width: size, height: size, flexShrink: 0 }} accessible accessibilityRole="image" accessibilityLabel={label}>
      {character ? <CharacterView character={character} size={size} mood={mood} still={still} /> : null}
    </View>
  );
}
