package expo.modules.nomaddictation

// The Rust library over tinyasr (../../../../../../rust/src/lib.rs), built for each ABI by this
// module's build.gradle. Not thread-safe: Dictation calls it from one thread only.
object TinyAsr {
  // Why the library didn't load (an ABI the build left out), or null when it did.
  val loadError: String? = try {
    System.loadLibrary("nomaddictation")
    null
  } catch (e: Throwable) {
    e.message ?: e.toString()
  }

  // Loads the recognizer (.tzf) and silero_vad.onnx; throws IllegalStateException with the reason.
  @JvmStatic external fun nativeLoad (asrPath: String, vadPath: String): Long
  // The model's language codes, comma-separated.
  @JvmStatic external fun nativeLangs (handle: Long): String
  // Starts a live session in one language; the number of threads it runs on.
  @JvmStatic external fun nativeStart (handle: Long, lang: String, lowCpu: Boolean): Int
  // 16 kHz mono float audio in; the recognizer's events out, as JSON.
  @JvmStatic external fun nativePush (handle: Long, pcm: FloatArray, n: Int): String
  // Ends the session: its last events.
  @JvmStatic external fun nativeFinish (handle: Long): String
  @JvmStatic external fun nativeCancel (handle: Long)
  @JvmStatic external fun nativeFree (handle: Long)
}
