package expo.modules.nomadhostingservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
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
class HostingForegroundService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private val deadline = Runnable {
    stopSelf()
    onDeadline?.invoke()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    handler.removeCallbacks(deadline)
    super.onDestroy()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: "Staying connected"
    val maxMs = intent?.getLongExtra(EXTRA_MAX_MS, 0L) ?: 0L
    handler.removeCallbacks(deadline)
    if (maxMs > 0) handler.postDelayed(deadline, maxMs)
    try {
      val notification = buildNotification(text)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: Exception) {
      // Android 12+ can refuse (ForegroundServiceStartNotAllowedException); don't crash the app.
      Log.w("NomadHostingService", "could not go to the foreground", e)
      stopSelf()
    }
    // Nothing to resume after Android kills the process: the app starts it again when it runs.
    return START_NOT_STICKY
  }

  // Android 15 stops a dataSync service after its daily time; stop quietly rather than crash.
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  private fun buildNotification(text: String): Notification {
    val manager = getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      val channel = NotificationChannel(CHANNEL_ID, "Staying connected", NotificationManager.IMPORTANCE_LOW)
      channel.description = "Shown while Nomad keeps running off screen: hosting drives, or finishing an AI answer."
      channel.setShowBadge(false)
      manager.createNotificationChannel(channel)
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val tap = launch?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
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
      .apply { if (tap != null) setContentIntent(tap) }
      .build()
  }

  companion object {
    const val EXTRA_TEXT = "text"
    const val EXTRA_MAX_MS = "maxMs"
    // Set by the module while it is loaded.
    var onDeadline: (() -> Unit)? = null
    private const val CHANNEL_ID = "nomad-staying-connected"
    private const val NOTIFICATION_ID = 4711
  }
}
