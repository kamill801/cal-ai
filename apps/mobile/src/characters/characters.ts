import type { ImageSourcePropType } from "react-native";
import { eyes, type EyeArt } from "./eyes";

export type CharacterId = keyof typeof eyes;

export interface Character {
  readonly id: CharacterId;
  readonly name: string;
  readonly body: ImageSourcePropType;
  readonly eyes: readonly [EyeArt, EyeArt];
}

/** The square is the app icon and what everyone starts with. */
export const DEFAULT_CHARACTER: CharacterId = "square";

export const characters: readonly Character[] = [
  { id: "square", name: "네모", body: require("../../assets/characters/square.png"), eyes: eyes.square },
  { id: "round", name: "동글이", body: require("../../assets/characters/round.png"), eyes: eyes.round },
  { id: "cloud", name: "구름이", body: require("../../assets/characters/cloud.png"), eyes: eyes.cloud },
  { id: "bean", name: "콩이", body: require("../../assets/characters/bean.png"), eyes: eyes.bean }
];

export function characterById(id: CharacterId): Character {
  return characters.find((character) => character.id === id) ?? characters[0];
}

/** Anything unknown, such as a value from another version, becomes the default. */
export function parseCharacterId(value: string | null | undefined): CharacterId {
  return characters.find((character) => character.id === value)?.id ?? DEFAULT_CHARACTER;
}
