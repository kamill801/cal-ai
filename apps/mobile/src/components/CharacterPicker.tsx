import { Check } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { characters, type CharacterId } from "../characters/characters";
import { useCharacter } from "../characters/CharacterProvider";
import { CharacterView } from "../characters/CharacterView";
import { colors, freshGreen } from "../theme";
import { BottomSheet } from "./BottomSheet";
import { PrimaryButton, ui, uiColors } from "./ui";

/** A tap applies the character everywhere at once, so there is nothing to save. */
export function CharacterPicker({ visible, onClose }: { readonly visible: boolean; readonly onClose: () => void }) {
  const { character: chosen, choose } = useCharacter();
  const [cheers, setCheers] = useState<{ readonly id?: CharacterId; readonly count: number }>({ count: 0 });
  return (
    <BottomSheet visible={visible} title="함께할 캐릭터를 골라 주세요" onClose={onClose}>
      <View style={styles.grid} accessibilityRole="radiogroup" accessibilityLabel="캐릭터">
        {characters.map((character) => {
          const selected = character.id === chosen?.id;
          return (
            <TouchableOpacity key={character.id} style={[styles.tile, selected && styles.selected]} activeOpacity={0.8}
              onPress={() => { choose(character.id); setCheers(({ count }) => ({ id: character.id, count: count + 1 })); }}
              accessibilityRole="radio" accessibilityLabel={character.name} accessibilityState={{ checked: selected }}>
              <CharacterView character={character} size={96} cheers={cheers.id === character.id ? cheers.count : 0} />
              <View style={styles.name}>
                {selected ? <Check size={15} color={freshGreen.ink} strokeWidth={3} /> : null}
                <Text style={[ui.strong, selected && styles.selectedName]}>{character.name}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
      <PrimaryButton label="완료" onPress={onClose} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: { flexGrow: 1, flexBasis: "45%", alignItems: "center", gap: 6, borderWidth: 2, borderColor: uiColors.line, borderRadius: 16, backgroundColor: colors.surface, paddingTop: 12, paddingBottom: 14 },
  selected: { borderColor: freshGreen.fill, backgroundColor: freshGreen.tint },
  name: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 22 },
  selectedName: { color: freshGreen.ink }
});
