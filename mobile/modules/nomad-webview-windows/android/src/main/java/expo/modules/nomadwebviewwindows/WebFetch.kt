package expo.modules.nomadwebviewwindows

import android.net.Uri
import android.webkit.CookieManager
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

// A reason the user is shown as it is (lib/download.ts failedText).
internal class Problem (message: String) : Exception(message)

// Fetches an address the way the tab's page would: the WebView's cookies for it, the tab's user
// agent, and the page's origin as Referer (Chrome's default policy, and what most hotlink checks
// look at). Redirects are followed by hand, so each address gets its own cookies and never another's.
internal object WebFetch {
  private const val MAX_REDIRECTS = 5
  private const val FAILED = "Couldn’t download it"

  // The headers for `url`, also used for Android's own downloads (LinkDownloader).
  fun headers (url: String, page: String?, userAgent: String?): Map<String, String> {
    val out = mutableMapOf<String, String>()
    if (!userAgent.isNullOrEmpty()) out["User-Agent"] = userAgent
    // Never name an https page to an http address (Chrome doesn't).
    val referer = page?.let { originOf(it) }
    if (referer != null && !(referer.startsWith("https:") && url.startsWith("http:", ignoreCase = true))) out["Referer"] = referer
    CookieManager.getInstance().getCookie(url)?.takeIf { it.isNotEmpty() }?.let { out["Cookie"] = it }
    return out
  }

  // An answered connection (2xx) at the end of the redirects; the caller disconnects it. `conn.url`
  // is the address that answered.
  fun open (src: String, page: String?, userAgent: String?, accept: String, method: String = "GET"): HttpURLConnection {
    var url = URL(src)
    repeat(MAX_REDIRECTS + 1) {
      val conn = url.openConnection() as HttpURLConnection
      var answered = false
      try {
        conn.requestMethod = method
        conn.instanceFollowRedirects = false
        conn.connectTimeout = 15_000
        conn.readTimeout = 30_000
        conn.setRequestProperty("Accept", accept)
        headers(url.toString(), page, userAgent).forEach { (name, value) -> conn.setRequestProperty(name, value) }

        val code = conn.responseCode
        if (code in 300..399) {
          val location = conn.getHeaderField("Location") ?: throw Problem(FAILED)
          url = URL(url, location)
          if (url.protocol != "http" && url.protocol != "https") throw Problem(FAILED)
          return@repeat
        }
        if (code !in 200..299) throw Problem("$FAILED ($code)")
        answered = true
        return conn
      } finally {
        if (!answered) conn.disconnect()
      }
    }
    throw Problem(FAILED)
  }

  fun typeOf (conn: HttpURLConnection): String? =
    conn.contentType?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }

  // The name the server gives the file, else the last part of its address. Not cleaned yet.
  fun nameOf (conn: HttpURLConnection): String? =
    conn.getHeaderField("Content-Disposition")?.let { dispositionName(it) }
      ?: Uri.parse(conn.url.toString()).lastPathSegment?.takeIf { it.isNotBlank() }

  // One file name: no folders, no characters a file system refuses, not hidden, not endless.
  fun cleanName (name: String): String =
    name.substringAfterLast('/').substringAfterLast('\\').replace(Regex("[^\\p{L}\\p{N} ._()+-]+"), "_").trim(' ', '.', '_')

  private fun originOf (page: String): String? = try {
    val u = URL(page)
    if (u.protocol != "http" && u.protocol != "https") null
    else "${u.protocol}://${u.host}${if (u.port >= 0) ":${u.port}" else ""}/"
  } catch (e: Exception) {
    null
  }

  private val DISPOSITION_STAR = Regex("filename\\*\\s*=\\s*UTF-8''([^;]+)", RegexOption.IGNORE_CASE)
  private val DISPOSITION = Regex("filename\\s*=\\s*(?:\"([^\"]*)\"|([^;]+))", RegexOption.IGNORE_CASE)

  private fun dispositionName (header: String): String? {
    DISPOSITION_STAR.find(header)?.let { return Uri.decode(it.groupValues[1].trim()) }
    val m = DISPOSITION.find(header) ?: return null
    return m.groupValues[1].ifEmpty { m.groupValues[2] }.trim().takeIf { it.isNotEmpty() }
  }
}
