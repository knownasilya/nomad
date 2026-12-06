// Tabs whose pages stay loaded: the one on screen and the ones used just before it, so switching
// back shows the page as it was (scroll, form, video) instead of loading it again, as in Chrome.
// Each costs a WebView's memory; a tab past this is unloaded and loads again when shown.
export const KEEP_PAGES = 4

// Which tabs have a page mounted: the one on screen, then the most recently shown ones that have
// a page (not a new tab, not one still waiting to load), up to KEEP_PAGES, in the tabs' own order
// so a pane never moves in the native tree.
export function pagesToKeep (tabs: Array<{ id: string; kind: string; deferred?: boolean }>, activeId: string, recent: string[], max = KEEP_PAGES): string[] {
  const byId = new Map(tabs.map((tb) => [tb.id, tb]))
  const keep = new Set<string>()
  if (byId.has(activeId)) keep.add(activeId)
  for (const id of recent) {
    if (keep.size >= max) break
    const tb = byId.get(id)
    if (tb && tb.kind !== 'home' && !tb.deferred) keep.add(id)
  }
  return tabs.filter((tb) => keep.has(tb.id)).map((tb) => tb.id)
}
