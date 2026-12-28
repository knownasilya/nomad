// Download link and Save image: from the menu of a link or an image touched and held, and from the
// tab's menu when its page is a file or an image by itself. An image goes to Pictures/Nomad, where
// the gallery finds it; anything else to the Download folder. The fetching and writing are native
// (modules/nomad-webview-windows: ImageSaver.kt, LinkDownloader.kt); these are the rules around it.

/** Stands for the last image touched and held that was a data: URL (often megabytes), kept natively. */
export const HELD_DATA_IMAGE = 'data:'

/** The drive a tab shows through the loopback gateway (components/HyperView.tsx). */
export interface TabDrive { port: number; keyHex: string }

/** A page that is a file by itself: its address, and whether it's an image. */
export interface PageFile { src: string; image: boolean }

const LOOPBACK = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::(\d+))?(?:[/?#]|$)/i

/**
 * The address to download a link from, or null when it can't be: a web address, or a file in the
 * tab's own drive, by its loopback or hyper:// address. Never another loopback port (another drive,
 * the backend's own servers) and never another drive, which this tab isn't serving.
 */
export function linkToDownload (href: unknown, drive?: TabDrive | null): string | null {
  if (typeof href !== 'string') return null
  const loop = LOOPBACK.exec(href)
  if (loop) return drive && Number(loop[1]) === drive.port ? href : null
  if (/^https?:\/\/[^/]/i.test(href)) return href
  const own = drive ? `hyper://${drive.keyHex}/` : null
  if (own && href.toLowerCase().startsWith(own.toLowerCase())) return `http://127.0.0.1:${drive!.port}/${href.slice(own.length)}`
  return null
}

/** The same for an image, which can also be written into the page (data:) or be the held one. */
export function imageToSave (src: unknown, drive?: TabDrive | null): string | null {
  if (src === HELD_DATA_IMAGE) return src
  if (typeof src === 'string' && /^data:image\/[\w.+-]+[;,]/i.test(src)) return src
  return linkToDownload(src, drive)
}

/**
 * Posted by every page as it finishes loading: its address when it is a file by itself (an image, a
 * video, text) and not an HTML page, otherwise null, so the tab's menu offers to save only a file.
 * A string: Hermes keeps no function source.
 */
export const PAGE_FILE_JS = `(function(){
  try {
    var type = String(document.contentType || '').toLowerCase();
    var file = !!type && type !== 'text/html' && type !== 'application/xhtml+xml';
    window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'page-file', src: file ? location.href : null, image: type.indexOf('image/') === 0
    }));
  } catch (e) {}
})(); true;`

/** The file a `page-file` message names, or null (an ordinary page, or nothing that can be saved). */
export function parsePageFile (msg: { src?: unknown; image?: unknown }, drive?: TabDrive | null): PageFile | null {
  const image = msg.image === true
  const src = image ? imageToSave(msg.src, drive) : linkToDownload(msg.src, drive)
  return src ? { src, image } : null
}

/** The toast once it's saved, or once Android has taken the download over. */
export function savedText (result: { name?: string; folder?: string; done?: boolean }, image: boolean): string {
  if (image) return result.folder ? `Image saved to ${result.folder}` : 'Image saved'
  return result.done ? `${result.name || 'File'} saved to Downloads` : `Downloading ${result.name || 'the file'}`
}

/** The toast when it didn't work. The native side only rejects with words meant for the user. */
export function failedText (err: unknown, image: boolean): string {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown }
  if (code === 'ERR_SAVE' && typeof message === 'string' && message) return message
  return image ? 'Couldn’t save the image' : 'Couldn’t download it'
}
