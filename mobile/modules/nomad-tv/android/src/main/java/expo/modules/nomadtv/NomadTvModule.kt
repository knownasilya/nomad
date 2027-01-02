package expo.modules.nomadtv

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

// Reading aloud on a TV, with the speech engine the TV has (Google's, on most). Each sentence is made
// into a file, not spoken here: TV mode plays it, so pausing, skipping and making the next one ahead
// work as they do on a computer.
class NomadTvModule : Module() {
  private class Job(val file: File, val promise: Promise)

  private var tts: TextToSpeech? = null
  private var ready: Boolean? = null // null while the engine starts
  private val waiting = mutableListOf<(TextToSpeech?) -> Unit>()
  private val jobs = ConcurrentHashMap<String, Job>()

  override fun definition() = ModuleDefinition {
    Name("NomadTv")
    Events("onHeard")

    Function("canListen") { SpeechRecognizer.isRecognitionAvailable(context) }
    Function("listen") { lang: String -> main.post { ear.listen(context, lang) } }
    Function("stopListening") { main.post { ear.stop() } }
    Function("cancelListening") { main.post { ear.cancel() } }

    AsyncFunction("voices") { promise: Promise ->
      withEngine { engine ->
        val list = try { engine?.voices } catch (e: Exception) { null }
        promise.resolve(
          list.orEmpty()
            .filter { !it.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
            .sortedBy { it.name }
            .map { mapOf("id" to it.name, "lang" to it.locale.toLanguageTag()) }
        )
      }
    }

    AsyncFunction("say") { text: String, lang: String, voice: String, speed: Double, promise: Promise ->
      withEngine { engine ->
        if (engine == null) return@withEngine promise.reject(SpeechException("This TV has no voice to read with"))
        val known = if (voice.isEmpty()) null else try { engine.voices?.find { it.name == voice } } catch (e: Exception) { null }
        if (known != null) {
          engine.voice = known
        } else if (engine.setLanguage(Locale.forLanguageTag(lang.ifEmpty { "en" })) < TextToSpeech.LANG_AVAILABLE) {
          return@withEngine promise.reject(SpeechException("This TV’s voice can’t speak this language"))
        }
        engine.setSpeechRate(speed.toFloat())
        val id = UUID.randomUUID().toString()
        val file = File(context.cacheDir, "tv-say-$id.wav")
        jobs[id] = Job(file, promise)
        if (engine.synthesizeToFile(text, Bundle(), file, id) != TextToSpeech.SUCCESS) fail(id, "The voice didn’t start")
      }
    }

    Function("hush") {
      tts?.stop()
      jobs.keys.toList().forEach { fail(it, "Stopped") }
    }

    OnDestroy {
      main.post { ear.cancel() }
      tts?.shutdown()
      tts = null
      ready = null
      jobs.keys.toList().forEach { fail(it, "Stopped") }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val ear = Ear { kind, more -> sendEvent("onHeard", mapOf("kind" to kind) + more) }

  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  // The engine once it has started, or null when this TV has none.
  private fun withEngine(then: (TextToSpeech?) -> Unit) {
    val start = synchronized(waiting) {
      if (ready != null) {
        null
      } else {
        waiting.add(then)
        waiting.size == 1
      }
    }
    if (start == null) return then(if (ready == true) tts else null)
    if (!start) return
    tts = TextToSpeech(context) { status ->
      val all = synchronized(waiting) {
        ready = status == TextToSpeech.SUCCESS
        waiting.toList().also { waiting.clear() }
      }
      tts?.setOnUtteranceProgressListener(listener)
      all.forEach { it(if (ready == true) tts else null) }
    }
  }

  private val listener = object : UtteranceProgressListener() {
    override fun onStart(id: String) {}

    override fun onDone(id: String) {
      val job = jobs.remove(id) ?: return
      try {
        job.promise.resolve(Base64.encodeToString(job.file.readBytes(), Base64.NO_WRAP))
      } catch (e: Exception) {
        job.promise.reject(SpeechException(e.message ?: "The voice made nothing"))
      } finally {
        job.file.delete()
      }
    }

    @Deprecated("Deprecated in Java")
    override fun onError(id: String) = fail(id, "The voice stopped")

    override fun onError(id: String, code: Int) = fail(id, "The voice stopped ($code)")

    override fun onStop(id: String, interrupted: Boolean) = fail(id, "Stopped")
  }

  private fun fail(id: String, why: String) {
    val job = jobs.remove(id) ?: return
    job.file.delete()
    job.promise.reject(SpeechException(why))
  }
}

private class SpeechException(message: String) : CodedException(message)
