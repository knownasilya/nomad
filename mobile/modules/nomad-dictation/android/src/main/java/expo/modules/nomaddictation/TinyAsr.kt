package expo.modules.nomaddictation

import java.io.File

// The Rust library over tinyasr (../../../../../../rust/src/lib.rs). It isn't in the APK: the phone
// downloads the build for its ABI from the app's release (lib/dictationLibrary.ts) into its own
// files and loads it from there. Not thread-safe: Dictation calls it from one thread only.
object TinyAsr {
  @Volatile var loaded: Boolean = false
    private set

  // The ABI this process runs as, which is the library it needs (a 64-bit phone can run the app
  // as 32-bit). null for one there is no build for.
  val abi: String? = when (System.getProperty("os.arch")?.lowercase()) {
    "aarch64", "arm64" -> "arm64-v8a"
    "x86_64", "amd64" -> "x86_64"
    "i386", "i486", "i586", "i686", "x86" -> "x86"
    else -> System.getProperty("os.arch")?.lowercase()?.let { if (it.startsWith("arm")) "armeabi-v7a" else null }
  }

  // Loads the downloaded library; null once it is loaded, else why not. A process loads it once:
  // later calls (a newer file after an update) wait for the app to restart.
  @Synchronized fun load (file: File): String? {
    if (loaded) return null
    if (!file.isFile) return "The dictation library isn't downloaded"
    return try {
      // Read-only, as Android asks of code an app loads from its own files.
      file.setWritable(false, false)
      System.load(file.absolutePath)
      loaded = true
      null
    } catch (e: Throwable) {
      e.message ?: e.toString()
    }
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
