import { useCallback, useEffect, useRef } from "react";
import { Keyboard, Platform, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView, type View } from "react-native";

// The keyboard can appear after the initial focus scroll on edge-to-edge Android.
export function useAndroidKeyboardReveal() {
  const scrollRef = useRef<ScrollView>(null);
  const focusedSection = useRef<View | null>(null);
  const scrollY = useRef(0);

  const revealFocusedSection = useCallback(() => {
    if (Platform.OS !== "android" || !Keyboard.isVisible()) return;

    const scroll = scrollRef.current;
    const section = focusedSection.current;
    const viewport = scroll?.getNativeScrollRef();
    if (!scroll || !section || !viewport) return;

    viewport.measureInWindow((_x, viewportY, _width, viewportHeight) => {
      section.measureInWindow((_sectionX, sectionY, _sectionWidth, sectionHeight) => {
        if (focusedSection.current !== section || !Keyboard.isVisible()) return;

        const gap = 8;
        const top = sectionY - viewportY - gap;
        const bottom = sectionY + sectionHeight - viewportY - viewportHeight + gap;
        const delta = Math.min(top, Math.max(bottom, 0));
        if (Math.abs(delta) > 1) {
          scroll.scrollTo({ y: Math.max(0, scrollY.current + delta), animated: false });
        }
      });
    });
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = Keyboard.addListener("keyboardDidShow", revealFocusedSection);
    return () => subscription.remove();
  }, [revealFocusedSection]);

  function focusSection(section: View | null) {
    focusedSection.current = section;
    revealFocusedSection();
  }

  function onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    scrollY.current = nativeEvent.contentOffset.y;
  }

  const scrollProps = Platform.OS === "android"
    ? { ref: scrollRef, onLayout: revealFocusedSection, onScroll, scrollEventThrottle: 16 }
    : {};

  return { scrollProps, focusSection };
}
