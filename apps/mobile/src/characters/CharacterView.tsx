import { Animated, Image, StyleSheet, View } from "react-native";
import type { Character } from "./characters";
import type { EyeArt } from "./eyes";
import { useCharacterMotion, type CharacterMood, type CharacterMotion } from "./useCharacterMotion";

/** Where the feet stand in the square artwork (see scripts/export-characters.cjs). */
const GROUND = 452 / 512;
const EYE_COLOR = "#26241F";

/** One living character. Decorative on its own; whoever shows it gives it a label. */
export function CharacterView({ character, size, mood = "idle", still, cheers }: {
  readonly character: Character;
  readonly size: number;
  readonly mood?: CharacterMood;
  /** Set while it is mounted but out of sight. */
  readonly still?: boolean;
  /** Raise this number to make it hop once. */
  readonly cheers?: number;
}) {
  const motion = useCharacterMotion(mood, { still, cheers });
  const stretch = Animated.add(motion.stretch, motion.hop);
  return (
    <View style={{ width: size, height: size }} accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden pointerEvents="none">
      <Animated.View style={[StyleSheet.absoluteFill, {
        opacity: motion.lift.interpolate({ inputRange: [0, 1], outputRange: [1, 0.55] }),
        transformOrigin: ["50%", size * GROUND, 0],
        transform: [{ scale: motion.lift.interpolate({ inputRange: [0, 1], outputRange: [1, 0.8] }) }]
      }]}>
        <Image source={require("../../assets/characters/shadow.png")} style={{ width: size, height: size }} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, {
        transformOrigin: ["50%", size * GROUND, 0],
        transform: [
          { translateY: motion.lift.interpolate({ inputRange: [0, 1], outputRange: [0, -size * 0.13] }) },
          { rotate: motion.tilt.interpolate({ inputRange: [-1, 1], outputRange: ["-7deg", "7deg"] }) },
          { scaleX: stretch.interpolate({ inputRange: [-3, 3], outputRange: [1.15, 0.85] }) },
          { scaleY: stretch.interpolate({ inputRange: [-3, 3], outputRange: [0.8, 1.2] }) }
        ]
      }]}>
        <Image source={character.body} style={{ width: size, height: size }} />
        {character.eyes.map((eye, index) => <Eye key={index} eye={eye} size={size} motion={motion} />)}
      </Animated.View>
    </View>
  );
}

/** Drawn rather than part of the picture, so it can blink and look around. */
function Eye({ eye, size, motion }: { readonly eye: EyeArt; readonly size: number; readonly motion: CharacterMotion }) {
  const height = eye.ry * 2 * size;
  const shine = eye.shineR * 2 * size;
  return (
    <Animated.View style={{
      position: "absolute", width: height, height, left: eye.x * size - height / 2, top: eye.y * size - height / 2,
      transform: [
        { translateX: motion.gazeX.interpolate({ inputRange: [-1, 1], outputRange: [-size * 0.06, size * 0.06] }) },
        { translateY: motion.gazeY.interpolate({ inputRange: [-1, 1], outputRange: [-size * 0.045, size * 0.045] }) },
        { rotate: `${eye.tilt}rad` },
        { scaleY: motion.lid }
      ]
    }}>
      <View style={{ width: height, height, borderRadius: height / 2, backgroundColor: EYE_COLOR, transform: [{ scaleX: eye.rx / eye.ry }] }} />
      <View style={{ position: "absolute", width: shine, height: shine, borderRadius: shine / 2, backgroundColor: "#FAFAFA", left: height / 2 + (eye.shineX - eye.x) * size - shine / 2, top: height / 2 + (eye.shineY - eye.y) * size - shine / 2 }} />
    </Animated.View>
  );
}
