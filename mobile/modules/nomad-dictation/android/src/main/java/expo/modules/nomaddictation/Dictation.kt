package expo.modules.nomaddictation

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

// Live dictation: records the microphone at 16 kHz and feeds it to tinyasr as it comes, sending
// the recognizer's words to JS. Everything that touches tinyasr runs on one thread of its own
// (tinyasr isn't thread-safe; its own worker threads start from this one and share its cores).
// The model stays loaded for a few minutes after a session, so the next one starts at once.
//
// `audio` is where the samples come from: the microphone in the app, a file in tests.
class Dictation(
  private val emit: (String, Map<String, Any?>) -> Unit,
  private val audio: () -> AudioSource = { MicSource() }
) {
  interface AudioSource {
    // Fills `buf` with up to `buf.size` samples; how many, or -1 when it can't record.
    fun read (buf: FloatArray): Int
    fun close ()
  }

  companion object {
    const val SAMPLE_RATE = 16_000
    // 100 ms of audio per push.
    const val CHUNK = SAMPLE_RATE / 10
    // A session ends by itself after this long.
    const val MAX_MS = 10 * 60 * 1000L
    // The model is unloaded this long after the last session.
    const val KEEP_MS = 3 * 60 * 1000L
  }

  private val exec = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "nomad-dictation").apply { priority = Thread.MAX_PRIORITY } }

  // How the running session should end: null while it runs, "finish" (keep its last words) or "cancel".
  @Volatile private var ending: String? = null
  @Volatile var running: String? = null
    private set

  private var handle = 0L
  private var loaded: String? = null
  private var unload: ScheduledFuture<*>? = null

  // Starts a session `id`: loads the model at `asrPath` (if another is loaded, that one goes),
  // then records until stop(). Events, each with the session's id:
  //   onDictationStart { id, threads, lang }   recording, words come next
  //   onDictationWords { id, events, level }   the recognizer's events (JSON) and the level, 0..1
  //   onDictationEnd { id, reason }            "stopped", "cancelled", "limit", "error"
  //   onDictationError { id, message }         before an end with reason "error"
  fun start (id: String, asrPath: String, vadPath: String, lang: String) {
    // A session still running sees it isn't `running` any more and is cancelled.
    ending = null
    running = id
    exec.execute { run(id, asrPath, vadPath, lang) }
  }

  fun stop (id: String?, cancel: Boolean = false) {
    if (id != null && running != id) return
    ending = if (cancel) "cancel" else "finish"
  }

  fun destroy () {
    ending = "cancel"
    exec.execute { free() }
    exec.shutdown()
  }

  private fun run (id: String, asrPath: String, vadPath: String, lang: String) {
    unload?.cancel(false)
    var source: AudioSource? = null
    var reason = "stopped"
    try {
      TinyAsr.loadError?.let { throw IllegalStateException("Dictation isn't built for this phone: $it") }
      if (loaded != asrPath) {
        free()
        handle = TinyAsr.nativeLoad(asrPath, vadPath)
        loaded = asrPath
      }
      if (running != id || ending == "cancel") {
        reason = "cancelled"
        return
      }
      val threads = TinyAsr.nativeStart(handle, lang, false)
      source = audio()
      emit("onDictationStart", mapOf("id" to id, "threads" to threads, "lang" to lang))
      val buf = FloatArray(CHUNK)
      val began = System.currentTimeMillis()
      while (true) {
        // A newer session started: this one goes without its last words.
        val how = if (running != id) "cancel" else ending
        if (how != null) {
          if (how == "cancel") {
            TinyAsr.nativeCancel(handle)
            reason = "cancelled"
          } else {
            emit("onDictationWords", mapOf("id" to id, "events" to TinyAsr.nativeFinish(handle), "level" to 0.0))
          }
          break
        }
        if (System.currentTimeMillis() - began > MAX_MS) {
          emit("onDictationWords", mapOf("id" to id, "events" to TinyAsr.nativeFinish(handle), "level" to 0.0))
          reason = "limit"
          break
        }
        val n = source.read(buf)
        if (n < 0) throw IllegalStateException("The microphone stopped")
        if (n == 0) continue
        val events = TinyAsr.nativePush(handle, buf, n)
        emit("onDictationWords", mapOf("id" to id, "events" to events, "level" to rms(buf, n)))
      }
    } catch (e: Throwable) {
      reason = "error"
      if (handle != 0L) TinyAsr.nativeCancel(handle)
      emit("onDictationError", mapOf("id" to id, "message" to (e.message ?: e.toString())))
    } finally {
      try { source?.close() } catch (_: Throwable) { }
      if (running == id) running = null
      emit("onDictationEnd", mapOf("id" to id, "reason" to reason))
      unload = exec.schedule({ if (running == null) free() }, KEEP_MS, TimeUnit.MILLISECONDS)
    }
  }

  private fun free () {
    if (handle != 0L) TinyAsr.nativeFree(handle)
    handle = 0L
    loaded = null
  }

  private fun rms (buf: FloatArray, n: Int): Double {
    var s = 0.0
    for (i in 0 until n) s += buf[i] * buf[i]
    return sqrt(s / n)
  }

  // The microphone, as speech recognition hears it (Android's VOICE_RECOGNITION source: no
  // automatic gain games), 16 kHz mono float, or 16-bit converted where a phone has no float.
  @SuppressLint("MissingPermission") // NomadDictationModule checks it before starting
  class MicSource : AudioSource {
    private val float: Boolean
    private val rec: AudioRecord
    private var shorts = ShortArray(0)

    init {
      var r = open(AudioFormat.ENCODING_PCM_FLOAT)
      var f = true
      if (r == null) {
        r = open(AudioFormat.ENCODING_PCM_16BIT)
        f = false
      }
      rec = r ?: throw IllegalStateException("Couldn't open the microphone")
      float = f
      rec.startRecording()
      if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
        rec.release()
        throw IllegalStateException("The microphone is busy")
      }
    }

    private fun open (encoding: Int): AudioRecord? {
      val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, encoding)
      if (min <= 0) return null
      val bytesPerSample = if (encoding == AudioFormat.ENCODING_PCM_FLOAT) 4 else 2
      val size = maxOf(min, CHUNK * bytesPerSample * 4)
      val r = try {
        AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, encoding, size)
      } catch (_: Exception) {
        return null
      }
      if (r.state != AudioRecord.STATE_INITIALIZED) {
        r.release()
        return null
      }
      return r
    }

    override fun read (buf: FloatArray): Int {
      if (float) return rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING).let { if (it < 0) -1 else it }
      if (shorts.size < buf.size) shorts = ShortArray(buf.size)
      val n = rec.read(shorts, 0, buf.size, AudioRecord.READ_BLOCKING)
      if (n < 0) return -1
      for (i in 0 until n) buf[i] = shorts[i] / 32768f
      return n
    }

    override fun close () {
      try { rec.stop() } catch (_: Throwable) { }
      rec.release()
    }
  }
}
