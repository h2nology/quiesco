/**
 * JS face of the QuiescoNative TurboModule (Android: ./android, iOS: ./ios; its Codegen spec is
 * ./NativeQuiescoNative.ts). `null` when the native code is not linked: builds made without
 * EXPO_PUBLIC_QUIESCO=1 (react-native.config.js leaves the package out of autolinking), and the web.
 *
 * Needs React Native only: an Expo app and an app without Expo link it the same way.
 *
 * Coordinates are in the window of the addressed view: dp on Android, pt on iOS — the space of
 * `getBoundingClientRect()` on both. Rejections carry one of {@link NativeErrorCode}.
 */
import type { Spec } from './NativeQuiescoNative';

declare const require: (id: string) => unknown;

/** `code` of a rejected call. */
export type NativeErrorCode =
  /** iOS: the private UIKit API used for touch injection is missing on this iOS version. */
  | 'E_UNSUPPORTED'
  /** The view (or its window) is gone, e.g. unmounted. */
  | 'E_NO_VIEW'
  /** typeText on a view that contains no text field. */
  | 'E_NOT_TEXT_INPUT'
  /** openUrl with an unparsable URL. */
  | 'E_BAD_URL'
  /** gesture / pressKey with malformed arguments. */
  | 'E_BAD_ARGS'
  /** accessibilityAction: the view does not offer the action. */
  | 'E_NO_ACTION';

/** Slider geometry in the window of the view (see sliderInfo). */
export interface SliderInfo {
  found: boolean;
  /** x of the thumb center at the minimum / maximum value. */
  minX?: number;
  maxX?: number;
  /** Current thumb center. */
  thumbX?: number;
  y?: number;
  value?: number;
  minimum?: number;
  maximum?: number;
}

/** One column of a wheel picker (see wheelInfo). */
export interface WheelComponent {
  selectedRow: number;
  rows: number;
  rowHeight: number;
  /** Title of the selected row, when it can be read. */
  title: string | null;
  /** The column's rect in the window, when its view was found. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface WheelInfo {
  found: boolean;
  components?: WheelComponent[];
  columnCount?: number;
  /** A wheel is still tracking a finger, dragging or decelerating (values update once it stops). */
  moving?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** UIDatePicker: its date (ms since epoch), mode (0 time, 1 date, 2 date and time) and locale. */
  date?: number;
  datePickerMode?: number;
  locale?: string;
  /** Diagnostics: the picker's view hierarchy. */
  tree?: string[];
}

export interface LocateResult {
  found: boolean;
  /** In the coordinate space of the view's window (dp on Android, pt on iOS). */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  shown?: boolean;
  /**
   * False when a touch at the center would not reach the view. Android: another window of the app
   * (e.g. a Modal dialog) holds the input focus, or React Native would send the touch to a view that is
   * not the view, inside it or around it. iOS (Modals share the window): the topmost view at the center,
   * across all windows, is not the view or one of its descendants.
   */
  windowHasFocus?: boolean;
  windowIndex?: number;
  windowCount?: number;
  windowClass?: string;
  /**
   * iOS: touches may be dropped or land elsewhere right now — a view controller transition, a Core
   * Animation on the view or an ancestor, or the software keyboard sliding in / out.
   */
  settling?: boolean;
  /**
   * Class of the native view a touch at the center would reach and the tags from it up (React tags on
   * React Native's views): UIKit's hit test on iOS, React Native's search for the touch target on Android
   * (absent there when the view's window has no focus). `hitChain` (iOS): the classes up to the window.
   */
  hitClass?: string;
  hitChain?: string[];
  hitTags?: number[];
}

export interface TapResult {
  x: number;
  y: number;
  handled: boolean;
  windowHasFocus: boolean;
}

export interface QuiescoNativeModule {
  /** `args`: base64 of the test's launch arguments as JSON (Phase 6.5). */
  getLaunchParams(): { port: string | null; session: string | null; args: string | null };
  /** iOS only: leave for the home screen (private `-[UIApplication suspend]`); false when unavailable. */
  suspend?(): Promise<boolean>;
  /** iOS only: rotate the window scene; resolves with "" or iOS's error message (Phase 6.6). */
  setOrientation?(landscape: boolean): Promise<string>;
  /**
   * Android only: post a notification as the app (tapping it opens the app with `data` as intent extras);
   * resolves with whether the app may show notifications (Phase 6.7).
   */
  postNotification?(title: string, body: string, data: Record<string, string>): Promise<{ enabled: boolean }>;
  /** The clipboard's text ('' when none), read in the app's process (Phase 6.6; absent in older builds). */
  getClipboard?(): Promise<string>;
  /** Put plain text on the clipboard from the app's process (Phase 6.6). */
  setClipboard?(text: string): Promise<void>;
  locate(tag: number): Promise<LocateResult>;
  /** Who would receive a touch at the window point (x, y) of `tag`'s window (Android: absent in apps built before 0.18). */
  hitAt?(tag: number, x: number, y: number): Promise<Pick<LocateResult, 'windowHasFocus' | 'hitClass' | 'hitChain' | 'hitTags'>>;
  /** `tag < 0`: tap the point (x, y) of the main window (Android: activity window; iOS: key window). */
  tap(tag: number, x: number, y: number, holdMs: number, count: number): Promise<TapResult>;
  swipe(tag: number, fromX: number, fromY: number, toX: number, toY: number, durationMs: number): Promise<{ handled: boolean }>;
  typeText(tag: number, text: string, replace: boolean): Promise<{ text: string; inputConnection: boolean; focused: boolean }>;
  /**
   * One finger along a timed path in the window of `tag` (main window when tag < 0): flat
   * `[x, y, tMs, x, y, tMs, ...]`, t from 0 and increasing; down at the first point, up at the last.
   * Equal consecutive points are a hold.
   */
  gesture?(tag: number, path: number[]): Promise<{ handled: boolean }>;
  /**
   * Several fingers along timed paths in the window of `tag` (main window when tag < 0): `frames` is flat,
   * per frame `[tMs, down0, x0, y0, down1, x1, y1, ...]` for `fingerCount` fingers (down 1 / 0). Absent in
   * apps built before Phase 6.4.
   */
  multiGesture?(tag: number, fingerCount: number, frames: number[]): Promise<{ handled: boolean }>;
  /** `enter` (return / IME action) or `backspace` on the text field `tag`, the way the software keyboard sends them. */
  pressKey?(tag: number, key: 'enter' | 'backspace'): Promise<{ text: string; focused: boolean }>;
  /**
   * iOS only: open a URL from inside the app (own scheme: routed to RN Linking without the system
   * confirmation alert of `simctl openurl`). Android opens deep links from the host (`am start`).
   */
  openUrl?(url: string): Promise<{ opened: boolean }>;
  /**
   * iOS only, synchronous: native UI still settling (view controller transition, keyboard moving),
   * sampled every frame. Used by the agent's `native` idle tracker. `touchReasons`: what would make iOS
   * drop a touch now although the app is settled (the keyboard was just used); absent in older builds,
   * which report it in `reasons`.
   */
  idleState?(): { settling: boolean; reasons: string[]; touchReasons?: string[] };
  /** Slider geometry (iOS UISlider, Android SeekBar) inside `tag`'s view. Absent in apps built before Phase 6.3. */
  sliderInfo?(tag: number): Promise<SliderInfo>;
  /** iOS only: the wheel picker (UIPickerView / UIDatePicker wheels) inside `tag`'s view. Absent before Phase 6.3. */
  wheelInfo?(tag: number): Promise<WheelInfo>;
  /**
   * Perform the declared accessibility action `name` as the screen reader does. `label`: its label (or
   * the name); `index`: its position in accessibilityActions (iOS custom actions); `customIndex`: its
   * position among the non-standard actions (Android generated ids). Absent before Phase 6.3.
   */
  accessibilityAction?(tag: number, name: string, label: string, index: number, customIndex: number): Promise<{ performed: boolean; via: string }>;
  /** The WebView (react-native-webview) inside `tag`'s view: rect in the window and load state. Absent before Phase 6.8. */
  webviewInfo?(tag: number): Promise<WebViewInfo>;
  /** Evaluate a string-valued expression in the WebView's main frame. Absent before Phase 6.8. */
  webviewEval?(tag: number, script: string): Promise<string>;
  /** Run `source` at document start of the WebView's later page loads; false where unsupported. Absent before Phase 6.8. */
  webviewAddStartScript?(tag: number, source: string): Promise<boolean>;
  /** Show / hide a scroll view's indicators (Phase 6.9 full-page screenshots); what they were: 1 shown, 0 hidden, -1 not found. */
  setScrollIndicators?(tag: number, visible: boolean): Promise<number>;
  /**
   * Where parts of a text view's string are drawn (a `<Text>` nested in another has no view of its own):
   * for flat `[start, length, …]` ranges of the string, flat `[x, y, width, height, …]` relative to the
   * view's origin; width 0 for a range that is not drawn, empty when the view has no text layout.
   */
  textRects?(tag: number, ranges: number[], numberOfLines: number): Promise<number[]>;
  /**
   * What the system keeps at the edges of the app's window (status bar, notch, home indicator, navigation
   * bar; not the keyboard), in dp / pt. Rejects in an app built before this method.
   */
  windowInsets?(): Promise<{ top: number; right: number; bottom: number; left: number }>;
}

export interface WebViewInfo {
  found: boolean;
  /** In the window of the view (dp / pt). */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  loading?: boolean;
  progress?: number;
  url?: string;
  title?: string;
  /** iOS: the scroll view's adjusted content inset and zoom. */
  insetTop?: number;
  insetLeft?: number;
  zoom?: number;
  /** Android: display density, and whether document-start scripts are supported. */
  density?: number;
  documentStartScript?: boolean;
}

/**
 * Every method of the spec. Codegen makes both platforms implement all of them, so the ones a platform
 * does not have ({@link IOS_ONLY}, {@link ANDROID_ONLY}) are left out here: the agent takes a missing
 * method as "not supported by this app".
 */
export const METHODS = [
  'getLaunchParams', 'idleState', 'suspend', 'setOrientation', 'postNotification', 'getClipboard', 'setClipboard', 'locate', 'hitAt',
  'tap', 'swipe', 'typeText', 'gesture', 'multiGesture', 'pressKey', 'openUrl', 'sliderInfo', 'wheelInfo', 'accessibilityAction',
  'webviewInfo', 'webviewEval', 'webviewAddStartScript', 'setScrollIndicators', 'textRects', 'windowInsets',
] as const satisfies readonly (keyof Spec)[];

export const IOS_ONLY: readonly (keyof Spec)[] = ['suspend', 'setOrientation', 'openUrl', 'idleState', 'wheelInfo'];
export const ANDROID_ONLY: readonly (keyof Spec)[] = ['postNotification'];

/** The TurboModule's methods of `os` as a plain object (a TurboModule is a host object: its methods are not own properties). */
export function facade(native: Spec, os: string): QuiescoNativeModule {
  const absent = os === 'ios' ? ANDROID_ONLY : os === 'android' ? IOS_ONLY : [];
  const out: Record<string, unknown> = {};
  for (const name of METHODS) {
    if (absent.includes(name)) continue;
    out[name] = (...args: unknown[]): unknown => (native[name] as (...a: unknown[]) => unknown)(...args);
  }
  return out as unknown as QuiescoNativeModule;
}

function load(): QuiescoNativeModule | null {
  try {
    // In a try: react-native-web has no TurboModuleRegistry, so the spec module throws on the web.
    const native = (require('./NativeQuiescoNative') as { default: Spec | null }).default;
    if (native !== null && native !== undefined) {
      return facade(native, (require('react-native') as { Platform: { OS: string } }).Platform.OS);
    }
  } catch {
    // not React Native
  }
  // An app built with @quiesco/native ≤ 0.15 (an Expo Module then) running newer JS from a dev server.
  const legacy = (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo?.modules?.['QuiescoNative'];
  return (legacy as QuiescoNativeModule | undefined) ?? null;
}

export const QuiescoNative: QuiescoNativeModule | null = load();

export default QuiescoNative;
