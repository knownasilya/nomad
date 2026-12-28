package expo.modules.nomadwebviewwindows

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Environment
import android.util.Base64
import android.webkit.MimeTypeMap
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// Save image (the link menu's, and the tab menu's for a page that is an image): the image goes into
// Pictures/Nomad through MediaFiles, where the gallery and Files find it.
//
// A web image is fetched again the way the page got it (WebFetch). A data: image is decoded. Anything
// else (blob:) can't be saved from here.
internal object ImageSaver {
  private const val FOLDER = "Nomad"
  private const val MAX_BYTES = 100 * 1024 * 1024
  private const val IMAGE_ACCEPT = "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"

  private class Fetched (val bytes: ByteArray, val type: String?, val name: String?)

  fun save (context: Context, src: String, page: String?, userAgent: String?): Map<String, String> {
    val fetched = when {
      src.startsWith("data:", ignoreCase = true) -> fromDataUrl(src)
      src.startsWith("http://", ignoreCase = true) || src.startsWith("https://", ignoreCase = true) -> download(src, page, userAgent)
      else -> throw Problem("This image can’t be saved")
    }
    val type = imageType(fetched) ?: throw Problem("That isn’t an image")
    val name = fileName(fetched.name, type)
    val (uri, folder) = write(context, fetched.bytes, name, type)
    return mapOf("name" to name, "folder" to folder, "uri" to uri.toString())
  }

  // data:[<type>][;base64],<data>
  private fun fromDataUrl (src: String): Fetched {
    val comma = src.indexOf(',')
    if (comma < 0) throw Problem("This image can’t be saved")
    val head = src.substring(5, comma)
    val body = src.substring(comma + 1)
    val bytes = try {
      if (head.endsWith(";base64", ignoreCase = true)) Base64.decode(body, Base64.DEFAULT)
      else (Uri.decode(body) ?: "").toByteArray(Charsets.UTF_8)
    } catch (e: IllegalArgumentException) {
      throw Problem("This image can’t be saved")
    }
    return Fetched(bytes, head.substringBefore(';').trim().ifEmpty { null }, null)
  }

  private fun download (src: String, page: String?, userAgent: String?): Fetched {
    val conn = WebFetch.open(src, page, userAgent, IMAGE_ACCEPT)
    try {
      if (conn.contentLengthLong > MAX_BYTES) throw Problem("The image is too big to save")
      val out = ByteArrayOutputStream()
      conn.inputStream.use { input ->
        val buf = ByteArray(64 * 1024)
        while (true) {
          val n = input.read(buf)
          if (n < 0) break
          if (out.size() + n > MAX_BYTES) throw Problem("The image is too big to save")
          out.write(buf, 0, n)
        }
      }
      return Fetched(out.toByteArray(), WebFetch.typeOf(conn), WebFetch.nameOf(conn))
    } finally {
      conn.disconnect()
    }
  }

  // The bytes' own type when Android can read them (a server often says octet-stream, or the
  // wrong image type), else an SVG by its tag, else what the server said if it's an image.
  private fun imageType (fetched: Fetched): String? {
    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(fetched.bytes, 0, fetched.bytes.size, opts)
    opts.outMimeType?.takeIf { it.startsWith("image/") }?.let { return it.lowercase(Locale.ROOT) }
    val start = String(fetched.bytes, 0, minOf(fetched.bytes.size, 1024), Charsets.UTF_8).trimStart('\uFEFF', ' ', '\n', '\r', '\t')
    if (start.startsWith("<") && start.contains("<svg")) return "image/svg+xml"
    return fetched.type?.lowercase(Locale.ROOT)?.takeIf { it.startsWith("image/") && it != "image/svg+xml" }
  }

  // The name's stem (no folders, no odd characters) with the extension of the image's real type.
  // MediaStore adds " (1)" when the folder already has that name.
  private fun fileName (name: String?, type: String): String {
    val ext = when (type) {
      "image/svg+xml" -> "svg"
      "image/jpeg" -> "jpg"
      else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(type) ?: type.substringAfter('/').filter { it.isLetterOrDigit() }.ifEmpty { "img" }
    }
    var stem = WebFetch.cleanName(name ?: "")
    val dot = stem.lastIndexOf('.')
    if (dot > 0 && stem.length - dot <= 6) stem = stem.substring(0, dot)
    stem = stem.trim(' ', '.', '_').take(80)
    if (stem.isEmpty()) stem = "image-" + SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
    return "$stem.$ext"
  }

  // Pictures, where the gallery looks. A type the Images collection refuses (an SVG on some phones)
  // goes to Download/Nomad instead.
  private fun write (context: Context, bytes: ByteArray, name: String, type: String): Pair<Uri, String> {
    val pictures = "${Environment.DIRECTORY_PICTURES}/$FOLDER"
    val downloads = "${Environment.DIRECTORY_DOWNLOADS}/$FOLDER"
    MediaFiles.write(context, MediaFiles.IMAGES, pictures, name, type) { it.write(bytes) }?.let { return it to pictures }
    MediaFiles.write(context, MediaFiles.DOWNLOADS, downloads, name, type) { it.write(bytes) }?.let { return it to downloads }
    throw Problem("Couldn’t save the image")
  }
}
