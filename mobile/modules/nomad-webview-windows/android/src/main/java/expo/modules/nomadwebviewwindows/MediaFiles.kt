package expo.modules.nomadwebviewwindows

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import java.io.OutputStream

// Adds a file to the phone's shared folders through MediaStore. Android 10+ (the app's minSdk) needs
// no storage permission for files an app adds there itself.
internal object MediaFiles {
  const val IMAGES = "images"
  const val DOWNLOADS = "downloads"

  // The new file, or null when the collection refuses the type. MediaStore adds " (1)" to a name
  // the folder already has, and shows the file to other apps only once it is all there.
  fun write (context: Context, collection: String, folder: String, name: String, type: String?, body: (OutputStream) -> Unit): Uri? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw Problem("Saving files needs Android 10 or newer")
    val target = if (collection == IMAGES) MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    else MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      if (type != null) put(MediaStore.MediaColumns.MIME_TYPE, type)
      put(MediaStore.MediaColumns.RELATIVE_PATH, folder)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = try {
      resolver.insert(target, values)
    } catch (e: IllegalArgumentException) {
      null
    } ?: return null
    try {
      val out = resolver.openOutputStream(uri) ?: throw Problem("Couldn’t save the file")
      out.use { body(it) }
      resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    } catch (e: Exception) {
      try {
        resolver.delete(uri, null, null)
      } catch (_: Exception) {}
      throw e
    }
    return uri
  }
}
