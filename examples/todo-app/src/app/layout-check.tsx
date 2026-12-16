/**
 * Hidden page for what `getTree({ include })` and `getWindowInfo()` tell a layout check (opened by the
 * `openLayoutCheck` backdoor), for e2e/vitest/layout-check.test.ts: colors and font sizes, what takes a
 * press and where, what is clipped or covered, and an input that brings up the keyboard.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ScreenTransition } from '../components/ScreenTransition';

export default function LayoutCheck() {
  const [pressed, setPressed] = useState(0);
  return (
    <ScreenTransition>
      <View testID="layout-check" style={styles.container}>
        <Text testID="lc-title" style={styles.title}>
          标题文字
          <Text testID="lc-title-accent" style={styles.accent}>
            强调
          </Text>
        </Text>

        <View style={styles.row}>
          <Pressable testID="lc-button" accessibilityRole="button" style={styles.button} onPress={() => setPressed((n) => n + 1)}>
            <Text testID="lc-button-text" style={styles.buttonText}>
              保存
            </Text>
          </Pressable>
          <Pressable testID="lc-small" accessibilityRole="button" hitSlop={10} style={styles.small} onPress={() => setPressed((n) => n + 1)} />
          <Pressable testID="lc-disabled" accessibilityRole="button" disabled style={styles.button} onPress={() => setPressed((n) => n + 1)}>
            <Text style={styles.buttonText}>停用</Text>
          </Pressable>
          <Text testID="lc-pressed">{pressed}</Text>
        </View>

        {/* Half of the tall child is outside the box that clips it. */}
        <View testID="lc-clip" style={styles.clip}>
          <View testID="lc-clipped" style={styles.tall} />
        </View>

        {/* A badge drawn over the middle of the banner; the note beside it is not covered. */}
        <View style={styles.bannerRow}>
          <View testID="lc-banner" style={styles.banner} />
          <View testID="lc-badge" style={styles.badge} />
          <View testID="lc-note" style={styles.note} />
        </View>

        <TextInput testID="lc-input" style={styles.input} placeholder="点这里弹出键盘" />
      </View>
    </ScreenTransition>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 16, backgroundColor: 'white' },
  title: { fontSize: 24, color: '#111827' },
  accent: { color: '#dc2626' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  button: { height: 44, paddingHorizontal: 16, justifyContent: 'center', borderRadius: 6, backgroundColor: '#2563eb' },
  buttonText: { fontSize: 16, color: '#ffffff' },
  small: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#16a34a' },
  clip: { width: 120, height: 40, overflow: 'hidden', backgroundColor: '#e5e7eb' },
  tall: { width: 120, height: 80, backgroundColor: '#93c5fd' },
  bannerRow: { height: 60 },
  banner: { position: 'absolute', left: 0, top: 0, width: 200, height: 60, backgroundColor: '#fde68a' },
  badge: { position: 'absolute', left: 60, top: 10, width: 80, height: 40, backgroundColor: '#dc2626' },
  note: { position: 'absolute', left: 220, top: 0, width: 60, height: 60, backgroundColor: '#d1d5db' },
  input: { height: 44, borderWidth: 1, borderColor: '#d1d5db', paddingHorizontal: 8 },
});
