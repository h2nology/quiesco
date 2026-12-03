/**
 * Hidden value-control playground (opened by the `openControls` backdoor), for
 * features/values.feature (Phase 6.3): a slider, a switch, a picker, a segmented control, a date field,
 * a due date and time picked separately (issue #18), an adjustable stepper with accessibility actions and a
 * row of tabs with a selected state (issue #134). Each control shows its value in a text next to it.
 */
import Slider from '@react-native-community/slider';
import { Picker } from '@react-native-picker/picker';
import SegmentedControlClass from '@react-native-segmented-control/segmented-control';
import type { SegmentedControlProps } from '@react-native-segmented-control/segmented-control';
import { useState } from 'react';
import type { ComponentType } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import type { AccessibilityActionEvent } from 'react-native';

import { DateField } from '../components/DateField';

import { ScreenTransition } from '../components/ScreenTransition';

export const FRUITS = ['苹果', '香蕉', '樱桃', '榴莲', '葡萄', '芒果', '橙子', '桃子', '梨', '西瓜'] as const;
const SIZES = ['S', 'M', 'L'] as const;
const VIEWS = ['列表', '看板', '日历'] as const;
// Its class typings predate React 19's JSX types.
const SegmentedControl = SegmentedControlClass as unknown as ComponentType<SegmentedControlProps>;

function isoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function Controls() {
  const [volume, setVolume] = useState(20);
  const [volumeDone, setVolumeDone] = useState('');
  const [notify, setNotify] = useState(false);
  const [fruit, setFruit] = useState<string>('apple');
  const [size, setSize] = useState(0);
  const [birthday, setBirthday] = useState(() => new Date(2026, 0, 15));
  const [due, setDue] = useState(() => new Date(2026, 10, 15, 9, 0));
  const [stepper, setStepper] = useState(5);
  const [lastAction, setLastAction] = useState('');
  const [view, setView] = useState(0);
  const [link, setLink] = useState('');

  const onAction = (e: AccessibilityActionEvent) => {
    const name = e.nativeEvent.actionName;
    setLastAction(name);
    if (name === 'increment') setStepper((n) => n + 1);
    else if (name === 'decrement') setStepper((n) => n - 1);
    else if (name === 'reset') setStepper(0);
  };

  return (
    <ScreenTransition>
      <ScrollView testID="controls" contentContainerStyle={styles.container}>
        <View style={styles.row}>
          <Slider testID="volume" style={styles.slider} minimumValue={0} maximumValue={100} step={1} value={volume} onValueChange={setVolume} onSlidingComplete={(v) => setVolumeDone(String(v))} />
          <Text testID="volume-value">{volume}</Text>
          <Text testID="volume-done">{volumeDone}</Text>
        </View>

        <View style={styles.row}>
          <Switch testID="notify" accessibilityLabel="通知" value={notify} onValueChange={setNotify} />
          <Text testID="notify-value">{notify ? '开' : '关'}</Text>
        </View>

        <View>
          <Picker testID="fruit" selectedValue={fruit} onValueChange={(v) => setFruit(String(v))} style={styles.picker}>
            {FRUITS.map((label, i) => (
              <Picker.Item key={label} label={label} value={i === 0 ? 'apple' : `fruit-${i}`} />
            ))}
          </Picker>
          <Text testID="fruit-value">{fruit}</Text>
        </View>

        <View style={styles.row}>
          {/* segmented-control's JS implementation (Android / web) does not pass testID on: the testID is on a wrapper. */}
          <View testID="size" style={styles.segmented}>
            <SegmentedControl values={[...SIZES]} selectedIndex={size} onChange={(e) => setSize(e.nativeEvent.selectedSegmentIndex)} />
          </View>
          <Text testID="size-value">{SIZES[size]}</Text>
        </View>

        <View>
          <DateField testID="birthday" value={birthday} onChange={setBirthday} />
          <Text testID="birthday-value">{isoDate(birthday)}</Text>
        </View>

        <View>
          {/* One Date, picked in two steps like Android's date and time dialogs (issue #18). */}
          <DateField testID="due-date" value={due} onChange={setDue} />
          <DateField testID="due-time" mode="time" value={due} onChange={setDue} />
          <Text testID="due-value">{`${isoDate(due)} ${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`}</Text>
        </View>

        {/* Links inside a sentence: a <Text> in a <Text> has no view of its own (issue #136). */}
        <Text testID="terms-line" style={styles.terms}>
          继续使用即表示你已经阅读并同意我们的
          <Text testID="terms-link" accessibilityRole="link" style={styles.link} onPress={() => setLink('terms')}>
            服务条款
          </Text>
          ，以及这份写得很长、需要换行才能放下的
          <Text testID="privacy-link" accessibilityRole="link" style={styles.link} onPress={() => setLink('privacy')} onLongPress={() => setLink('privacy-long')}>
            隐私政策
          </Text>
          。
        </Text>
        <Text testID="link-cut" numberOfLines={1} style={styles.terms}>
          这一行只显示一行，放不下的内容会被截掉，所以后面这个链接是看不见的：
          <Text testID="cut-link" style={styles.link} onPress={() => setLink('cut')}>
            被截掉的链接
          </Text>
        </Text>
        <Text testID="link-last">{link}</Text>

        <View style={styles.row}>
          <View
            testID="stepper"
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel="数量"
            accessibilityValue={{ now: stepper }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }, { name: 'activate' }, { name: 'reset', label: '重置' }]}
            onAccessibilityAction={onAction}
            style={styles.stepper}
          >
            <Text>数量 {stepper}</Text>
          </View>
          <Text testID="stepper-last">{lastAction}</Text>
        </View>

        {/* Tabs: the selected one says so in its accessibility state (issue #134). */}
        <View style={styles.row} accessibilityRole="tablist">
          {VIEWS.map((label, i) => (
            <Pressable key={label} testID={`view-tab-${i}`} accessibilityRole="tab" accessibilityState={{ selected: view === i }} onPress={() => setView(i)} style={[styles.tab, view === i && styles.tabSelected]}>
              <Text>{label}</Text>
            </Pressable>
          ))}
        </View>
        {/* A row whose testID is on the container: its text is its children's (issue #134). */}
        <View testID="view-row" style={styles.row}>
          <Text>视图</Text>
          <Text>{VIEWS[view]}</Text>
        </View>
      </ScrollView>
    </ScreenTransition>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 16, backgroundColor: 'white' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  terms: { fontSize: 15, lineHeight: 22 },
  link: { color: '#2563eb', textDecorationLine: 'underline' },
  slider: { flex: 1, height: 40 },
  picker: { alignSelf: 'stretch' },
  segmented: { flex: 1 },
  tab: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 6, backgroundColor: '#e5e7eb' },
  tabSelected: { backgroundColor: '#93c5fd' },
  stepper: { paddingVertical: 8, paddingHorizontal: 16, backgroundColor: '#e5e7eb', borderRadius: 6 },
});
