// A drive's widgets in My Library (ADR-0060 amendment): "3 widgets" when its index.json offers
// some, and "On Personal’s home" when one is on a home page. The phone's copy of listNames and
// widgetBadges in shared/drive-widgets.mjs (the app's bundle can't reach shared/);
// tests/unit/mobile-widget-badges.test.js keeps the two answering the same.

export interface WidgetPlace { space: string | null; name: string; widgets: string[] }
export interface WidgetBadge { label: string; detail: string }
export interface WidgetBadges { has: WidgetBadge | null; on: WidgetBadge | null }

// "A", "A and B", "A, B and C".
export function listNames (names: unknown): string {
  const list = (Array.isArray(names) ? names : []).map((n) => String(n || '').trim()).filter(Boolean)
  if (list.length <= 1) return list[0] || ''
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]
}

export function widgetBadges (widgets: { title: string }[] | null | undefined, places: WidgetPlace[] | null | undefined): WidgetBadges {
  const list = Array.isArray(widgets) ? widgets : []
  const at = Array.isArray(places) ? places.filter((p) => p && p.widgets?.length) : []
  const has = list.length
    ? {
        label: list.length === 1 ? '1 widget' : `${list.length} widgets`,
        detail: `Widgets for the home page: ${listNames(list.map((w) => w.title))}`
      }
    : null
  const on = at.length
    ? {
        label: at.length === 1 ? `On ${at[0].name}’s home` : `On ${at.length} home pages`,
        detail: at.map((p) => `${listNames(p.widgets)} on ${p.name}’s home page`).join('. ') + '.'
      }
    : null
  return { has, on }
}
