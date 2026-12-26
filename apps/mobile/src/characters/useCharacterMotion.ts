import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing } from "react-native";

/**
 * idle: breathes, blinks and looks around. listening: looks down at what is being typed.
 * thinking: looks up while an answer is on its way. talking: bobs along while it arrives.
 * workout: does squats. happy: hops, then goes on as idle.
 */
export type CharacterMood = "idle" | "listening" | "thinking" | "talking" | "workout" | "happy";

const between = (low: number, high: number) => low + Math.random() * (high - low);
const either = <T,>(...options: readonly T[]) => options[Math.floor(Math.random() * options.length)];

/** Values are 0 at rest, except `lid`, which is 1 with the eyes open. */
function restingValues() {
  const value = (start = 0) => new Animated.Value(start);
  return { stretch: value(), tilt: value(), lift: value(), hop: value(), gazeX: value(), gazeY: value(), lid: value(1) };
}

export type CharacterMotion = ReturnType<typeof restingValues>;

const to = (value: Animated.Value, toValue: number, duration: number, easing = Easing.inOut(Easing.quad)) =>
  Animated.timing(value, { toValue, duration, easing, useNativeDriver: true, isInteraction: false });
const { delay, parallel, sequence } = Animated;

function blink({ lid }: CharacterMotion) {
  const once = () => [to(lid, 0.13, 75), delay(55), to(lid, 1, 130)];
  // Opens first: a change of mood can cut a blink off halfway.
  return sequence([to(lid, 1, 100), delay(between(1300, 3800)), ...once(), ...(Math.random() < 0.3 ? [delay(90), ...once()] : [])]);
}

function breathe({ stretch }: CharacterMotion) {
  return sequence([to(stretch, 0.6, 1300), to(stretch, -0.1, 1400)]);
}

function wiggle({ tilt }: CharacterMotion) {
  return sequence([to(tilt, -0.9, 170), to(tilt, 0.9, 260), to(tilt, -0.6, 230), to(tilt, 0, 190)]);
}

function look({ gazeX, gazeY, tilt }: CharacterMotion, x: number, y: number, lean = x * 0.4, duration = 190) {
  return parallel([to(gazeX, x, duration), to(gazeY, y, duration), to(tilt, lean, duration * 2)]);
}

/** Repeating movements of each mood. They are built anew every round, so no two rounds look alike. */
const movements: Record<CharacterMood, readonly ((motion: CharacterMotion) => Animated.CompositeAnimation)[]> = {
  idle: [blink, breathe, (motion) => sequence([
    look(motion, 0, 0), delay(between(1100, 3000)),
    ...(Math.random() < 0.25 ? [wiggle(motion)] : [look(motion, either(-1, 1) * between(0.7, 1), either(0, 0, -0.7, 0.5)), delay(between(600, 1500))])
  ])],
  listening: [blink, breathe, (motion) => sequence([
    look(motion, either(-0.35, 0, 0.35), 0.95), delay(between(700, 1600))
  ])],
  thinking: [blink, breathe, (motion) => sequence([
    look(motion, -0.85, -0.95, -0.9, 420), delay(between(350, 800)), look(motion, 0.85, -0.95, 0.9, 420), delay(between(350, 800))
  ])],
  talking: [blink, (motion) => {
    const size = between(0.5, 1.15);
    return sequence([to(motion.stretch, size, 125), to(motion.stretch, -0.55 * size, 125), to(motion.stretch, 0, 90), delay(either(0, 0, 0, 170))]);
  }, (motion) => sequence([look(motion, between(-0.35, 0.35), between(-0.15, 0.15), between(-0.55, 0.55), 260), delay(between(150, 500))])],
  workout: [blink, (motion) => sequence([
    look(motion, 0, 0), to(motion.stretch, -2, 420), delay(130), to(motion.stretch, 0.9, 230, Easing.out(Easing.quad)), to(motion.stretch, 0, 200), delay(520)
  ])],
  happy: []
};

function hop({ lift, hop: squash }: CharacterMotion, height: number) {
  return sequence([
    to(squash, -1.4, 110),
    parallel([to(lift, height, 190, Easing.out(Easing.quad)), to(squash, 1.1, 190)]),
    parallel([to(lift, 0, 180, Easing.in(Easing.quad)), to(squash, 0.4, 180)]),
    to(squash, -1.1, 80), to(squash, 0, 150)
  ]);
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let current = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (current) setReduced(value); }, () => undefined);
    const changed = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => { current = false; changed.remove(); };
  }, []);
  return reduced;
}

/** Moves the character while it is on screen, and holds it still when the phone asks for less motion. */
export function useCharacterMotion(mood: CharacterMood, { still = false, cheers = 0 }: { readonly still?: boolean; readonly cheers?: number }): CharacterMotion {
  const [motion] = useState(restingValues);
  const quiet = useReducedMotion() || still;
  const cheered = useRef(cheers);

  useEffect(() => {
    if (quiet) return;
    const stops = movements[mood === "happy" ? "idle" : mood].map((movement) => {
      let current: Animated.CompositeAnimation;
      const round = () => {
        current = movement(motion);
        current.start(({ finished }) => { if (finished) round(); });
      };
      round();
      // The whole movement, because one that is only pausing would otherwise go on under the next mood.
      return () => current.stop();
    });
    return () => { for (const stop of stops) stop(); };
  }, [motion, mood, quiet]);

  useEffect(() => {
    const cheering = mood === "happy" || cheers !== cheered.current;
    cheered.current = cheers;
    if (cheering && !quiet) sequence([hop(motion, 1), hop(motion, 0.6)]).start();
  }, [motion, mood, cheers, quiet]);

  useEffect(() => {
    if (!quiet) return;
    for (const [name, value] of Object.entries(motion)) { value.stopAnimation(); value.setValue(name === "lid" ? 1 : 0); }
  }, [motion, quiet]);

  return motion;
}
