/**
 * Codegen spec of the QuiescoNative TurboModule (React Native reads this file at build time: the name must
 * start with `Native`, and the types are the ones Codegen knows). The typed face is ./index.ts.
 *
 * Both platforms implement every method (Codegen generates one interface for both); ./index.ts leaves out
 * the ones a platform does not have. Tags, coordinates and counts are `number` (double) everywhere.
 */
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

/* eslint-disable @typescript-eslint/no-wrapper-object-types -- `Object` is Codegen's type for a plain map */
export interface Spec extends TurboModule {
  getLaunchParams(): Object;
  idleState(): Object;
  suspend(): Promise<boolean>;
  setOrientation(landscape: boolean): Promise<string>;
  postNotification(title: string, body: string, data: Object): Promise<Object>;
  getClipboard(): Promise<string>;
  setClipboard(text: string): Promise<void>;
  locate(tag: number): Promise<Object>;
  hitAt(tag: number, x: number, y: number): Promise<Object>;
  tap(tag: number, x: number, y: number, holdMs: number, count: number): Promise<Object>;
  swipe(tag: number, fromX: number, fromY: number, toX: number, toY: number, durationMs: number): Promise<Object>;
  typeText(tag: number, text: string, replace: boolean): Promise<Object>;
  gesture(tag: number, path: Array<number>): Promise<Object>;
  multiGesture(tag: number, fingerCount: number, frames: Array<number>): Promise<Object>;
  pressKey(tag: number, key: string): Promise<Object>;
  openUrl(url: string): Promise<Object>;
  sliderInfo(tag: number): Promise<Object>;
  wheelInfo(tag: number): Promise<Object>;
  accessibilityAction(tag: number, name: string, label: string, index: number, customIndex: number): Promise<Object>;
  webviewInfo(tag: number): Promise<Object>;
  webviewEval(tag: number, script: string): Promise<string>;
  webviewAddStartScript(tag: number, source: string): Promise<boolean>;
  setScrollIndicators(tag: number, visible: boolean): Promise<number>;
  textRects(tag: number, ranges: Array<number>, numberOfLines: number): Promise<Array<number>>;
  windowInsets(): Promise<Object>;
}

export default TurboModuleRegistry.get<Spec>('QuiescoNative');
