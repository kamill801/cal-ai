import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { characterById, DEFAULT_CHARACTER, parseCharacterId, type Character, type CharacterId } from "./characters";

/** Kept on the phone rather than in the account, so the login screen shows it too. */
const CHARACTER_KEY = "cal-ai/character";

interface CharacterChoice {
  /** Absent for the moment it takes to read the saved choice, so the wrong character never flashes up. */
  readonly character?: Character;
  readonly choose: (id: CharacterId) => void;
}

const CharacterContext = createContext<CharacterChoice>({ character: characterById(DEFAULT_CHARACTER), choose: () => undefined });

export function CharacterProvider({ children }: { readonly children: ReactNode }) {
  const [id, setId] = useState<CharacterId>();
  useEffect(() => {
    const use = (saved: string | null) => setId((current) => current ?? parseCharacterId(saved));
    AsyncStorage.getItem(CHARACTER_KEY).then(use, () => use(null));
  }, []);
  const choose = useCallback((next: CharacterId) => {
    setId(next);
    // If this write fails the choice still holds until the app is closed.
    void AsyncStorage.setItem(CHARACTER_KEY, next).catch(() => undefined);
  }, []);
  const value = useMemo(() => ({ character: id && characterById(id), choose }), [id, choose]);
  return <CharacterContext.Provider value={value}>{children}</CharacterContext.Provider>;
}

export function useCharacter(): CharacterChoice {
  return useContext(CharacterContext);
}
