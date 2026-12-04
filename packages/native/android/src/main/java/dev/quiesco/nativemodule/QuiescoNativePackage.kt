package dev.quiesco.nativemodule

import android.app.Activity
import android.content.Intent
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import java.lang.ref.WeakReference

/**
 * Keeps the connection parameters (`--es quiescoPort` / `--es quiescoSession`) for the life of the
 * process. An Expo dev client that has run before relaunches its activity with CLEAR_TASK and an
 * intent of its own, so by the time JS asks, `currentActivity.intent` no longer carries our extras;
 * the agent would then fall back to the build-time port (7357) — wrong for parallel worker N > 0.
 * QuiescoNativeInit feeds it every activity the process creates.
 */
object LaunchParamsStore {
  @Volatile var port: String? = null
    private set
  @Volatile var session: String? = null
    private set
  /** Base64 of the test's launch arguments as JSON (`--es quiescoArgs`, Phase 6.5). */
  @Volatile var args: String? = null
    private set
  /** The deep link to start with (`--es quiescoUrl`, `app.device.relaunch({ url })` with a dev client). */
  @Volatile var url: String? = null
    private set
  @Volatile private var lastActivity: WeakReference<Activity>? = null

  /** The activity created or resumed last, while it lives. */
  val activity: Activity?
    get() = lastActivity?.get()

  fun seen(activity: Activity) {
    lastActivity = WeakReference(activity)
    capture(activity.intent)
  }

  /** Remember the parameters of `intent` when it has them (a newer launch replaces older ones). */
  fun capture(intent: Intent?) {
    val p = intent?.getStringExtra("quiescoPort") ?: return
    port = p
    session = intent.getStringExtra("quiescoSession")
    args = intent.getStringExtra("quiescoArgs")
    url = intent.getStringExtra("quiescoUrl")
  }
}

/** Found by React Native's autolinking (react-native.config.js: e2e builds only). */
class QuiescoNativePackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == NativeQuiescoNativeSpec.NAME) QuiescoNativeModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      NativeQuiescoNativeSpec.NAME to ReactModuleInfo(
        NativeQuiescoNativeSpec.NAME,
        QuiescoNativeModule::class.java.name,
        false, // canOverrideExistingModule
        // Created with React Native's instance, not when JS first asks: the module hands the launch URL
        // over before the bundle runs (QuiescoNativeModule.initialize).
        true, // needsEagerInit
        false, // isCxxModule
        true, // isTurboModule
      )
    )
  }
}
