package expo.modules.nomadhaptics

import android.content.Context
import android.media.AudioAttributes
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// The phone as a game controller you can feel. A press is the phone's own click where its maker tuned
// one (Android 10), and a few hard milliseconds where not.
class NomadHapticsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val vibrator: Vibrator? by lazy {
    val v = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }
    v?.takeIf { it.hasVibrator() }
  }

  override fun definition() = ModuleDefinition {
    Name("NomadHaptics")

    Function("motor") { mapOf("has" to (vibrator != null), "strengths" to (vibrator?.hasAmplitudeControl() == true)) }

    Function("feel") { kind: String ->
      play(
        when (kind) {
          "release" -> effect(VibrationEffect.EFFECT_TICK, 5, 60)
          "edge" -> effect(VibrationEffect.EFFECT_TICK, 6, 90)
          else -> effect(VibrationEffect.EFFECT_CLICK, 12, 200)
        }
      )
    }

    Function("rumble") { ms: Double, strong: Double ->
      val length = ms.toLong().coerceIn(1, 5000)
      val level = (strong.coerceIn(0.0, 1.0) * 255).toInt()
      if (level > 0) {
        // A motor with one strength would shake a soft rumble as hard as a crash, so that one is shorter.
        if (vibrator?.hasAmplitudeControl() == true) play(VibrationEffect.createOneShot(length, level))
        else play(VibrationEffect.createOneShot((length * strong.coerceIn(0.25, 1.0)).toLong().coerceAtLeast(1), VibrationEffect.DEFAULT_AMPLITUDE))
      }
    }

    Function("stop") { vibrator?.cancel() }

    OnDestroy { vibrator?.cancel() }
  }

  private fun effect(predefined: Int, ms: Long, level: Int): VibrationEffect =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.createPredefined(predefined)
    else VibrationEffect.createOneShot(ms, if (vibrator?.hasAmplitudeControl() == true) level else VibrationEffect.DEFAULT_AMPLITUDE)

  // As a game's, so it's felt with the keyboard's own touch feedback turned off. The Remote screen has its own switch.
  private fun play(effect: VibrationEffect) {
    val v = vibrator ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      v.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_MEDIA))
    } else {
      @Suppress("DEPRECATION")
      v.vibrate(effect, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
    }
  }
}
