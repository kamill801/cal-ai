import { X } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Keyboard, Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaProvider, useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, freshGreen, radii, spacing, typography } from "../theme";

/** A sheet from the bottom of the screen that stays above the keyboard. */
export function BottomSheet({ visible, onClose, title, eyebrow, children, scroll = true, closeDisabled = false }: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly eyebrow?: string;
  readonly children: ReactNode;
  /** Off when the content brings its own list. */
  readonly scroll?: boolean;
  readonly closeDisabled?: boolean;
}) {
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={() => { if (!closeDisabled) onClose(); }}>
      <SafeAreaProvider>
        <SheetFrame>
          <View style={styles.header}>
            <View style={styles.headerCopy}>
              {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
              <Text accessibilityRole="header" style={styles.title}>{title}</Text>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="닫기" disabled={closeDisabled} onPress={onClose} style={styles.close}>
              <X size={20} color={colors.ink} />
            </TouchableOpacity>
          </View>
          {scroll ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>{children}</ScrollView> : children}
        </SheetFrame>
      </SafeAreaProvider>
    </Modal>
  );
}

function SheetFrame({ children }: { readonly children: ReactNode }) {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  const [keyboardTop, setKeyboardTop] = useState<number | undefined>();

  useEffect(() => {
    if (Platform.OS !== "android" && Platform.OS !== "ios") return;
    // iOS: lift the sheet with the keyboard animation instead of after it.
    const [showEvent, hideEvent] = Platform.OS === "ios" ? ["keyboardWillShow", "keyboardWillHide"] as const : ["keyboardDidShow", "keyboardDidHide"] as const;
    const show = Keyboard.addListener(showEvent, ({ endCoordinates }) => setKeyboardTop(endCoordinates.screenY));
    // A hidden Android keyboard still reports a screenY that excludes the system bars.
    const hide = Keyboard.addListener(hideEvent, () => setKeyboardTop(undefined));
    setKeyboardTop(Keyboard.metrics()?.screenY);
    return () => { show.remove(); hide.remove(); };
  }, []);

  const keyboardHeight = keyboardTop == null ? 0 : Math.max(0, frame.y + frame.height - keyboardTop);
  return (
    <View style={[styles.overlay, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[styles.position, { paddingBottom: keyboardHeight }]}>
        {/* The sheet's own surface fills the home-indicator area, so no strip of the page shows under it. */}
        <View style={[styles.sheet, { paddingBottom: Math.max(0, insets.bottom - keyboardHeight) }]} accessibilityViewIsModal>{children}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(22, 33, 26, 0.45)" },
  position: { flex: 1, justifyContent: "flex-end", alignItems: "center" },
  sheet: { backgroundColor: colors.surface, width: "100%", maxWidth: 520, maxHeight: "90%", borderTopLeftRadius: radii.control, borderTopRightRadius: radii.control, overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingLeft: spacing.lg, paddingRight: spacing.sm, paddingTop: spacing.md, paddingBottom: spacing.xs },
  headerCopy: { flex: 1, minWidth: 0, gap: 2 },
  eyebrow: { color: freshGreen.ink, ...typography.caption },
  title: { color: colors.ink, ...typography.sectionTitle },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.xl, gap: spacing.md }
});
