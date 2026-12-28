package expo.modules.nomaddictation

import android.Manifest
import android.content.pm.PackageManager
import android.os.LocaleList
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.Executors

// Dictation on the phone (lib/dictation.ts says which model holds a language and where it comes
// from). JS asks for the microphone permission (PermissionsAndroid) before start().
class NomadDictationModule : Module() {
  private var engine: Dictation? = null
  private var files: ModelFiles? = null
  private val downloads = Executors.newSingleThreadExecutor { r -> Thread(r, "nomad-dictation-download") }

  private fun files (): ModelFiles {
    files?.let { return it }
    val context = appContext.reactContext ?: throw CodedException("ERR_NO_CONTEXT", "The app isn't ready", null)
    return ModelFiles(File(context.filesDir, "dictation")).also { files = it }
  }

  private fun engine (): Dictation =
    engine ?: Dictation({ name, body -> sendEvent(name, body) }).also { engine = it }

  override fun definition () = ModuleDefinition {
    Name("NomadDictation")

    Events("onDictationStart", "onDictationWords", "onDictationEnd", "onDictationError", "onModelDownload")

    // The ABI whose library this phone needs ("arm64-v8a"), or null.
    Function("abi") { TinyAsr.abi }

    // Loads the downloaded library file `name`: null once it is loaded, else why not.
    Function("loadLibrary") { name: String -> TinyAsr.load(files().file(name)) }

    Function("libraryLoaded") { TinyAsr.loaded }

    // The phone's languages, most preferred first, as BCP 47 tags ("en-US", "ru-RU").
    Function("locales") { LocaleList.getDefault().toLanguageTags().split(",").filter { it.isNotEmpty() } }

    // The model files on the phone, by name.
    Function("installed") { files().list() }

    AsyncFunction("download") { name: String, url: String, sha256: String, bytes: Double, promise: Promise ->
      val store = files()
      downloads.execute {
        try {
          store.download(name, url, sha256, bytes.toLong()) { received, total ->
            sendEvent("onModelDownload", mapOf("name" to name, "received" to received.toDouble(), "total" to total.toDouble()))
          }
          promise.resolve(null)
        } catch (e: ModelFiles.Cancelled) {
          promise.reject(CodedException("ERR_CANCELLED", "Download stopped", e))
        } catch (e: Throwable) {
          promise.reject(CodedException("ERR_DOWNLOAD", e.message ?: "The download failed", e))
        }
      }
    }

    Function("stopDownload") { name: String -> files().stop(name) }

    Function("remove") { name: String -> files().remove(name) }

    // Starts session `id` with the model file `model` (and `vad`) in language `lang`. Its events
    // carry the id; a newer start ends any older session.
    Function("start") { id: String, model: String, vad: String, lang: String ->
      val context = appContext.reactContext ?: throw CodedException("ERR_NO_CONTEXT", "The app isn't ready", null)
      if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        throw CodedException("ERR_PERMISSION", "Nomad can't use the microphone", null)
      }
      val store = files()
      if (!store.has(model) || !store.has(vad)) throw CodedException("ERR_NO_MODEL", "The speech model isn't downloaded", null)
      engine().start(id, store.file(model).path, store.file(vad).path, lang)
    }

    // Ends session `id` (any session for null): `cancel` drops the words not final yet.
    Function("stop") { id: String?, cancel: Boolean -> engine?.stop(id, cancel) }

    // The microphone can't record off screen, so a session ends with what it heard.
    OnActivityEntersBackground {
      engine?.stop(null, false)
    }

    OnDestroy {
      engine?.destroy()
      engine = null
      downloads.shutdownNow()
    }
  }
}
