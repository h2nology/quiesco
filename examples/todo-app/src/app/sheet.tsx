/**
 * Hidden page of Modals (opened by the `openSheet` backdoor), for features/sheet.feature (issue #131). A React
 * Native <Modal> is presented in a window over the app, wherever it is rendered in the React tree. Each button
 * opens a Modal rendered at a place where the tree says something else than the screen:
 * - `sheet`: in the screen's scroll view, drawn over the menu pinned below that scroll view;
 * - `nested`: a second Modal, rendered in the list of the first one, drawn above that list;
 * - `clip`: in a small box with `overflow: hidden`;
 * - `faded`: in a box with `opacity: 0`;
 * - `gone`: in a box with `display: none`;
 * - `early`: first in the tree, before everything it is drawn over;
 * - `clear`: no view of its own over the menu (the backdrop lets touches through to its children only);
 * - `page`: a page sheet (iOS: a card that starts below the top of the window).
 * `z-front` is not a Modal: a view drawn over a later sibling because of its zIndex.
 */
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../components/Button';
import { ScreenTransition } from '../components/ScreenTransition';

const ITEMS = [1, 2, 3, 4, 5, 6, 7, 8];
const MENU = ['首页', '搜索', '设置'];

type Kind = 'sheet' | 'clip' | 'faded' | 'gone' | 'early' | 'clear' | 'page';

export default function Sheet() {
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState<Kind | null>(null);
  const [nested, setNested] = useState(false);
  const [result, setResult] = useState('');
  const [menu, setMenu] = useState('');

  const close = (value: string) => {
    setResult(value);
    setNested(false);
    setOpen(null);
  };

  /** A sheet at the bottom of the window, over the menu: a title, an optional list, a button. */
  const sheet = (kind: Kind, list: boolean) => (
    <Modal transparent visible animationType="none" onRequestClose={() => setOpen(null)}>
      <View style={styles.backdrop}>
        <View testID={kind} style={[styles.sheet, { paddingBottom: insets.bottom }]}>
          <Text testID={`${kind}-title`} style={styles.sheetTitle}>
            选择一项
          </Text>
          {list ? (
            <ScrollView testID="sheet-list" style={styles.list}>
              {ITEMS.map((n) => (
                <Pressable key={n} testID={`sheet-item-${n}`} style={styles.item} onPress={() => close(String(n))}>
                  <Text>第 {n} 项</Text>
                </Pressable>
              ))}
              {nested && (
                <Modal transparent visible animationType="none" onRequestClose={() => setNested(false)}>
                  <View style={styles.top}>
                    <View testID="nested" style={styles.card}>
                      <Button testID="nested-ok" title="确定（第二层）" onPress={() => close('nested')} />
                    </View>
                  </View>
                </Modal>
              )}
            </ScrollView>
          ) : (
            <View style={styles.tall} />
          )}
          <Button testID={`${kind}-ok`} title="确定" onPress={() => close(kind)} />
          {list && <Button testID="nested-open" title="再开一层" onPress={() => setNested(true)} />}
        </View>
      </View>
    </Modal>
  );

  return (
    <ScreenTransition>
      <View style={styles.fill}>
        {open === 'early' && sheet('early', false)}
        <ScrollView testID="sheet-screen" style={styles.fill} contentContainerStyle={styles.content}>
          <View style={styles.row}>
            <Button testID="sheet-open" title="列表" onPress={() => setOpen('sheet')} />
            <Button testID="clip-open" title="裁剪" onPress={() => setOpen('clip')} />
            <Button testID="faded-open" title="透明" onPress={() => setOpen('faded')} />
          </View>
          <View style={styles.row}>
            <Button testID="early-open" title="靠前" onPress={() => setOpen('early')} />
            <Button testID="clear-open" title="穿透" onPress={() => setOpen('clear')} />
            <Button testID="page-open" title="页面" onPress={() => setOpen('page')} />
            <Button testID="gone-open" title="隐藏" onPress={() => setOpen('gone')} />
          </View>
          <Text testID="sheet-result">{result}</Text>
          <Text testID="sheet-menu-picked">{menu}</Text>
          {/* Drawn over the later sibling by its zIndex. */}
          <View style={styles.stack}>
            <Pressable testID="z-front" style={styles.front} onPress={() => setResult('z-front')}>
              <Text>上层</Text>
            </Pressable>
            <Pressable testID="z-back" style={styles.back} onPress={() => setResult('z-back')}>
              <Text>下层</Text>
            </Pressable>
          </View>
          {open === 'sheet' && sheet('sheet', true)}
          <View style={styles.clip}>{open === 'clip' && sheet('clip', false)}</View>
          <View style={styles.faded}>{open === 'faded' && sheet('faded', false)}</View>
          <View style={styles.gone}>{open === 'gone' && sheet('gone', false)}</View>
          {open === 'clear' && (
            <Modal transparent visible animationType="none" onRequestClose={() => setOpen(null)}>
              <View style={styles.top} pointerEvents="box-none">
                <View testID="clear" style={styles.card}>
                  <Button testID="clear-ok" title="确定" onPress={() => close('clear')} />
                </View>
              </View>
            </Modal>
          )}
          {open === 'page' && (
            <Modal visible animationType="none" presentationStyle="pageSheet" onRequestClose={() => setOpen(null)}>
              <View testID="page" style={styles.page}>
                <Button testID="page-ok" title="确定" onPress={() => close('page')} />
                <View style={styles.fill} />
                <Button testID="page-bottom" title="底部" onPress={() => close('page-bottom')} />
              </View>
            </Modal>
          )}
          <View style={styles.spacer} />
          <Text testID="sheet-end">页面底部</Text>
        </ScrollView>
        {/* Pinned below the scroll view, later in the tree than the Modals: they cover it. */}
        <View testID="sheet-menu" style={[styles.menu, { paddingBottom: insets.bottom }]}>
          {MENU.map((m) => (
            <Pressable key={m} testID={`sheet-menu-${m}`} style={styles.menuEntry} onPress={() => setMenu(m)}>
              <Text>{m}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </ScreenTransition>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: 'white' },
  content: { padding: 16, gap: 12 },
  row: { flexDirection: 'row', gap: 8 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.2)' },
  top: { flex: 1, justifyContent: 'flex-start', paddingTop: 120, paddingHorizontal: 32 },
  card: { backgroundColor: 'white', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#9ca3af' },
  sheet: { backgroundColor: 'white', borderTopLeftRadius: 12, borderTopRightRadius: 12, paddingHorizontal: 16, gap: 8 },
  sheetTitle: { paddingVertical: 12, fontWeight: '600' },
  list: { height: 216 },
  tall: { height: 120 },
  item: { height: 72, justifyContent: 'center', borderTopWidth: 1, borderTopColor: '#e5e7eb' },
  stack: { height: 60 },
  front: { position: 'absolute', left: 20, top: 10, width: 80, height: 40, zIndex: 1, backgroundColor: '#fde68a', alignItems: 'center', justifyContent: 'center' },
  back: { position: 'absolute', left: 0, top: 0, width: 200, height: 60, backgroundColor: '#bfdbfe', alignItems: 'flex-end', justifyContent: 'center' },
  clip: { height: 4, overflow: 'hidden' },
  faded: { height: 4, opacity: 0 },
  gone: { display: 'none' },
  page: { flex: 1, padding: 24, backgroundColor: 'white' },
  spacer: { height: 700 },
  menu: { flexDirection: 'row', backgroundColor: '#f3f4f6' },
  menuEntry: { flex: 1, height: 160, alignItems: 'center', justifyContent: 'center' },
});
