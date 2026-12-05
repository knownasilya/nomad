package expo.modules.nomadbrowserintents

import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Nomad as an everyday browser on Android. app.json gives the main activity intent filters for
// http(s) links (so Android offers Nomad as the default browser), ACTION_SEND text ("Share →
// Nomad") and ACTION_PROCESS_TEXT ("Nomad" in another app's text selection menu). Links reach the
// app through Linking; the two text actions carry no URI, so this module hands their text over:
// the one Nomad started with (takeLaunchText, once) and any that comes while it runs (onText).
class NomadBrowserIntentsModule : Module() {
  override fun definition () = ModuleDefinition {
    Name("NomadBrowserIntents")

    Events("onText")

    Function("takeLaunchText") {
      val intent = appContext.currentActivity?.intent ?: return@Function null
      if (intent.getBooleanExtra(TAKEN, false)) return@Function null
      val text = textOf(intent) ?: return@Function null
      // Once: a reload of the JS (or the browser screen mounting again) must not open it again.
      intent.putExtra(TAKEN, true)
      text
    }

    OnNewIntent { intent ->
      val text = textOf(intent) ?: return@OnNewIntent
      intent.putExtra(TAKEN, true)
      sendEvent("onText", text)
    }

    Function("isDefaultBrowser") {
      val roles = roleManager() ?: return@Function false
      try {
        roles.isRoleAvailable(RoleManager.ROLE_BROWSER) && roles.isRoleHeld(RoleManager.ROLE_BROWSER)
      } catch (e: Exception) {
        false
      }
    }

    // RoleManager's request must be started for a result (Android checks who asked), so it goes
    // through the activity. Android shows nothing once the user has said no twice: the caller then
    // opens the default apps settings.
    Function("requestDefaultBrowser") {
      val activity = appContext.currentActivity ?: return@Function false
      val roles = roleManager() ?: return@Function false
      try {
        if (!roles.isRoleAvailable(RoleManager.ROLE_BROWSER) || roles.isRoleHeld(RoleManager.ROLE_BROWSER)) return@Function false
        activity.startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_BROWSER), REQUEST_BROWSER_ROLE)
        true
      } catch (e: Exception) {
        Log.w(TAG, "Couldn't ask for the browser role", e)
        false
      }
    }
  }

  private fun roleManager (): RoleManager? {
    val context: Context = appContext.reactContext ?: return null
    return context.getSystemService(RoleManager::class.java)
  }

  companion object {
    private const val TAG = "NomadBrowserIntents"
    private const val TAKEN = "expo.modules.nomadbrowserintents.TAKEN"
    private const val REQUEST_BROWSER_ROLE = 4317
    private const val MAX_TEXT = 20000

    // { kind, text, subject } for a share or a text selection, null for any other intent.
    internal fun textOf (intent: Intent): Map<String, Any>? {
      val kind: String
      val text: String?
      when (intent.action) {
        Intent.ACTION_SEND -> {
          if (intent.type?.startsWith("text/") != true) return null
          kind = "share"
          text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        }
        Intent.ACTION_PROCESS_TEXT -> {
          kind = "select"
          text = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()
        }
        else -> return null
      }
      val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
      if (text.isNullOrBlank() && subject.isNullOrBlank()) return null
      val out = mutableMapOf<String, Any>("kind" to kind, "text" to (text ?: "").take(MAX_TEXT))
      if (!subject.isNullOrBlank()) out["subject"] = subject.take(MAX_TEXT)
      return out
    }
  }
}
