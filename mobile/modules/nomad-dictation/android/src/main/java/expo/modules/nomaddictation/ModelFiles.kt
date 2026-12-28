package expo.modules.nomaddictation

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.zip.GZIPInputStream

// The speech models and the dictation library, kept in the app's own files (filesDir/dictation).
// Each is downloaded gzipped, checked against the SHA-256 lib/dictation.ts or lib/dictationLibrary.ts
// pins for it (of the gzipped bytes), and unzipped as it arrives. A file is only ever there whole: it is written
// beside its name and renamed once its hash matches.
class ModelFiles(private val dir: File) {
  class Cancelled : IOException("Download stopped")

  @Volatile private var stopping: String? = null

  fun file (name: String): File = File(dir, safe(name))

  fun has (name: String): Boolean = file(name).isFile

  fun list (): List<String> = dir.listFiles()?.filter { it.isFile && !it.name.endsWith(".part") }?.map { it.name } ?: emptyList()

  fun remove (name: String): Boolean = file(name).delete()

  fun stop (name: String) {
    stopping = safe(name)
  }

  // Downloads `url` to `name`; progress(received, total) about 4 times a second, total from the
  // pinned size when the server gives none.
  fun download (name: String, url: String, sha256: String, bytes: Long, progress: (Long, Long) -> Unit) {
    val target = file(name)
    if (target.isFile) return
    dir.mkdirs()
    val part = File(dir, target.name + ".part")
    if (stopping == target.name) stopping = null
    val conn = (URI(url).toURL().openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 30_000
      instanceFollowRedirects = true
      setRequestProperty("Accept-Encoding", "identity")
    }
    try {
      val code = conn.responseCode
      if (code !in 200..299) throw IOException("The server answered $code")
      val total = conn.contentLengthLong.takeIf { it > 0 } ?: bytes
      val digest = MessageDigest.getInstance("SHA-256")
      var received = 0L
      var last = 0L
      val counted = object : java.io.FilterInputStream(conn.inputStream) {
        override fun read (): Int {
          val b = super.read()
          if (b >= 0) count(1)
          return b
        }
        override fun read (b: ByteArray, off: Int, len: Int): Int {
          val n = super.read(b, off, len)
          if (n > 0) count(n)
          return n
        }
        private fun count (n: Int) {
          received += n
          if (stopping == target.name) throw Cancelled()
          val now = System.currentTimeMillis()
          if (now - last > 250) {
            last = now
            progress(received, total)
          }
        }
      }
      DigestInputStream(counted, digest).use { hashed ->
        // Not closed on its own: closing it would close the stream under it.
        val unzipped = GZIPInputStream(hashed, 64 * 1024)
        FileOutputStream(part).use { out -> unzipped.copyTo(out, 64 * 1024) }
        // The gzip reader can stop before the stream's very end; hash all of it.
        val rest = ByteArray(8192)
        while (hashed.read(rest) >= 0) { }
      }
      val hex = digest.digest().joinToString("") { "%02x".format(it) }
      if (!hex.equals(sha256, ignoreCase = true)) throw IOException("The download didn't match its checksum")
      if (!part.renameTo(target)) throw IOException("Couldn't save the download")
      progress(received, total)
    } catch (e: Throwable) {
      part.delete()
      throw e
    } finally {
      conn.disconnect()
      if (stopping == target.name) stopping = null
    }
  }

  // Only a plain file name, never a path.
  private fun safe (name: String): String {
    require(name.isNotEmpty() && name.matches(Regex("[A-Za-z0-9._-]+")) && !name.startsWith(".")) { "Bad model name" }
    return name
  }
}
