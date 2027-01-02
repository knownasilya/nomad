// The Assets rules the phone's screens need (ADR-0044): a copy of the parts of shared/assets.mjs
// that the Metro bundle can't reach (it doesn't see the repo's shared/). tests/unit/asset-rules.test.js
// checks that the two agree. Change both together.

export const MAX_BYTES = 20 * 1024 * 1024 * 1024
export const MAX_SIDE = 2560
export const THUMB_SIDE = 480
export const QUALITY = 0.85
export const THUMB_QUALITY = 0.75
export const MAX_THUMB_BYTES = 400 * 1024
export const MAX_CAPTION = 500
export const MAX_NAME = 120
// One add at a time from a picker.
export const MAX_BATCH = 30
// How much of a text file a preview shows.
export const MAX_TEXT_PREVIEW = 512 * 1024


const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', svg: 'image/svg+xml', heic: 'image/heic', heif: 'image/heif', ico: 'image/x-icon', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg', mkv: 'video/x-matroska', '3gp': 'video/3gpp',
  mts: 'video/mp2t', m2ts: 'video/mp2t', avi: 'video/x-msvideo', mpg: 'video/mpeg', mpeg: 'video/mpeg', wmv: 'video/x-ms-wmv',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus', flac: 'audio/flac', weba: 'audio/webm',
  pdf: 'application/pdf',
  md: 'text/markdown', markdown: 'text/markdown',
  txt: 'text/plain', log: 'text/plain', text: 'text/plain',
  csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', yaml: 'application/yaml', yml: 'application/yaml',
  xml: 'application/xml', ics: 'text/calendar', vcf: 'text/vcard', srt: 'text/plain', vtt: 'text/vtt',
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', ts: 'text/x-typescript',
  tsx: 'text/x-typescript', jsx: 'text/javascript', py: 'text/x-python', rb: 'text/x-ruby', go: 'text/x-go', rs: 'text/x-rust',
  java: 'text/x-java', kt: 'text/x-kotlin', swift: 'text/x-swift', c: 'text/x-c', h: 'text/x-c', cpp: 'text/x-c++', sh: 'text/x-shellscript',
  sql: 'application/sql', toml: 'application/toml', ini: 'text/plain',
  zip: 'application/zip', gz: 'application/gzip', tgz: 'application/gzip', tar: 'application/x-tar', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', rtf: 'application/rtf',
  epub: 'application/epub+zip', mobi: 'application/x-mobipocket-ebook', prc: 'application/x-mobipocket-ebook',
  azw: 'application/vnd.amazon.ebook', azw3: 'application/vnd.amazon.mobi8-ebook',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', obj: 'model/obj', stl: 'model/stl', ply: 'model/x-ply', fbx: 'model/x-fbx', '3mf': 'model/3mf',
}

const HTML_EXT = new Set(['html', 'htm', 'xhtml'])
const CODE_EXT = new Set(['css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'sh', 'sql', 'toml', 'xml', 'yaml', 'yml', 'ini'])
const DATA_EXT = new Set(['json', 'csv', 'tsv', 'ics', 'vcf'])
const ARCHIVE_EXT = new Set(['zip', 'gz', 'tgz', 'tar', '7z', 'rar'])
const DOCUMENT_EXT = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'rtf'])
const BOOK_EXT = new Set(['epub', 'mobi', 'prc', 'azw', 'azw3'])
// 3D models the viewer draws (app/userland/assets/js/model/): glTF (binary or JSON with its buffers
// inside), OBJ, STL, PLY, FBX and 3MF.
export const MODEL_EXT = new Set(['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx', '3mf'])

export function extOf (name: string) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''))
  return m ? m[1].toLowerCase() : ''
}

const MIME_RE = /^[a-z]+\/[a-z0-9][a-z0-9.+-]{0,100}$/

// A file's type: the one it came with when it looks like one, else from its extension.
export function mimeOf (name: string, given = '') {
  const g = String(given || '').toLowerCase().split(';')[0].trim()
  const fromExt = EXT_MIME[extOf(name)]
  if (g && MIME_RE.test(g) && g !== 'application/octet-stream') {
    // A browser says text/plain for a .md, and some pickers say application/json for .geojson: the
    // extension knows better for text.
    if (fromExt && (g === 'text/plain' || g === 'text/x-markdown')) return fromExt
    return g
  }
  return fromExt || 'application/octet-stream'
}

// What a file is, for the icon, the filter and the preview: image, video, audio, pdf, book (an
// e-book: EPUB or MOBI), model (a 3D model), markdown, html (a web page, shown in a sandbox), code,
// data, text, document, archive, other.
export const KINDS = ['image', 'video', 'audio', 'pdf', 'book', 'model', 'markdown', 'html', 'code', 'data', 'text', 'document', 'archive', 'other']
export function kindOf (mime: string, name = '') {
  const m = String(mime || '').toLowerCase()
  const ext = extOf(name)
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('video/')) return 'video'
  if (m.startsWith('audio/')) return 'audio'
  if (m === 'application/pdf') return 'pdf'
  if (BOOK_EXT.has(ext) || m === 'application/epub+zip' || m === 'application/x-mobipocket-ebook' || m.startsWith('application/vnd.amazon.')) return 'book'
  // By its extension first: a picker says application/json for a .gltf, text/plain for an .obj.
  if (MODEL_EXT.has(ext) || m.startsWith('model/')) return 'model'
  if (m === 'text/markdown' || ext === 'md' || ext === 'markdown') return 'markdown'
  if (HTML_EXT.has(ext) || m === 'text/html' || m === 'application/xhtml+xml') return 'html'
  if (DATA_EXT.has(ext) || m === 'application/json' || m === 'text/csv') return 'data'
  if (CODE_EXT.has(ext)) return 'code'
  if (m.startsWith('text/')) return 'text'
  if (DOCUMENT_EXT.has(ext)) return 'document'
  if (ARCHIVE_EXT.has(ext) || /zip|tar|gzip|compressed|rar/.test(m)) return 'archive'
  return 'other'
}

// Kinds a thumbnail can be made for: a picture, a frame of a video, the cover in a song's tags, a PDF's first page, a book's
// cover, a 3D model drawn from the front and a little above.
export const THUMB_KINDS = ['image', 'video', 'audio', 'pdf', 'book', 'model']

// An Asset with no thumbnail that one could be made for (shared/assets.mjs needsThumb).
export function needsThumb (rec: { thumb?: boolean, kind?: string, mime?: string, name?: string } | null | undefined) {
  return !!rec && !rec.thumb && THUMB_KINDS.includes(rec.kind || kindOf(rec.mime || '', rec.name || ''))
}

// Kinds whose preview is the file's text.
export function isTextKind (kind: string) {
  return kind === 'markdown' || kind === 'code' || kind === 'data' || kind === 'text'
}

// Kinds the viewer draws from their text and can also show as source (Preview / Source).
export function hasSource (kind: string) {
  return kind === 'markdown' || kind === 'html'
}

// An HTML file's preview runs sandboxed under this policy (shared/assets.mjs explains it).
export const HTML_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: data:",
  "style-src 'unsafe-inline' blob: data:",
  'img-src data: blob: https://tile.openstreetmap.org',
  'font-src data: blob:',
  'media-src data: blob:',
  'worker-src blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

// The most of an HTML file the preview draws.
export const MAX_HTML_PREVIEW = 16 * 1024 * 1024

// An HTML file with HTML_PREVIEW_CSP first in it, after its doctype, for the WebView.
export function withPreviewCsp (html: string) {
  const text = String(html || '')
  const meta = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`
  const m = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(text)
  return m ? m[0] + meta + text.slice(m[0].length) : '<!doctype html>' + meta + text
}

// A Font Awesome 5 (solid) icon for each kind, the same on desktop and the phone.
export const KIND_ICONS: Record<string, string> = {
  image: 'image',
  video: 'film',
  audio: 'music',
  pdf: 'file-pdf',
  book: 'book',
  model: 'cube',
  markdown: 'file-alt',
  html: 'globe',
  code: 'file-code',
  data: 'table',
  text: 'file-alt',
  document: 'file-word',
  archive: 'file-archive',
  other: 'file',
}

export const KIND_LABELS: Record<string, string> = {
  image: 'Picture',
  video: 'Video',
  audio: 'Audio',
  pdf: 'PDF',
  book: 'Book',
  model: '3D model',
  markdown: 'Markdown',
  html: 'Web page',
  code: 'Code',
  data: 'Data',
  text: 'Text',
  document: 'Document',
  archive: 'Archive',
  other: 'File',
}

// The filters above the grid: [{ id, label, kinds }]. 'all' has every kind.
export const FILTERS = [
  { id: 'all', label: 'All', kinds: KINDS },
  { id: 'media', label: 'Photos & videos', kinds: ['image', 'video'] },
  { id: 'docs', label: 'Documents', kinds: ['pdf', 'book', 'markdown', 'html', 'code', 'data', 'text', 'document'] },
  { id: 'audio', label: 'Audio', kinds: ['audio'] },
  { id: 'other', label: 'Other', kinds: ['model', 'archive', 'other'] },
]

// A file name with no folders or control characters, at most MAX_NAME, keeping its extension.
export function cleanName (name: string, fallback = 'Untitled') {
  let s = String(name || '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s || s === '.' || s === '..') s = fallback
  if (s.length > MAX_NAME) {
    const ext = extOf(s)
    s = ext ? s.slice(0, MAX_NAME - ext.length - 1).trimEnd() + '.' + ext : s.slice(0, MAX_NAME)
  }
  return s
}


// EXIF's DateTimeOriginal ('2026:11:05 14:03:22', no zone) as an ISO time, read as this Device's
// local time, or null.
export function exifTime (s: string) {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s || ''))
  if (!m) return null
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  return Number.isFinite(d.getTime()) && +m[1] > 1990 ? d.toISOString() : null
}


export function formatBytes (n: number) {
  const b = Number(n) || 0
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`
  const mb = b / 1048576
  if (mb < 1000) return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, '') : Math.round(mb)} MB`
  const gb = b / 1073741824
  return `${gb < 10 ? gb.toFixed(1).replace(/\.0$/, '') : Math.round(gb)} GB`
}

export function formatDuration (s: number) {
  const t = Math.round(Number(s) || 0)
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const sec = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}


const fold = (s: string) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

// The Assets a filter and a search show: every word typed, in any order, ignoring case and accents
// (Notes' and Reader's rule), in the name, caption, who added it, the kind, the tags or the folder.
// `tag` keeps those with that tag; `folder` (when given, '' for the top) those right in that folder.
export function filterAssets<T extends AssetLike> (list: T[], { filter = 'all', query = '', tag = '', folder = null }: { filter?: string; query?: string; tag?: string; folder?: string | null } = {}): T[] {
  const kinds = new Set((FILTERS.find((f) => f.id === filter) || FILTERS[0]).kinds)
  const words = fold(query).split(/\s+/).filter(Boolean)
  const want = tag ? cleanTag(tag) : ''
  return list.filter((a) => {
    if (!kinds.has(a.kind || kindOf(a.mime, a.name))) return false
    if (want && !(a.tags || []).includes(want)) return false
    if (folder != null && (a.folder || '') !== folder) return false
    if (!words.length) return true
    const hay = fold([a.name, a.caption, a.by, KIND_LABELS[a.kind] || '', a.source === 'ai' ? 'ai' : '', ...(a.tags || []), a.folder || ''].join(' '))
    return words.every((w) => hay.includes(w))
  })
}

// Tags
// =

export const MAX_TAGS = 20
export const MAX_TAG = 40

// A tag as it is kept: lowercase, no '#' or commas, spaces collapsed, at most MAX_TAG. '' for none.
export function cleanTag (s: string) {
  return String(s || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f,#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, MAX_TAG)
    .trim()
}

// Tags from a list or a comma-separated string: cleaned, each once, at most MAX_TAGS.
export function normalizeTags (list: string[] | string) {
  const parts = Array.isArray(list) ? list : String(list || '').split(',')
  const out: string[] = []
  for (const p of parts) {
    const t = cleanTag(p)
    if (t && !out.includes(t)) out.push(t)
    if (out.length >= MAX_TAGS) break
  }
  return out
}

// Every tag the Assets use, most used first, then by name: [{ tag, count }].
export function tagCounts (list: AssetLike[]) {
  const counts = new Map<string, number>()
  for (const a of list) for (const t of a.tags || []) counts.set(t, (counts.get(t) || 0) + 1)
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

// Folders
// =

export const MAX_FOLDER_PART = 80
export const MAX_FOLDER_DEPTH = 8

// A folder path as it is kept: parts split on '/', each with no control characters and spaces
// collapsed, at most MAX_FOLDER_PART, no '.' or '..', at most MAX_FOLDER_DEPTH deep. '' is the top.
export function cleanFolder (path: string) {
  return String(path || '')
    .split(/[\\/]/)
    .map((p) => p.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_PART).trim())
    .filter((p) => p && p !== '.' && p !== '..')
    .slice(0, MAX_FOLDER_DEPTH)
    .join('/')
}

// One folder name, for New folder and Rename: no '/'. '' when there's nothing left.
export function cleanFolderName (name: string) {
  return cleanFolder(String(name || '').replace(/[\\/]/g, ' '))
}

export const folderName = (path: string) => String(path || '').split('/').pop() || ''
export const parentFolder = (path: string) => String(path || '').split('/').slice(0, -1).join('/')
export const joinFolder = (parent: string, name: string) => cleanFolder(parent ? `${parent}/${name}` : name)
// `path` is `folder` or inside it.
export const inFolder = (path: string, folder: string) => !folder || path === folder || String(path || '').startsWith(folder + '/')

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

// Every folder there is: the kept ones, the ones files are in, and each of their parents, by path.
export function allFolders (list: AssetLike[], kept: (string | { path: string })[] = []) {
  const out = new Set<string>()
  const addWithParents = (p: string) => {
    for (let f = cleanFolder(p); f; f = parentFolder(f)) out.add(f)
  }
  for (const k of kept) addWithParents(typeof k === 'string' ? k : k?.path)
  for (const a of list) if (a.folder) addWithParents(a.folder)
  return [...out].sort(byName)
}

// The folders right inside `parent` ('' for the top), by name, each with how many files are in it
// and its own folders: [{ path, name, count }].
export function childFolders (folders: string[], parent = '', list: AssetLike[] = []) {
  const depth = parent ? parent.split('/').length + 1 : 1
  return folders
    .filter((f) => f.split('/').length === depth && inFolder(f, parent) && f !== parent)
    .map((path) => ({ path, name: folderName(path), count: list.filter((a) => a.folder && inFolder(a.folder, path)).length }))
    .sort((a, b) => byName(a.name, b.name))
}


export interface AssetLike { name: string; kind: string; mime: string; caption?: string; by?: string; source?: string; tags?: string[]; folder?: string }
