package expo.modules.nomadwebviewwindows

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.webkit.MimeTypeMap
import java.net.HttpURLConnection

// Download link (the link menu's, and the tab menu's for a page that is a file). A web file goes to
// Android's DownloadManager, as a file a page downloads itself does: it carries on with Nomad
// closed, shows its progress in a notification that opens the file, and lands in Download.
//
// The server is asked about the file first (HEAD, or a GET whose body isn't read when it refuses
// that): DownloadManager needs the name up front, and an address alone often doesn't say it.
//
// A drive's file is served by this app on a loopback port, which DownloadManager would wait for a
// network to fetch, so it is copied into Download here.
internal object LinkDownloader {
  private val SCRIPT = Regex("^(php\\d?|aspx?|jsp|cgi|do)$", RegexOption.IGNORE_CASE)
  private val LOOPBACK = Regex("^http://(127\\.0\\.0\\.1|localhost):", RegexOption.IGNORE_CASE)

  // { name, folder, done }: `done` once the file is there, false while Android downloads it.
  fun start (context: Context, src: String, page: String?, userAgent: String?): Map<String, Any> {
    if (!src.startsWith("http://", ignoreCase = true) && !src.startsWith("https://", ignoreCase = true)) throw Problem("This link can’t be downloaded")
    val folder = Environment.DIRECTORY_DOWNLOADS
    if (LOOPBACK.containsMatchIn(src)) {
      val conn = WebFetch.open(src, page, userAgent, "*/*")
      try {
        val name = fileName(conn)
        MediaFiles.write(context, MediaFiles.DOWNLOADS, folder, name, WebFetch.typeOf(conn)) { out -> conn.inputStream.use { it.copyTo(out) } }
          ?: throw Problem("Couldn’t save the file")
        return mapOf("name" to name, "folder" to folder, "done" to true)
      } finally {
        conn.disconnect()
      }
    }

    val conn = try {
      WebFetch.open(src, page, userAgent, "*/*", "HEAD")
    } catch (e: Problem) {
      WebFetch.open(src, page, userAgent, "*/*")
    }
    val name = fileName(conn)
    val type = WebFetch.typeOf(conn)
    // The address that answered, so its cookies are its own: DownloadManager sends the same headers
    // to every address it is redirected to.
    val url = conn.url.toString()
    conn.disconnect()

    val request = DownloadManager.Request(Uri.parse(url))
    WebFetch.headers(url, page, userAgent).forEach { (key, value) -> request.addRequestHeader(key, value) }
    request.setTitle(name)
    if (type != null) request.setMimeType(type)
    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
    request.setDestinationInExternalPublicDir(folder, name)
    val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager ?: throw Problem("Android’s downloads are turned off")
    manager.enqueue(request)
    return mapOf("name" to name, "folder" to folder, "done" to false)
  }

  // The file's own name. One with no extension, or a server script's (download.php), gets the
  // extension of what the server says it is.
  private fun fileName (conn: HttpURLConnection): String {
    val name = WebFetch.cleanName(WebFetch.nameOf(conn) ?: "").ifEmpty { "download" }
    val dot = name.lastIndexOf('.')
    val ext = if (dot > 0) name.substring(dot + 1) else ""
    val script = SCRIPT.matches(ext)
    // "v1.2" has no extension; "song.mp3" has.
    if (!script && ext.length in 1..10 && ext.any { it.isLetter() }) return name.substring(0, dot).take(100) + "." + ext
    val stem = (if (script) name.substring(0, dot) else name).take(100)
    val given = WebFetch.typeOf(conn)?.takeIf { it != "application/octet-stream" }?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
    return if (given.isNullOrEmpty()) stem else "$stem.$given"
  }
}
