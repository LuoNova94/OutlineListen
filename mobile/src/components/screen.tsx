import type { ComponentProps, PropsWithChildren } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

export const color = {
  paper: '#F5F6F2', white: '#FFFFFF', ink: '#192723', green: '#173D33',
  muted: '#57675F', line: '#DCE4DC', mint: '#E7EFE7', accent: '#DDF078',
  darkMuted: '#CFDED4', danger: '#943225',
};

type IconName = ComponentProps<typeof Ionicons>['name'];

export function Icon({ name, size = 22, tint = color.green }: { name: IconName; size?: number; tint?: string }) {
  return <Ionicons accessibilityElementsHidden importantForAccessibility="no" name={name} size={size} color={tint} />;
}

export function Screen({ children, keyboardShouldPersistTaps }: PropsWithChildren<Pick<ComponentProps<typeof ScrollView>, 'keyboardShouldPersistTaps'>>) {
  return <ScrollView style={styles.screen} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}
    keyboardShouldPersistTaps={keyboardShouldPersistTaps}>{children}</ScrollView>;
}

export function Panel({ children }: PropsWithChildren) {
  return <View style={styles.panel}>{children}</View>;
}

export function Action({ label, onPress, disabled, selected, filled = false, icon }: {
  label: string; onPress: () => void; disabled?: boolean; selected?: boolean; filled?: boolean; icon?: IconName;
}) {
  return <Pressable
    accessibilityRole="button"
    accessibilityState={{ disabled, selected }}
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => [styles.action, filled && styles.filled, pressed && styles.pressed, disabled && styles.disabled]}
  >
    {icon && <Icon name={icon} size={18} tint={filled ? color.white : color.green} />}
    <Text style={[styles.actionText, filled && styles.filledText]}>{label}</Text>
  </Pressable>;
}

export function IconButton({ label, icon, onPress, disabled }: {
  label: string; icon: IconName; onPress: () => void; disabled?: boolean;
}) {
  return <Pressable accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, disabled && styles.disabled]}>
    <Icon name={icon} />
  </Pressable>;
}

export function ReadingProgress({ value, label, dark = false }: { value: number; label: string; dark?: boolean }) {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
  return <View accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: percent }}
    style={[styles.track, dark && { backgroundColor: '#476158' }]}>
    <View style={[styles.fill, { width: `${percent}%` }, dark && { backgroundColor: color.accent }]} />
  </View>;
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.paper },
  content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 40, gap: 20 },
  panel: { backgroundColor: color.white, borderRadius: 20, borderCurve: 'continuous', padding: 16, gap: 12, borderWidth: 1, borderColor: color.line },
  title: { color: color.ink, fontWeight: '700', fontSize: 29, lineHeight: 36 },
  heading: { color: color.ink, fontWeight: '700', fontSize: 18, lineHeight: 25 },
  body: { color: color.ink, fontSize: 16, lineHeight: 26 },
  detail: { color: color.muted, fontSize: 14, lineHeight: 21 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { minHeight: 46, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, backgroundColor: color.mint, justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: 7 },
  filled: { backgroundColor: color.green },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.72 },
  actionText: { color: color.green, fontSize: 15, lineHeight: 22, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  filledText: { color: color.white },
  iconButton: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: color.mint },
  input: { minHeight: 46, color: color.ink, borderWidth: 1, borderColor: color.line, borderRadius: 12, padding: 12, fontSize: 16, backgroundColor: color.white },
  track: { height: 4, backgroundColor: color.mint, overflow: 'hidden', borderRadius: 3 },
  fill: { height: '100%', backgroundColor: color.green, borderRadius: 3 },
});
