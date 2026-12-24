import { ChevronLeft, type LucideIcon } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, type KeyboardTypeOptions } from "react-native";
import { colors, freshGreen, radii, spacing, typography } from "../theme";

export const uiColors = { line: "#E2E8E7", outline: "#CBD8D3", muted: "#556462", weak: "#657372", ink: "#182222", cool: "#EFF4F6", track: "#EAF0EE" } as const;

/** Header for a screen opened on top of a tab. */
export function ScreenHeader({ title, onBack, right }: { readonly title: string; readonly onBack: () => void; readonly right?: ReactNode }) {
  return (
    <View style={ui.screenHeader}>
      <TouchableOpacity style={ui.iconButton} onPress={onBack} accessibilityRole="button" accessibilityLabel="뒤로">
        <ChevronLeft size={24} color={uiColors.ink} />
      </TouchableOpacity>
      <Text style={ui.screenTitle} accessibilityRole="header" numberOfLines={1}>{title}</Text>
      <View style={ui.headerRight}>{right}</View>
    </View>
  );
}

export function PrimaryButton({ label, onPress, disabled, busy, icon: Icon }: {
  readonly label: string; readonly onPress: () => void; readonly disabled?: boolean; readonly busy?: boolean; readonly icon?: LucideIcon;
}) {
  const off = disabled || busy;
  return (
    <TouchableOpacity style={[ui.primary, off && ui.disabled]} activeOpacity={0.85} disabled={off} onPress={onPress} accessibilityRole="button" accessibilityState={{ disabled: off, busy }}>
      {busy ? <ActivityIndicator color={freshGreen.onFill} /> : Icon ? <Icon size={18} color={freshGreen.onFill} /> : null}
      <Text style={ui.primaryText}>{label}</Text>
    </TouchableOpacity>
  );
}

export function OutlineButton({ label, onPress, disabled, icon: Icon, grow, muted, accessibilityLabel }: {
  readonly label: string; readonly onPress: () => void; readonly disabled?: boolean; readonly icon?: LucideIcon; readonly grow?: boolean; readonly muted?: boolean; readonly accessibilityLabel?: string;
}) {
  const color = muted ? uiColors.muted : freshGreen.ink;
  return (
    <TouchableOpacity style={[ui.outline, grow && ui.grow, disabled && ui.disabled]} activeOpacity={0.75} disabled={disabled} onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled }}>
      {Icon ? <Icon size={16} color={color} /> : null}
      <Text style={[ui.outlineText, { color }]}>{label}</Text>
    </TouchableOpacity>
  );
}

export function TextButton({ label, onPress, disabled, danger }: { readonly label: string; readonly onPress: () => void; readonly disabled?: boolean; readonly danger?: boolean }) {
  return (
    <TouchableOpacity style={[ui.textButton, disabled && ui.disabled]} disabled={disabled} onPress={onPress} accessibilityRole="button" accessibilityState={{ disabled }}>
      <Text style={[ui.textButtonText, danger && ui.danger]}>{label}</Text>
    </TouchableOpacity>
  );
}

type Option<T> = { readonly value: T; readonly label: string };

export function Segments<T extends string | number>({ label, options, value, onChange }: {
  readonly label: string; readonly options: readonly Option<T>[]; readonly value: T; readonly onChange: (value: T) => void;
}) {
  return (
    <View style={ui.segments} accessibilityRole="tablist" accessibilityLabel={label}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <TouchableOpacity key={option.value} style={[ui.segment, selected && ui.segmentSelected]} onPress={() => onChange(option.value)} accessibilityRole="tab" accessibilityState={{ selected }}>
            <Text style={[ui.segmentText, selected && ui.segmentTextSelected]} numberOfLines={1}>{option.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export function Choices<T extends string | number>({ label, options, value, onChange, disabled }: {
  readonly label?: string; readonly options: readonly Option<T>[]; readonly value?: T | readonly T[]; readonly onChange: (value: T) => void; readonly disabled?: boolean;
}) {
  const multiple = Array.isArray(value);
  return (
    <View style={ui.field}>
      {label ? <Text style={ui.fieldLabel}>{label}</Text> : null}
      <View style={ui.choices} accessibilityRole={multiple ? undefined : "radiogroup"} accessibilityLabel={label}>
        {options.map((option) => {
          const selected = multiple ? value.includes(option.value) : option.value === value;
          return (
            <TouchableOpacity key={option.value} disabled={disabled} style={[ui.choice, selected && ui.choiceSelected]} onPress={() => onChange(option.value)}
              accessibilityRole={multiple ? "checkbox" : "radio"} accessibilityState={{ checked: selected, disabled }}>
              <Text style={[ui.choiceText, selected && ui.choiceTextSelected]}>{option.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

export function Field({ label, value, onChange, unit, placeholder, keyboard, maxLength, multiline, disabled, autoFocus }: {
  readonly label: string; readonly value: string; readonly onChange: (value: string) => void; readonly unit?: string; readonly placeholder?: string;
  readonly keyboard?: KeyboardTypeOptions; readonly maxLength?: number; readonly multiline?: boolean; readonly disabled?: boolean; readonly autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={ui.field}>
      <Text style={ui.fieldLabel}>{label}</Text>
      <View style={[ui.inputBox, focused && ui.inputFocused]}>
        <TextInput style={[ui.input, multiline && ui.multiline]} value={value} onChangeText={onChange} editable={!disabled} placeholder={placeholder} placeholderTextColor={colors.mutedSoft}
          keyboardType={keyboard} maxLength={maxLength} multiline={multiline} autoFocus={autoFocus} accessibilityLabel={unit ? `${label} (${unit})` : label}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
        {unit ? <Text style={ui.unit}>{unit}</Text> : null}
      </View>
    </View>
  );
}

export function Notice({ text, tone = "info", onRetry }: { readonly text: string; readonly tone?: "info" | "error"; readonly onRetry?: () => void }) {
  return (
    <View style={[ui.notice, tone === "error" && ui.noticeError]} accessibilityRole={tone === "error" ? "alert" : undefined} accessibilityLiveRegion="polite">
      <Text style={[ui.noticeText, tone === "error" && ui.noticeErrorText]}>{text}</Text>
      {onRetry ? <TextButton label="다시 시도" onPress={onRetry} /> : null}
    </View>
  );
}

/** One scrolling form page under a ScreenHeader. */
export function FormScroll({ children }: { readonly children: ReactNode }) {
  return <ScrollView style={ui.screen} contentContainerStyle={ui.form} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>{children}</ScrollView>;
}

/** Alert on phones and a browser dialog on the web, where Alert does nothing. */
export function confirmAction(title: string, message: string, action: string, onConfirm: () => void): void {
  if (Platform.OS === "web") {
    if ((globalThis as { confirm?: (text: string) => boolean }).confirm?.(`${title}\n${message}`)) onConfirm();
    return;
  }
  Alert.alert(title, message, [{ text: "취소", style: "cancel" }, { text: action, style: "destructive", onPress: onConfirm }]);
}

export function showMessage(title: string, message: string): void {
  if (Platform.OS === "web") (globalThis as { alert?: (text: string) => void }).alert?.(`${title}\n${message}`);
  else Alert.alert(title, message);
}

export const ui = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  form: { width: "100%", maxWidth: 560, alignSelf: "center", paddingHorizontal: 22, paddingTop: spacing.md, paddingBottom: 48, gap: spacing.lg },
  screenHeader: { minHeight: 52, flexDirection: "row", alignItems: "center", backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: uiColors.line, paddingHorizontal: spacing.xs },
  screenTitle: { flex: 1, textAlign: "center", color: uiColors.ink, fontSize: 16, lineHeight: 22, fontWeight: "800" },
  headerRight: { minWidth: 44, alignItems: "flex-end" },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  primary: { minHeight: 50, flexDirection: "row", gap: spacing.sm, alignItems: "center", justifyContent: "center", borderRadius: 8, backgroundColor: freshGreen.fill, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  primaryText: { flexShrink: 1, color: freshGreen.onFill, textAlign: "center", ...typography.bodyStrong },
  outline: { minHeight: 44, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", borderRadius: 6, borderWidth: 1, borderColor: uiColors.outline, backgroundColor: colors.surface, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  outlineText: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "700", textAlign: "center" },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 0, paddingHorizontal: spacing.xs },
  textButton: { minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: spacing.sm },
  textButtonText: { color: freshGreen.ink, fontSize: 13, lineHeight: 18, fontWeight: "700" },
  danger: { color: "#B3392F" },
  disabled: { opacity: 0.45 },
  segments: { flexDirection: "row", padding: 3, gap: 3, borderRadius: 8, backgroundColor: uiColors.cool },
  segment: { flex: 1, minHeight: 38, alignItems: "center", justifyContent: "center", borderRadius: 6, paddingHorizontal: spacing.xs },
  segmentSelected: { backgroundColor: colors.surface },
  segmentText: { color: uiColors.muted, fontSize: 13, lineHeight: 18, fontWeight: "700" },
  segmentTextSelected: { color: freshGreen.ink, fontWeight: "800" },
  field: { gap: 6, minWidth: 0 },
  fieldLabel: { color: uiColors.muted, ...typography.caption },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  choice: { minHeight: 40, justifyContent: "center", borderWidth: 1, borderColor: uiColors.outline, borderRadius: 6, backgroundColor: colors.surface, paddingHorizontal: spacing.md },
  choiceSelected: { borderColor: freshGreen.indicator, backgroundColor: freshGreen.tint },
  choiceText: { color: uiColors.muted, fontSize: 13, lineHeight: 18, fontWeight: "700" },
  choiceTextSelected: { color: freshGreen.ink },
  inputBox: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: spacing.xs, borderWidth: 1, borderColor: uiColors.outline, borderRadius: 6, backgroundColor: colors.surface, paddingHorizontal: spacing.md },
  inputFocused: { borderColor: freshGreen.indicator },
  input: { flex: 1, minWidth: 0, minHeight: 46, paddingVertical: 0, color: uiColors.ink, fontSize: 16, fontWeight: "600" },
  multiline: { minHeight: 96, paddingVertical: spacing.md, lineHeight: 22, textAlignVertical: "top" },
  unit: { color: uiColors.muted, ...typography.caption },
  row: { flexDirection: "row", gap: spacing.sm },
  column: { flex: 1, minWidth: 0 },
  notice: { gap: spacing.xs, borderRadius: 8, backgroundColor: freshGreen.tint, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, alignItems: "flex-start" },
  noticeText: { color: freshGreen.ink, ...typography.body },
  noticeError: { backgroundColor: "#FDF1EF" },
  noticeErrorText: { color: "#8E2F27" },
  sectionTitle: { color: uiColors.ink, ...typography.sectionTitle },
  body: { color: uiColors.muted, ...typography.body },
  strong: { color: uiColors.ink, ...typography.bodyStrong },
  caption: { color: uiColors.muted, fontSize: 12, lineHeight: 18, fontWeight: "500" },
  divider: { height: 1, backgroundColor: uiColors.line },
  card: { borderWidth: 1, borderColor: uiColors.line, borderRadius: radii.control, padding: spacing.md, gap: spacing.sm, backgroundColor: colors.surface }
});
