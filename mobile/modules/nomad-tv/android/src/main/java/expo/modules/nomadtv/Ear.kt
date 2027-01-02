package expo.modules.nomadtv

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

// One thing said at a time, with the TV's speech recognizer. Main thread only, as it asks for.
// tell: 'ready', 'level' { level }, 'words' { text }, and one 'end' { why? }, always last.
class Ear(private val tell: (String, Map<String, Any>) -> Unit) {
  private var recognizer: SpeechRecognizer? = null

  fun listen(context: Context, lang: String) {
    cancel()
    val r = SpeechRecognizer.createSpeechRecognizer(context)
    recognizer = r
    r.setRecognitionListener(Listener(r))
    r.startListening(
      Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
    )
  }

  fun stop() {
    recognizer?.stopListening()
  }

  fun cancel() {
    val r = recognizer ?: return
    r.cancel()
    end(r, null)
  }

  private fun end(r: SpeechRecognizer, why: String?) {
    if (r !== recognizer) return
    recognizer = null
    r.destroy()
    tell("end", if (why == null) emptyMap() else mapOf("why" to why))
  }

  private inner class Listener(private val r: SpeechRecognizer) : RecognitionListener {
    private var level = 0

    private fun words(results: Bundle?) {
      val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
      if (r === recognizer && text.isNotBlank()) tell("words", mapOf("text" to text))
    }

    override fun onReadyForSpeech(params: Bundle?) {
      if (r === recognizer) tell("ready", emptyMap())
    }

    // About -2 (quiet) to 10 dB, many times a second.
    override fun onRmsChanged(rmsdB: Float) {
      val now = ((rmsdB + 2) / 12 * 10).toInt().coerceIn(0, 10)
      if (now == level || r !== recognizer) return
      level = now
      tell("level", mapOf("level" to now / 10.0))
    }

    override fun onPartialResults(partialResults: Bundle?) = words(partialResults)

    override fun onResults(results: Bundle?) {
      words(results)
      end(r, null)
    }

    override fun onError(error: Int) = end(
      r,
      when (error) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "nothing"
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER -> "network"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
        else -> "failed"
      }
    )

    override fun onBeginningOfSpeech() {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}
    override fun onEvent(eventType: Int, params: Bundle?) {}
  }
}
