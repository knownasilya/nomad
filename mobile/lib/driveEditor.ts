// Small rules for the phone's drive editor (components/FileExplorer.tsx, components/CodeEditor.tsx).

// The file a drive page's address shows: a folder's address is its index.html. Null for anything
// that isn't a hyper:// address.
export function pageFileFor (url: string | null | undefined): string | null {
  const m = /^hyper:\/\/[^/?#]+(\/[^?#]*)?/i.exec(url || '')
  if (!m) return null
  let path = m[1] || '/'
  try { path = decodeURIComponent(path) } catch {}
  if (path.includes('/../') || path.endsWith('/..')) return null
  return path.endsWith('/') ? `${path}index.html` : path
}

// The folder a file is in, ending with a slash.
export function folderOf (path: string): string {
  const i = path.lastIndexOf('/')
  return i <= 0 ? '/' : path.slice(0, i + 1)
}

// The same rule as shared/draft-rules.mjs skipsDraft (the phone's UI bundle can't reach shared/):
// a file listed by its path, or anything under a listed folder (ending with a slash), saves live.
export function skipsDraft (path: string, live: readonly string[] | null | undefined): boolean {
  if (!path || !Array.isArray(live)) return false
  for (const p of live) {
    if (typeof p !== 'string') continue
    if (p.endsWith('/') ? path === p.slice(0, -1) || path.startsWith(p) : path === p) return true
  }
  return false
}
