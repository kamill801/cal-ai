import { ChevronDown } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from "react-native";
import { useCharacter } from "../characters/CharacterProvider";
import { CharacterView } from "../characters/CharacterView";
import type { CharacterMood } from "../characters/useCharacterMotion";
import { colors, freshGreen } from "../theme";
import { CharacterPicker } from "./CharacterPicker";
import { uiColors } from "./ui";

/** Who you are talking to: it reacts to the conversation, and a tap changes the character. */
export function ChatCharacter({ mood, cheers, visible }: { readonly mood: CharacterMood; readonly cheers: number; readonly visible: boolean }) {
  const { character } = useCharacter();
  const [picking, setPicking] = useState(false);
  // On a short phone the keyboard already takes half the screen, so leave more of it to the messages.
  const face = useWindowDimensions().height < 740 ? 60 : 92;
  return (
    <View style={styles.header}>
      <TouchableOpacity style={styles.button} activeOpacity={0.8} onPress={() => setPicking(true)} accessibilityRole="button" accessibilityLabel={`대화 상대 ${character?.name ?? "말차"}`} accessibilityHint="캐릭터를 바꿀 수 있어요">
        <View style={[styles.face, { width: face, height: face, borderRadius: face / 2 }]}>
          {character ? <CharacterView character={character} size={face * 0.9} mood={mood} cheers={cheers} still={!visible || picking} /> : null}
        </View>
        <View style={styles.pill}>
          <Text style={styles.name} numberOfLines={1}>{character?.name ?? " "}</Text>
          <ChevronDown size={13} color={uiColors.muted} strokeWidth={2.6} />
        </View>
      </TouchableOpacity>
      <CharacterPicker visible={visible && picking} onClose={() => setPicking(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: "center", paddingTop: 10, paddingBottom: 6 },
  button: { alignItems: "center" },
  face: { alignItems: "center", justifyContent: "center", backgroundColor: freshGreen.tint },
  pill: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: -11, borderWidth: 1, borderColor: uiColors.line, borderRadius: 13, backgroundColor: colors.surface, paddingLeft: 12, paddingRight: 8, minHeight: 26 },
  name: { color: uiColors.ink, fontSize: 13, lineHeight: 18, fontWeight: "700" }
});
