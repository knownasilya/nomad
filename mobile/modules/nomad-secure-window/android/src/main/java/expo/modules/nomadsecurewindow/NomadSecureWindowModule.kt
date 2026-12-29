package expo.modules.nomadsecurewindow

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.view.WindowManager
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

// The Passwords screen on the phone (mobile/components/Passwords.tsx) and its copied passwords.
//
// setSecure sets FLAG_SECURE on the activity's window: no screenshots, no screen recording, and a
// blank card in the recent apps view. A React Native Modal is a Dialog with a window of its own,
// and ReactModalHostView copies FLAG_SECURE from the activity's window when it makes that Dialog,
// so the flag has to be on before the Passwords Modal (and any sheet in it) opens. An Alert's
// window doesn't copy it, so the screen shows a password in a sheet, never in an Alert.
//
// copySensitive puts the text on the clipboard with EXTRA_IS_SENSITIVE (Android 13+ hides it in
// the copy preview; Gboard reads the same extra on older versions and keeps it out of its
// clipboard history), under a label of its own, and clears it after a while if the clipboard still
// holds that label. In the background Android 10+ hides the clipboard from the app, so a clip it
// can't read is cleared too: leaving a password there is worse than clearing something else.
class NomadSecureWindowModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var pendingClear: Runnable? = null

  override fun definition() = ModuleDefinition {
    Name("NomadSecureWindow")

    AsyncFunction("setSecure") { on: Boolean ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction false
      if (on) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("copySensitive") { text: String, clearAfterMs: Double ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        ?: return@AsyncFunction false
      val label = "Nomad password " + UUID.randomUUID().toString()
      val clip = ClipData.newPlainText(label, text)
      clip.description.extras = PersistableBundle().apply {
        putBoolean(if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE", true)
      }
      clipboard.setPrimaryClip(clip)
      pendingClear?.let { main.removeCallbacks(it) }
      val clear = Runnable {
        pendingClear = null
        val now = try { clipboard.primaryClipDescription } catch (e: Exception) { null }
        if (now == null || now.label?.toString() == label) clearClip(clipboard)
      }
      pendingClear = clear
      main.postDelayed(clear, clearAfterMs.toLong().coerceIn(1_000L, 10 * 60_000L))
      true
    }.runOnQueue(Queues.MAIN)

    OnDestroy {
      // The app is going: clear now rather than leave the password behind.
      pendingClear?.let { main.removeCallbacks(it); it.run() }
    }
  }

  private fun clearClip (clipboard: ClipboardManager) {
    try {
      if (Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip()
      else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
    } catch (e: Exception) {}
  }
}
