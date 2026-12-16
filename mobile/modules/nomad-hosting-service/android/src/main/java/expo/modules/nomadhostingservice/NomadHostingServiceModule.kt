package expo.modules.nomadhostingservice

import android.content.Context
import android.content.Intent
import android.util.Log
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Starts and stops HostingForegroundService for mobile/lib/hostingService.ts, which decides when
// the app needs to keep running off screen (hosted drives, an AI turn, the few minutes after the
// user switches apps). Without it Android freezes the process soon after it leaves the screen, and
// the Bare backend's connections (the AI Bridge to the computer, the Inbox's mailbox) drop.
class NomadHostingServiceModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("NomadHostingService")

    // The service stopped itself at the deadline a start gave it; the notification's Stop hosting
    // was tapped (the app takes it with takeStopHosting).
    Events("onDeadline", "onStopHosting")

    OnCreate {
      HostingForegroundService.onDeadline = { sendEvent("onDeadline", mapOf<String, Any>()) }
      HostingForegroundService.onStopHosting = { sendEvent("onStopHosting", mapOf<String, Any>()) }
    }

    OnDestroy {
      HostingForegroundService.onDeadline = null
      HostingForegroundService.onStopHosting = null
    }

    // Start the service, or change its notification's text and deadline if it runs (maxMs 0: no
    // deadline). `link`: the nomad-widget:// link a tap on it opens. `stopHosting`: offer Stop
    // hosting. Returns false when Android refused (an app in the background may not start one,
    // past a few seconds after it left the screen); the caller carries on, the app is simply
    // frozen sooner.
    Function("start") { text: String, maxMs: Double, link: String, stopHosting: Boolean ->
      val intent = Intent(context, HostingForegroundService::class.java)
        .putExtra(HostingForegroundService.EXTRA_TEXT, text)
        .putExtra(HostingForegroundService.EXTRA_MAX_MS, maxMs.toLong())
        .putExtra(HostingForegroundService.EXTRA_LINK, link)
        .putExtra(HostingForegroundService.EXTRA_STOP_HOSTING, stopHosting)
      try {
        context.startForegroundService(intent)
        true
      } catch (e: Exception) {
        Log.w(TAG, "could not start the foreground service", e)
        false
      }
    }

    // Whether the notification's Stop hosting was tapped since the last call; forgets it.
    Function("takeStopHosting") {
      val asked = HostingForegroundService.stopHostingRequested
      HostingForegroundService.stopHostingRequested = false
      asked
    }

    Function("stop") {
      try {
        context.stopService(Intent(context, HostingForegroundService::class.java))
      } catch (e: Exception) {
        Log.w(TAG, "could not stop the foreground service", e)
      }
      Unit
    }
  }

  companion object {
    private const val TAG = "NomadHostingService"
  }
}
