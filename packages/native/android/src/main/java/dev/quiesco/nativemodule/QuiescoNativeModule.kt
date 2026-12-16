package dev.quiesco.nativemodule

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.Intent
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.Layout
import android.text.Spanned
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import android.widget.AbsSeekBar
import android.widget.EditText
import android.widget.TextView
import android.view.WindowInsets
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.facebook.react.uimanager.RootView
import com.facebook.react.uimanager.UIManagerHelper

/**
 * Real touch / text input inside the app process (requirements.md §6.3, docs/spikes/03-android-touch.md).
 * Public Android APIs only. Targets are addressed by React view tag: the View's real on-screen position
 * is read here (so native-driver animations are taken into account) and events are dispatched to the
 * root view of the window the View lives in (so RN `Modal` dialogs work).
 * Coordinates exchanged with JS are dp in that window's coordinate space.
 *
 * A React Native TurboModule (the spec is Codegen's, from src/NativeQuiescoNative.ts): no Expo here.
 * Numbers arrive as doubles; promise methods run on the UI thread unless noted.
 */
@Suppress("NAME_SHADOWING")
class QuiescoNativeModule(context: ReactApplicationContext) : NativeQuiescoNativeSpec(context) {
  private val main = Handler(Looper.getMainLooper())
  private val newIntents: ActivityEventListener = object : BaseActivityEventListener() {
    override fun onNewIntent(intent: Intent) {
      LaunchParamsStore.capture(intent)
    }
  }

  /**
   * Called when the module is created: with React Native's instance (QuiescoNativePackage asks for eager
   * creation), so before the bundle runs.
   */
  override fun initialize() {
    super.initialize()
    reactApplicationContext.addActivityEventListener(newIntents)
    deliverLaunchUrl()
  }

  override fun invalidate() {
    reactApplicationContext.removeActivityEventListener(newIntents)
    super.invalidate()
  }

  /** The activity React Native runs in, or the last one this process created (before React Native knows its own). */
  private fun activity(): Activity? = reactApplicationContext.currentActivity ?: LaunchParamsStore.activity

  // docs/spikes/05: `am start ... --es quiescoPort <p> --es quiescoSession <id>`. The current intent may
  // have lost the extras (dev client relaunch), so fall back to what QuiescoNativePackage captured.
  override fun getLaunchParams(): WritableMap {
    LaunchParamsStore.capture(activity()?.intent)
    return Arguments.makeNativeMap(mapOf("port" to LaunchParamsStore.port, "session" to LaunchParamsStore.session, "args" to LaunchParamsStore.args))
  }

  // ---- iOS only (src/index.ts does not offer them on Android) ----

  override fun idleState(): WritableMap = Arguments.makeNativeMap(mapOf("settling" to false, "reasons" to emptyList<String>(), "touchReasons" to emptyList<String>()))

  override fun suspend(promise: Promise) = iosOnly("suspend", promise)

  override fun setOrientation(landscape: Boolean, promise: Promise) = iosOnly("setOrientation", promise)

  override fun openUrl(url: String, promise: Promise) = iosOnly("openUrl", promise)

  override fun wheelInfo(tag: Double, promise: Promise) = iosOnly("wheelInfo", promise)

  private fun iosOnly(name: String, promise: Promise) = promise.reject("E_UNSUPPORTED", "$name is iOS only")

  /** Run `body` on the UI thread and resolve the promise with its value (maps and lists as React Native's). */
  private inline fun ui(promise: Promise, crossinline body: () -> Any?) {
    UiThreadUtil.runOnUiThread { direct(promise) { body() } }
  }

  /** Run `body`, which settles the promise itself, on the UI thread. */
  private inline fun uiTask(promise: Promise, crossinline body: () -> Unit) {
    UiThreadUtil.runOnUiThread {
      try {
        body()
      } catch (e: Exception) {
        promise.reject("E_UNEXPECTED", e.message ?: e.toString(), e)
      }
    }
  }

  /** Like `ui`, on the calling thread (React Native's native modules thread). */
  private inline fun direct(promise: Promise, body: () -> Any?) {
    try {
      promise.resolve(bridged(body()))
    } catch (e: Exception) {
      promise.reject("E_UNEXPECTED", e.message ?: e.toString(), e)
    }
  }

  private fun bridged(value: Any?): Any? = when (value) {
    is Unit -> null
    is Map<*, *> -> Arguments.makeNativeMap(value.mapKeys { it.key.toString() })
    is List<*> -> Arguments.makeNativeArray(value)
    is Float -> value.toDouble()
    else -> value
  }

  private fun ReadableArray.ints(): List<Int> = (0 until size()).map { getInt(it) }

  private fun ReadableArray.doubles(): List<Double> = (0 until size()).map { getDouble(it) }

  private fun ReadableMap.strings(): Map<String, String> = toHashMap().mapValues { it.value.toString() }

  /**
   * `app.device.clipboard` (Phase 6.6): adb has no clipboard command, so the app's process reads and
   * writes it (Android 10+ lets only the focused app read it: the app under test is in front).
   */
  override fun getClipboard(promise: Promise) = ui(promise) {
    val cm = clipboard() ?: return@ui ""
    val clip = cm.primaryClip
    if (clip == null || clip.itemCount == 0) "" else clip.getItemAt(0).coerceToText(reactApplicationContext).toString()
  }

  override fun setClipboard(text: String, promise: Promise) = ui(promise) {
    clipboard()?.setPrimaryClip(ClipData.newPlainText("quiesco", text))
    Unit
  }

  /**
   * `app.device.sendNotification()` on Android (Phase 6.7): an emulator has no push service to deliver
   * through, so the notification is posted as the app itself (HU 2026-11-09). Tapping it opens the app
   * with `data` as intent extras; it does not go through the app's push library (no "received" /
   * "response" callbacks of expo-notifications). Resolves with whether the app may show notifications.
   */
  override fun postNotification(title: String, body: String, data: ReadableMap, promise: Promise) = direct(promise) {
    val data = data.strings()
    val ctx = reactApplicationContext
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26) {
      nm.createNotificationChannel(NotificationChannel(NOTIFICATION_CHANNEL, "Quiesco e2e", NotificationManager.IMPORTANCE_HIGH))
    }
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
      ?: throw IllegalStateException("the app has no launcher activity")
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    for ((k, v) in data) launch.putExtra(k, v)
    val id = (SystemClock.elapsedRealtime() % Int.MAX_VALUE).toInt()
    val tap = PendingIntent.getActivity(ctx, id, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(ctx, NOTIFICATION_CHANNEL) else Notification.Builder(ctx)
    nm.notify(id, builder.setSmallIcon(ctx.applicationInfo.icon).setContentTitle(title).setContentText(body).setContentIntent(tap).setAutoCancel(true).build())
    mapOf("enabled" to nm.areNotificationsEnabled())
  }

  /** Where a view really is, and whether its window is the one receiving input. */
  /**
   * Show / hide the scrollbars of the view of `tag` (Phase 6.9 full-page screenshots: they stay drawn for
   * a while after each scroll). Returns what they were: 1 shown, 0 hidden, -1 no view.
   */
  override fun setScrollIndicators(tag: Double, visible: Boolean, promise: Promise) = ui(promise) {
    val tag = tag.toInt()
    val view = findView(tag) ?: return@ui -1
    val was = if (view.isVerticalScrollBarEnabled) 1 else 0
    view.isVerticalScrollBarEnabled = visible
    view.isHorizontalScrollBarEnabled = visible
    view.invalidate()
    was
  }

  /**
   * Where parts of the string of the text view `tag` are drawn (issue #136: a `<Text>` nested in another
   * has no view of its own). `ranges`: flat [start, length, …] in chars of the string without the
   * placeholders of inline views. Returns flat [x, y, width, height, …] in dp relative to the view's
   * origin: the widest line of each range, width 0 for one that is not drawn (cut off by
   * `numberOfLines`). Empty when the view has no text layout.
   */
  override fun textRects(tag: Double, ranges: ReadableArray, numberOfLines: Double, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val ranges = ranges.ints()
    val view = findView(tag) ?: return@uiTask promise.reject("E_NO_VIEW", "view $tag not found")
    promise.resolve(bridged(textRects(view, ranges)))
  }

  /** `windowInsets`: the system bars and the display cutout over the activity's window (not the keyboard), in dp. */
  override fun windowInsets(promise: Promise) = ui(promise) {
    val root = activity()?.window?.decorView?.rootWindowInsets
    // left, top, right, bottom in px
    val px = when {
      root == null -> intArrayOf(0, 0, 0, 0)
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> root.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()).let { intArrayOf(it.left, it.top, it.right, it.bottom) }
      else -> @Suppress("DEPRECATION") intArrayOf(root.stableInsetLeft, root.stableInsetTop, root.stableInsetRight, root.stableInsetBottom)
    }
    val d = density()
    mapOf("left" to px[0] / d, "top" to px[1] / d, "right" to px[2] / d, "bottom" to px[3] / d)
  }

  // ---- Phase 6.8 WebView (spike) ----

  /** The android.webkit.WebView inside the React view `tag` (react-native-webview): rect in dp and load state. */
  override fun webviewInfo(tag: Double, promise: Promise) = ui(promise) {
    val tag = tag.toInt()
    val web = findView(tag)?.let { findWebView(it) } ?: return@ui mapOf("found" to false)
    val d = density()
    val loc = IntArray(2)
    web.getLocationInWindow(loc)
    mapOf(
      "found" to true,
      "x" to loc[0] / d, "y" to loc[1] / d, "width" to web.width / d, "height" to web.height / d,
      "loading" to (web.progress < 100), "progress" to web.progress / 100.0,
      "url" to (web.url ?: ""), "title" to (web.title ?: ""),
      "density" to d,
      "documentStartScript" to WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT),
    )
  }

  /** Evaluate `script` in the page's main frame; resolves with its value (a string expression's string). */
  override fun webviewEval(tag: Double, script: String, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val web = findView(tag)?.let { findWebView(it) } ?: return@uiTask promise.reject("E_NO_VIEW", "no WebView in view $tag")
    web.evaluateJavascript(script) { raw ->
      // The callback gets the value as JSON: a string comes quoted.
      val value = try {
        when (val v = org.json.JSONTokener(raw ?: "null").nextValue()) {
          null, org.json.JSONObject.NULL -> ""
          else -> v.toString()
        }
      } catch (e: Exception) {
        raw ?: ""
      }
      promise.resolve(value)
    }
  }

  /** Run `source` at document start of every later page load (androidx.webkit, where the WebView supports it). */
  override fun webviewAddStartScript(tag: Double, source: String, promise: Promise) = ui(promise) {
    val tag = tag.toInt()
    val web = findView(tag)?.let { findWebView(it) } ?: return@ui false
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return@ui false
    WebViewCompat.addDocumentStartJavaScript(web, source, setOf("*"))
    true
  }

  override fun locate(tag: Double, promise: Promise) = ui(promise) {
    val tag = tag.toInt()
    val view = findView(tag) ?: return@ui mapOf("found" to false)
    describe(view)
  }

  /** Like `locate`'s reach fields, for the point (x, y) in dp of `tag`'s window (taps at a point). */
  override fun hitAt(tag: Double, x: Double, y: Double, promise: Promise) = ui(promise) {
    val view = findView(tag.toInt()) ?: return@ui emptyMap<String, Any?>()
    val d = density()
    reach(view, (x * d).toFloat(), (y * d).toFloat())
  }

  /** Tap the center of `tag` (or the point `x`,`y` in dp of the activity window when tag < 0). */
  override fun tap(tag: Double, xDp: Double, yDp: Double, holdMs: Double, count: Double, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val holdMs = holdMs.toInt()
    val count = count.toInt()
    val target = resolveTarget(tag, xDp, yDp) ?: return@uiTask promise.reject("E_NO_VIEW", "view $tag not found")
    val (root, x, y) = target
    var handled = true
    fun one(i: Int) {
      val down = SystemClock.uptimeMillis()
      handled = dispatch(root, down, down, MotionEvent.ACTION_DOWN, x, y) && handled
      main.postDelayed({
        handled = dispatch(root, down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y) && handled
        if (i + 1 < count) main.postDelayed({ one(i + 1) }, DOUBLE_TAP_GAP_MS) else promise.resolve(bridged(result(root, x, y, handled)))
      }, holdMs.toLong())
    }
    one(0)
  }

  /** Drag from (fromX, fromY) to (toX, toY) in dp of the window of `tag` over `durationMs`. */
  override fun swipe(tag: Double, fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Double, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val durationMs = durationMs.toInt()
    val root = (if (tag >= 0) findView(tag)?.rootView else null) ?: activity()?.window?.decorView
      ?: return@uiTask promise.reject("E_NO_VIEW", "no window for view $tag")
    val d = density()
    val steps = maxOf(4, durationMs / STEP_MS)
    val down = SystemClock.uptimeMillis()
    val x0 = (fromX * d).toFloat(); val y0 = (fromY * d).toFloat()
    val x1 = (toX * d).toFloat(); val y1 = (toY * d).toFloat()
    var handled = dispatch(root, down, down, MotionEvent.ACTION_DOWN, x0, y0)
    fun step(i: Int) {
      val t = i.toFloat() / steps
      val x = x0 + (x1 - x0) * t; val y = y0 + (y1 - y0) * t
      if (i < steps) {
        handled = dispatch(root, down, SystemClock.uptimeMillis(), MotionEvent.ACTION_MOVE, x, y) && handled
        main.postDelayed({ step(i + 1) }, (durationMs / steps).toLong())
      } else {
        handled = dispatch(root, down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x1, y1) && handled
        promise.resolve(bridged(mapOf("handled" to handled)))
      }
    }
    main.postDelayed({ step(1) }, (durationMs / steps).toLong())
  }

  /**
   * One finger along a timed path in dp of the window of `tag` (activity window when tag < 0): `path`
   * is flat [x, y, tMs, ...] with t from 0, increasing. Down at the first point, up at the last; moves
   * are interpolated every STEP_MS between points that differ, none while the finger rests (a hold).
   */
  override fun gesture(tag: Double, path: ReadableArray, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val path = path.doubles()
    if (path.size < 6 || path.size % 3 != 0) return@uiTask promise.reject("E_BAD_ARGS", "path needs at least two [x, y, tMs] points")
    val root = (if (tag >= 0) findView(tag)?.rootView else null) ?: activity()?.window?.decorView
      ?: return@uiTask promise.reject("E_NO_VIEW", "no window for view $tag")
    val d = density()
    val pts = (path.indices step 3).map { Triple((path[it] * d).toFloat(), (path[it + 1] * d).toFloat(), path[it + 2]) }
    val events = ArrayList<Triple<Float, Float, Double>>()
    for (i in 1 until pts.size) {
      val (ax, ay, ta) = pts[i - 1]
      val (bx, by, tb) = pts[i]
      val steps = if (ax == bx && ay == by) 1 else maxOf(1, ((tb - ta) / STEP_MS).toInt())
      for (k in 1..steps) {
        val t = k.toFloat() / steps
        events.add(Triple(ax + (bx - ax) * t, ay + (by - ay) * t, ta + (tb - ta) * t))
      }
    }
    val down = SystemClock.uptimeMillis()
    var handled = dispatch(root, down, down, MotionEvent.ACTION_DOWN, pts[0].first, pts[0].second)
    fun fire(i: Int) {
      val (x, y, _) = events[i]
      val last = i == events.size - 1
      handled = dispatch(root, down, SystemClock.uptimeMillis(), if (last) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE, x, y) && handled
      if (last) promise.resolve(bridged(mapOf("handled" to handled)))
      else main.postAtTime({ fire(i + 1) }, down + events[i + 1].third.toLong())
    }
    main.postAtTime({ fire(0) }, down + events[0].third.toLong())
  }

  /**
   * Several fingers along timed paths in dp of the window of `tag` (activity window when tag < 0).
   * `frames` is flat: per frame [tMs, down0, x0, y0, down1, x1, y1, ...] for `fingerCount` fingers
   * (down = 1 while the finger touches), t from 0 and increasing. Per frame, as a touchscreen reports
   * it: new fingers go down (ACTION_DOWN, then ACTION_POINTER_DOWN), moved fingers move (one
   * ACTION_MOVE with every pointer), lifted fingers go up (ACTION_POINTER_UP, the last ACTION_UP).
   * Every finger is lifted after the last frame.
   */
  override fun multiGesture(tag: Double, fingerCount: Double, frames: ReadableArray, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val fingerCount = fingerCount.toInt()
    val frames = frames.doubles()
    val stride = 1 + 3 * fingerCount
    if (fingerCount < 1 || frames.size < stride || frames.size % stride != 0) {
      return@uiTask promise.reject("E_BAD_ARGS", "frames must be [t, down, x, y, ...] for $fingerCount fingers")
    }
    val root = (if (tag >= 0) findView(tag)?.rootView else null) ?: activity()?.window?.decorView
      ?: return@uiTask promise.reject("E_NO_VIEW", "no window for view $tag")
    val d = density()
    val count = frames.size / stride
    val down = SystemClock.uptimeMillis()
    val touch = MultiTouch(root, down)
    fun fire(f: Int) {
      val base = f * stride
      val points = (0 until fingerCount).map { i ->
        val o = base + 1 + 3 * i
        if (frames[o] > 0.5) Pair((frames[o + 1] * d).toFloat(), (frames[o + 2] * d).toFloat()) else null
      }
      touch.frame(points)
      if (f + 1 < count) {
        main.postAtTime({ fire(f + 1) }, down + frames[(f + 1) * stride].toLong())
      } else {
        touch.frame(points.map { null })
        promise.resolve(bridged(mapOf("handled" to touch.handled)))
      }
    }
    main.postAtTime({ fire(0) }, down + frames[0].toLong())
  }

  /**
   * A key of the soft keyboard on the text field `tag`, through its InputConnection: `enter` performs
   * the field's IME action (where React Native submits), or commits a newline when the field asks for
   * no enter action (multi-line); `backspace` sends KEYCODE_DEL (RN reports it to onKeyPress).
   */
  override fun pressKey(tag: Double, key: String, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val view = findView(tag) ?: return@uiTask promise.reject("E_NO_VIEW", "view $tag not found")
    val edit = findEditText(view) ?: return@uiTask promise.reject("E_NOT_TEXT_INPUT", "view $tag is not a text field")
    edit.requestFocus()
    val info = EditorInfo()
    val ic = edit.onCreateInputConnection(info) ?: return@uiTask promise.reject("E_NOT_TEXT_INPUT", "view $tag has no input connection")
    when (key) {
      "enter" -> {
        val action = info.imeOptions and EditorInfo.IME_MASK_ACTION
        if ((info.imeOptions and EditorInfo.IME_FLAG_NO_ENTER_ACTION) != 0 || action == EditorInfo.IME_ACTION_NONE) ic.commitText("\n", 1)
        else ic.performEditorAction(if (action == EditorInfo.IME_ACTION_UNSPECIFIED) EditorInfo.IME_ACTION_DONE else action)
      }
      "backspace" -> {
        ic.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DEL))
        ic.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DEL))
      }
      else -> return@uiTask promise.reject("E_BAD_ARGS", "unknown key $key")
    }
    promise.resolve(bridged(mapOf("text" to (edit.text?.toString() ?: ""), "focused" to edit.isFocused)))
  }

  /**
   * Type into the text field `tag` (or the EditText inside it) through its InputConnection, the path a
   * soft keyboard uses, so TextWatchers / onChangeText fire. `replace` clears the field first.
   */
  override fun typeText(tag: Double, text: String, replace: Boolean, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val view = findView(tag) ?: return@uiTask promise.reject("E_NO_VIEW", "view $tag not found")
    val edit = findEditText(view) ?: return@uiTask promise.reject("E_NOT_TEXT_INPUT", "view $tag is not a text field")
    edit.requestFocus()
    val ic = edit.onCreateInputConnection(EditorInfo())
    if (ic != null) {
      ic.beginBatchEdit()
      if (replace) {
        ic.setSelection(0, edit.text?.length ?: 0)
        ic.commitText("", 1)
      }
      ic.commitText(text, 1)
      ic.endBatchEdit()
    } else {
      if (replace) edit.setText(text) else edit.text?.append(text)
    }
    promise.resolve(bridged(mapOf("text" to (edit.text?.toString() ?: ""), "inputConnection" to (ic != null), "focused" to edit.isFocused)))
  }

  /**
   * Geometry of the SeekBar in `tag`'s view, in dp of its window: x of the thumb center at the minimum
   * and at the maximum (the track spans the view minus its horizontal padding), the current thumb x and y.
   */
  override fun sliderInfo(tag: Double, promise: Promise) = ui(promise) {
    val tag = tag.toInt()
    val view = findView(tag) ?: return@ui mapOf("found" to false)
    val bar = findSeekBar(view) ?: return@ui mapOf("found" to false)
    val d = density()
    val loc = IntArray(2)
    bar.getLocationInWindow(loc)
    val lo = loc[0] + bar.paddingLeft
    val hi = loc[0] + bar.width - bar.paddingRight
    val min = if (Build.VERSION.SDK_INT >= 26) bar.min else 0
    val ratio = if (bar.max > min) (bar.progress - min).toFloat() / (bar.max - min) else 0f
    mapOf(
      "found" to true, "minX" to lo / d, "maxX" to hi / d, "y" to (loc[1] + bar.height / 2f) / d,
      "thumbX" to (lo + (hi - lo) * ratio) / d, "value" to bar.progress, "minimum" to min, "maximum" to bar.max,
    )
  }

  /**
   * Perform the accessibility action `name` on `tag`'s view the way TalkBack does
   * (View.performAccessibilityAction). React Native's ReactAccessibilityDelegate maps the standard
   * names to framework actions and gives every other declared action a generated id (from 0x3f000000)
   * in declaration order: `customIndex` is the action's index among those.
   */
  override fun accessibilityAction(tag: Double, name: String, label: String, index: Double, customIndex: Double, promise: Promise) = uiTask(promise) {
    val tag = tag.toInt()
    val customIndex = customIndex.toInt()
    val view = findView(tag) ?: return@uiTask promise.reject("E_NO_VIEW", "view $tag not found")
    // Like TalkBack, read the node info first: ReactAccessibilityDelegate fills its id → name map there,
    // and only performs actions it has listed.
    val info = view.createAccessibilityNodeInfo()
    val id = STANDARD_ACTIONS[name] ?: info.actionList.filter { it.id >= CUSTOM_ACTION_BASE }.getOrNull(customIndex)?.id
      ?: return@uiTask promise.reject("E_NO_ACTION", "view $tag has no accessibility action \"$name\"")
    if (info.actionList.none { it.id == id }) {
      return@uiTask promise.reject("E_NO_ACTION", "view $tag does not offer the accessibility action \"$name\" (offers ${info.actionList.map { it.id }})")
    }
    val performed = view.performAccessibilityAction(id, null)
    promise.resolve(bridged(mapOf("performed" to performed, "via" to "performAccessibilityAction", "actionId" to id)))
  }

  /** Multi-pointer MotionEvents for one gesture, in px of `root`'s window. Pointer id = finger index. */
  private class MultiTouch(private val root: View, private val downTime: Long) {
    /** Fingers currently down, in pointer-index order (ascending id), with their positions. */
    private val active = sortedMapOf<Int, Pair<Float, Float>>()
    var handled = true

    fun frame(points: List<Pair<Float, Float>?>) {
      // 1. New fingers go down, each with the others at their previous positions.
      for ((i, p) in points.withIndex()) {
        if (p == null || active.containsKey(i)) continue
        active[i] = p
        val index = active.keys.indexOf(i)
        val action = if (active.size == 1) MotionEvent.ACTION_DOWN else MotionEvent.ACTION_POINTER_DOWN or (index shl MotionEvent.ACTION_POINTER_INDEX_SHIFT)
        send(action)
      }
      // 2. Fingers that stay down and moved: one move with every pointer.
      var moved = false
      for ((i, p) in points.withIndex()) {
        val cur = active[i] ?: continue
        if (p != null && p != cur) {
          active[i] = p
          moved = true
        }
      }
      if (moved) send(MotionEvent.ACTION_MOVE)
      // 3. Lifted fingers go up; the last one ends the gesture.
      for ((i, p) in points.withIndex()) {
        if (p != null || !active.containsKey(i)) continue
        val index = active.keys.indexOf(i)
        val action = if (active.size == 1) MotionEvent.ACTION_UP else MotionEvent.ACTION_POINTER_UP or (index shl MotionEvent.ACTION_POINTER_INDEX_SHIFT)
        send(action)
        active.remove(i)
      }
    }

    private fun send(action: Int) {
      val ids = active.keys.toList()
      val props = Array(ids.size) { k -> MotionEvent.PointerProperties().apply { id = ids[k]; toolType = MotionEvent.TOOL_TYPE_FINGER } }
      val coords = Array(ids.size) { k ->
        val (x, y) = active.getValue(ids[k])
        MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 1f; size = 1f }
      }
      val ev = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, ids.size, props, coords, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
      try {
        handled = root.dispatchTouchEvent(ev) && handled
      } finally {
        ev.recycle()
      }
    }
  }

  private fun findSeekBar(view: View): AbsSeekBar? {
    if (view is AbsSeekBar) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) findSeekBar(view.getChildAt(i))?.let { return it }
    return null
  }

  private fun clipboard(): ClipboardManager? =
    reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager

  /**
   * `app.device.relaunch({ url })` with a dev client: `--es quiescoUrl <url>` becomes the URL the app was
   * opened with. The dev client is started with its own `expo-development-client/?url=<metro>` link
   * (expo-dev-launcher before 58 cannot take a deep link plus the bundle URL in one), so when this module is
   * created — with React Native's instance, after the dev launcher read its link, before the bundle runs —
   * the link replaces the activity intent's data, which React Native's `Linking.getInitialURL()` reads (and
   * expo-router on Android through it), and is set as expo-linking's initial URL (`getLinkingURL()`).
   * expo-linking is looked up at runtime: no build dependency on it.
   */
  private fun deliverLaunchUrl() {
    val activity = activity()
    LaunchParamsStore.capture(activity?.intent)
    val raw = LaunchParamsStore.url ?: return
    val uri = android.net.Uri.parse(raw)
    activity?.intent?.let {
      it.action = Intent.ACTION_VIEW
      it.data = uri
    }
    try {
      val companion = Class.forName("expo.modules.linking.ExpoLinkingModule").getField("Companion").get(null)
      companion.javaClass.getMethod("setInitialURL", android.net.Uri::class.java).invoke(companion, uri)
    } catch (_: ReflectiveOperationException) {
      // no expo-linking: React Native's Linking has the link
    }
    android.util.Log.i("Quiesco", "launch URL delivered${if (activity == null) " to expo-linking only (no activity yet)" else ""}: $raw")
  }

  private fun density(): Float = reactApplicationContext.resources?.displayMetrics?.density ?: 1f

  private fun findView(tag: Int): View? {
    return try {
      UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, tag)?.resolveView(tag)
    } catch (e: Exception) {
      null
    }
  }

  /** The text layout a React Native text view draws, and where it draws it (px from the view's origin). */
  private fun textLayout(view: View): Triple<Layout, Float, Float>? {
    if (view is TextView) {
      val layout = view.layout ?: return null
      return Triple(layout, view.totalPaddingLeft.toFloat(), view.totalPaddingTop.toFloat())
    }
    // PreparedLayoutTextView (internal to React Native, behind a feature flag): `preparedLayout`.
    return try {
      val prepared = view.javaClass.getMethod("getPreparedLayout").invoke(view) ?: return null
      val layout = prepared.javaClass.getMethod("getLayout").invoke(prepared) as? Layout ?: return null
      val offset = (prepared.javaClass.getMethod("getVerticalOffset").invoke(prepared) as? Float) ?: 0f
      Triple(layout, view.paddingLeft.toFloat(), view.paddingTop + offset)
    } catch (e: Exception) {
      null
    }
  }

  private fun textRects(view: View, ranges: List<Int>): List<Double> {
    val (layout, left, top) = textLayout(view) ?: return emptyList()
    val text = layout.text
    // Offsets come without the placeholder characters of inline views.
    val placeholder = BooleanArray(text.length)
    if (text is Spanned) {
      for (span in text.getSpans(0, text.length, Any::class.java)) {
        if (span.javaClass.simpleName != "TextInlineViewPlaceholderSpan") continue
        for (i in text.getSpanStart(span) until text.getSpanEnd(span)) placeholder[i] = true
      }
    }
    val index = ArrayList<Int>(text.length + 1)
    for (i in 0 until text.length) if (!placeholder[i]) index.add(i)
    index.add(text.length)

    val d = density()
    val out = ArrayList<Double>(ranges.size * 2)
    var r = 0
    while (r + 1 < ranges.size) {
      val from = ranges[r]
      val to = from + ranges[r + 1]
      r += 2
      var best: FloatArray? = null
      if (from >= 0 && to > from && to < index.size && layout.lineCount > 0) {
        val start = index[from]
        val end = index[to - 1] + 1
        for (line in layout.getLineForOffset(start)..layout.getLineForOffset(end - 1)) {
          val lineStart = layout.getLineStart(line)
          // What the line shows: up to its ellipsis, without the line break.
          val shown = if (layout.getEllipsisCount(line) > 0) lineStart + layout.getEllipsisStart(line) else layout.getLineVisibleEnd(line)
          val a = maxOf(start, lineStart)
          val b = minOf(end, shown)
          if (b <= a) continue
          val xa = layout.getPrimaryHorizontal(a)
          val xb = if (b >= layout.getLineVisibleEnd(line)) (if (layout.getParagraphDirection(line) == Layout.DIR_RIGHT_TO_LEFT) layout.getLineLeft(line) else layout.getLineRight(line)) else layout.getPrimaryHorizontal(b)
          val width = Math.abs(xb - xa)
          if (best == null || width > best[2]) best = floatArrayOf(minOf(xa, xb), layout.getLineTop(line).toFloat(), width, (layout.getLineBottom(line) - layout.getLineTop(line)).toFloat())
        }
      }
      if (best != null && best[2] > 0f) {
        out.add(((left + best[0]) / d).toDouble())
        out.add(((top + best[1]) / d).toDouble())
        out.add((best[2] / d).toDouble())
        out.add((best[3] / d).toDouble())
      } else {
        repeat(4) { out.add(0.0) }
      }
    }
    return out
  }

  private fun findWebView(view: View): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) findWebView(view.getChildAt(i))?.let { return it }
    return null
  }

  private fun findEditText(view: View): EditText? {
    if (view is EditText) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) findEditText(view.getChildAt(i))?.let { return it }
    return null
  }

  /** Root view of the window and the target point in that window's px coordinates. */
  private fun resolveTarget(tag: Int, xDp: Double, yDp: Double): Triple<View, Float, Float>? {
    if (tag < 0) {
      val root = activity()?.window?.decorView ?: return null
      val d = density()
      return Triple(root, (xDp * d).toFloat(), (yDp * d).toFloat())
    }
    val view = findView(tag) ?: return null
    val loc = IntArray(2)
    view.getLocationInWindow(loc)
    return Triple(view.rootView, loc[0] + view.width / 2f, loc[1] + view.height / 2f)
  }

  private fun describe(view: View): Map<String, Any?> {
    val d = density()
    val loc = IntArray(2)
    view.getLocationInWindow(loc)
    val root = view.rootView
    val windows = if (Build.VERSION.SDK_INT >= 29) android.view.inspector.WindowInspector.getGlobalWindowViews() else emptyList()
    val visibleWindows = windows.filter { it.isAttachedToWindow && it.visibility == View.VISIBLE }
    return mapOf(
      "found" to true,
      "x" to loc[0] / d, "y" to loc[1] / d, "width" to view.width / d, "height" to view.height / d,
      "shown" to view.isShown,
      "windowIndex" to visibleWindows.indexOf(root),
      "windowCount" to visibleWindows.size,
      "windowClass" to root.javaClass.simpleName,
    ) + reach(view, loc[0] + view.width / 2f, loc[1] + view.height / 2f)
  }

  /**
   * Whether a touch at the point (px of `view`'s window) would reach `view`.
   *
   * `windowHasFocus` is false when another window of the app (a Modal's dialog) holds the input focus, and
   * when React Native would send the touch to a view that is neither `view`, inside it nor around it.
   * `hitTags` are the React tags from that view up: Fabric mounts the children of a flattened view in a
   * view further up, so JS compares the tags with the element's React subtree (as on iOS).
   *
   * Without an answer from React Native (see [touchPath]) only the window's focus is reported, and JS
   * decides from React's layout as it did before.
   */
  private fun reach(view: View, x: Float, y: Float): Map<String, Any?> {
    val focus = view.rootView.hasWindowFocus()
    val path = if (focus) touchPath(view, x, y) else null
    if (path == null) return mapOf("windowHasFocus" to focus)
    val hit = path.firstNotNullOfOrNull { it.second }
    return mapOf(
      "windowHasFocus" to (hit != null && (isInside(hit, view) || isInside(view, hit))),
      "hitClass" to (hit?.javaClass?.simpleName ?: ""),
      "hitTags" to path.map { it.first },
    )
  }

  /** Whether `view` is `ancestor` or below it. */
  private fun isInside(view: View, ancestor: View): Boolean {
    var v: Any? = view
    while (v is View) {
      if (v === ancestor) return true
      v = v.parent
    }
    return false
  }

  /**
   * The views React Native would send a touch at the point (px of `view`'s window) to, from the target up
   * to the React root `view` is in, as (React tag, view); the view is null for a tag without one (a nested
   * `<Text>`). It is React Native's own search (TouchTargetHelper: `pointerEvents`, `overflow`, `zIndex`,
   * transforms, native containers such as a pager, whose pages off screen are not where React laid them
   * out), called by name: the class is not part of React Native's public API, and an app must still build
   * when it changes. Null when it is not there, or when it finds nothing.
   */
  private fun touchPath(view: View, x: Float, y: Float): List<Pair<Int, View?>>? {
    var root: ViewGroup? = null
    var v: Any? = view
    while (v is View) {
      if (v is RootView && v is ViewGroup) root = v
      v = v.parent
    }
    if (root == null) return null
    val origin = IntArray(2)
    root.getLocationInWindow(origin)
    return try {
      val find = touchTargetFinder ?: return null
      val targets = find.invoke(null, x - origin[0], y - origin[1], root, FloatArray(2)) as? List<*> ?: return null
      val path = targets.filterNotNull().map {
        val id = it.javaClass.getMethod("getViewId").invoke(it) as Int
        id to (it.javaClass.getMethod("getView").invoke(it) as? View)
      }
      path.ifEmpty { null }
    } catch (e: Exception) {
      null
    }
  }

  private val touchTargetFinder: java.lang.reflect.Method? by lazy {
    try {
      Class.forName("com.facebook.react.uimanager.TouchTargetHelper").getMethod(
        "findTargetPathAndCoordinatesForTouch",
        Float::class.javaPrimitiveType, Float::class.javaPrimitiveType, ViewGroup::class.java, FloatArray::class.java,
      )
    } catch (e: Throwable) {
      null
    }
  }

  private fun result(root: View, x: Float, y: Float, handled: Boolean): Map<String, Any?> {
    val d = density()
    return mapOf("x" to x / d, "y" to y / d, "handled" to handled, "windowHasFocus" to root.hasWindowFocus())
  }

  private fun dispatch(root: View, downTime: Long, eventTime: Long, action: Int, x: Float, y: Float): Boolean {
    val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER })
    val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 1f; size = 1f })
    val ev = MotionEvent.obtain(downTime, eventTime, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
    try {
      return root.dispatchTouchEvent(ev)
    } finally {
      ev.recycle()
    }
  }

  companion object {
    /** ReactAccessibilityDelegate: standard action names → framework action ids. */
    val STANDARD_ACTIONS = mapOf(
      "activate" to AccessibilityNodeInfo.ACTION_CLICK,
      "longpress" to AccessibilityNodeInfo.ACTION_LONG_CLICK,
      "increment" to AccessibilityNodeInfo.ACTION_SCROLL_FORWARD,
      "decrement" to AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD,
      "expand" to AccessibilityNodeInfo.ACTION_EXPAND,
      "collapse" to AccessibilityNodeInfo.ACTION_COLLAPSE,
    )
    const val CUSTOM_ACTION_BASE = 0x3f000000
    const val DOUBLE_TAP_GAP_MS = 80L
    const val STEP_MS = 16
  }
}

private const val NOTIFICATION_CHANNEL = "quiesco-e2e"
