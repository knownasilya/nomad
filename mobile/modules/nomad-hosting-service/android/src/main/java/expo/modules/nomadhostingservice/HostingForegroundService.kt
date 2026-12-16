package expo.modules.nomadhostingservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.net.Uri
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log

// A foreground service with one quiet notification, so Android keeps the app's process (and the
// Bare backend in it) running while the app is off screen. It does no work of its own.
//
// A start can carry a deadline (EXTRA_MAX_MS): the service stops itself then and tells the app
// (onDeadline). JavaScript timers don't run while the app is off screen on Android, so the app
// can't end "a few minutes after leaving the screen" itself.
//
// A tap on the notification opens the app with the start's EXTRA_LINK (nomad-widget://hosting while
// it hosts drives: the Hosting screen lists them and stops each). While it hosts, the notification
// also offers Stop hosting (EXTRA_STOP_HOSTING), which comes back here as ACTION_STOP_HOSTING: the
// request is kept until the app takes it (onStopHosting, takeStopHosting) and the app turns hosting
// off in its backend, then starts or stops the service again with what is left.
class HostingForegroundService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private var running = false
  private var link = ""
  private val deadline = Runnable {
    stopSelf()
    onDeadline?.invoke()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    handler.removeCallbacks(deadline)
    running = false
    super.onDestroy()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP_HOSTING) {
      stopHostingRequested = true
      // Say so at once; the app sets the real text once its backend has stopped.
      if (running) post(STOPPING_TEXT, link, false)
      onStopHosting?.invoke()
      // A tap on an old notification after the service ended: nothing to keep running.
      if (!running) stopSelf()
      return START_NOT_STICKY
    }
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: "Staying connected"
    val maxMs = intent?.getLongExtra(EXTRA_MAX_MS, 0L) ?: 0L
    link = intent?.getStringExtra(EXTRA_LINK) ?: ""
    handler.removeCallbacks(deadline)
    if (maxMs > 0) handler.postDelayed(deadline, maxMs)
    if (!post(text, link, intent?.getBooleanExtra(EXTRA_STOP_HOSTING, false) ?: false)) stopSelf()
    // Nothing to resume after Android kills the process: the app starts it again when it runs.
    return START_NOT_STICKY
  }

  // Show (or change) the notification, as a foreground service. False when Android refused.
  private fun post(text: String, link: String, stopHosting: Boolean): Boolean {
    return try {
      val notification = buildNotification(text, link, stopHosting)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      running = true
      true
    } catch (e: Exception) {
      // Android 12+ can refuse (ForegroundServiceStartNotAllowedException); don't crash the app.
      Log.w("NomadHostingService", "could not go to the foreground", e)
      false
    }
  }

  // Android 15 stops a dataSync service after its daily time; stop quietly rather than crash.
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  private fun buildNotification(text: String, link: String, stopHosting: Boolean): Notification {
    val manager = getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      val channel = NotificationChannel(CHANNEL_ID, "Staying connected", NotificationManager.IMPORTANCE_LOW)
      channel.description = "Shown while Nomad keeps running off screen: hosting drives, or finishing an AI answer."
      channel.setShowBadge(false)
      manager.createNotificationChannel(channel)
    }
    // expo-notifications' icon when the app has one, else a system one (the launcher icon is an
    // adaptive icon, which a status bar can't draw).
    val icon = resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: android.R.drawable.stat_notify_sync
    return Notification.Builder(this, CHANNEL_ID)
      .setContentTitle("Nomad")
      .setContentText(text)
      .setSmallIcon(icon)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_SERVICE)
      .apply { tapIntent(link)?.let { setContentIntent(it) } }
      .apply {
        if (stopHosting) {
          val stop = Intent(this@HostingForegroundService, HostingForegroundService::class.java).setAction(ACTION_STOP_HOSTING)
          val pending = PendingIntent.getService(
            this@HostingForegroundService, 1, stop, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
          )
          addAction(Notification.Action.Builder(null as Icon?, "Stop hosting", pending).build())
        }
      }
      .build()
  }

  // The app's own activity, explicitly (no other app gets the tap), with the nomad-widget:// link
  // the app reads with Linking (mobile/lib/widgetLinks.ts), as the search widget sends them. Only
  // that scheme: anything else opens the app as it is.
  private fun tapIntent(link: String): PendingIntent? {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    val uri = if (link.startsWith("nomad-widget://")) Uri.parse(link) else null
    if (uri != null) {
      launch.setAction(Intent.ACTION_VIEW)
        .setData(uri)
        .setPackage(packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      launch.removeCategory(Intent.CATEGORY_LAUNCHER)
    }
    return PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  companion object {
    const val EXTRA_TEXT = "text"
    const val EXTRA_MAX_MS = "maxMs"
    const val EXTRA_LINK = "link"
    const val EXTRA_STOP_HOSTING = "stopHosting"
    const val ACTION_STOP_HOSTING = "expo.modules.nomadhostingservice.STOP_HOSTING"
    private const val STOPPING_TEXT = "Stopping hosting…"
    // Set by the module while it is loaded.
    var onDeadline: (() -> Unit)? = null
    var onStopHosting: (() -> Unit)? = null
    // Stop hosting was tapped and the app hasn't taken it yet (takeStopHosting).
    @Volatile var stopHostingRequested = false
    private const val CHANNEL_ID = "nomad-staying-connected"
    private const val NOTIFICATION_ID = 4711
  }
}
