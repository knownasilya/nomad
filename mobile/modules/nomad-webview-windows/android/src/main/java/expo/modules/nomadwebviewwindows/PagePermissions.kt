package expo.modules.nomadwebviewwindows

import android.Manifest
import android.webkit.PermissionRequest

// What a page in a popup window may ask for, and the words the prompt uses. A popup's WebView is
// our own (PopupWindow), not react-native-webview's, so nothing answered its onPermissionRequest and
// Chromium denied every microphone and camera request without asking: a site's dictation said "allow
// your browser to access the microphone in system settings".
//
// The popup asks the user, naming the site, then asks Android for the app's own permission when
// Nomad doesn't have it yet. Anything else a page asks for (protected media, MIDI) is still denied.
internal object PagePermissions {
  // One thing the page asked for: the WebView's resource, Android's permission, and its name.
  data class Ask (val resource: String, val permission: String, val word: String)

  private val KNOWN = listOf(
    Ask(PermissionRequest.RESOURCE_AUDIO_CAPTURE, Manifest.permission.RECORD_AUDIO, "microphone"),
    Ask(PermissionRequest.RESOURCE_VIDEO_CAPTURE, Manifest.permission.CAMERA, "camera")
  )

  // The requested resources Nomad can ask about, camera first ("camera and microphone").
  fun asks (resources: Array<String>?): List<Ask> {
    val wanted = resources?.toSet() ?: return emptyList()
    return KNOWN.filter { it.resource in wanted }.sortedBy { if (it.word == "camera") 0 else 1 }
  }

  // "duck.ai wants to use your microphone".
  fun title (host: String, asks: List<Ask>): String {
    val words = asks.map { it.word }
    val what = if (words.size > 1) words.dropLast(1).joinToString(", ") + " and " + words.last() else words.firstOrNull() ?: "device"
    return "$host wants to use your $what"
  }
}
