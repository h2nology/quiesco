/**
 * Hidden page of texts that fit their box and texts that do not (opened by the `openTextFit` backdoor),
 * for e2e/vitest/truncated.test.ts: what `getTree({ include: ['truncated'] })` says about each.
 * Every text is in a box of the same width, so what fits does not depend on the screen.
 */
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { ScreenTransition } from '../components/ScreenTransition';

const LONG = '这是一段很长的文字，在这么窄的盒子里一行是放不下的，两行也放不下，要三行以上才能全部显示出来。';
const TWO_LINES = '这段文字正好需要两行才能放下来。';

export default function TextFit() {
  return (
    <ScreenTransition>
      <ScrollView testID="text-fit" contentContainerStyle={styles.container}>
        <View style={styles.box}>
          <Text testID="fit-one" numberOfLines={1} style={styles.text}>
            短文字
          </Text>
          <Text testID="fit-two" numberOfLines={2} style={styles.text}>
            {TWO_LINES}
          </Text>
          <Text testID="fit-wrap" style={styles.text}>
            {LONG}
          </Text>
          <Text testID="fit-emoji" numberOfLines={1} style={styles.text}>
            已完成 👍🏽
          </Text>
          <Text testID="fit-inline-view" numberOfLines={1} style={styles.text}>
            图标 <View style={styles.dot} /> 之后
          </Text>

          <Text testID="cut-tail" numberOfLines={1} style={styles.text}>
            {LONG}
          </Text>
          <Text testID="cut-two" numberOfLines={2} style={styles.text}>
            {LONG}
          </Text>
          <Text testID="cut-head" numberOfLines={1} ellipsizeMode="head" style={styles.text}>
            {LONG}
          </Text>
          <Text testID="cut-middle" numberOfLines={1} ellipsizeMode="middle" style={styles.text}>
            {LONG}
          </Text>
          <Text testID="cut-clip" numberOfLines={1} ellipsizeMode="clip" style={styles.text}>
            {LONG}
          </Text>
          <Text testID="cut-nested" numberOfLines={1} style={styles.text}>
            开头的文字放得下，
            <Text testID="cut-nested-inner" style={styles.bold}>
              后面加粗的这一段就放不下了，会被截掉
            </Text>
          </Text>
          <Text testID="cut-box" style={[styles.text, styles.oneLineBox]}>
            {LONG}
          </Text>

          <Text testID="over-box" style={[styles.text, styles.oneLine]}>
            {LONG}
          </Text>
          <View style={styles.room} />

          <Text testID="shrink" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} style={styles.text}>
            这段文字按原来的字号一行放不下，要缩小字号才能放进一行
          </Text>
          <TextInput testID="fit-input" style={styles.input} defaultValue={LONG} />
        </View>
      </ScrollView>
    </ScreenTransition>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, backgroundColor: 'white' },
  box: { width: 220, gap: 8 },
  text: { fontSize: 15, lineHeight: 22 },
  bold: { fontWeight: '700' },
  oneLineBox: { height: 22, overflow: 'hidden' },
  oneLine: { height: 22 },
  room: { height: 70 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#2563eb' },
  input: { height: 40, borderWidth: 1, borderColor: '#d1d5db', paddingHorizontal: 8 },
});
