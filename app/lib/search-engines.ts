// The user's search engines (the `search_engines` setting, Settings → General): which one the URL
// bar, the command palette and the "Search … for" context menu item use, and how the list changes
// when the user picks, adds or removes one. The setting is per Space (bg/dbs/settings.ts), so a
// reader must ask for the Space it's in: bg's `getForSpace`, or `nomad.browser.getSetting` from a
// tab or the shell window, which resolve the caller's Space.

export interface SearchEngine {
  name: string;
  url: string;
  selected?: boolean;
}

/** The engines in a stored value that can be used, in order. Anything else is dropped. */
export function usableEngines(value: unknown): SearchEngine[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (se): se is SearchEngine =>
      !!se &&
      typeof se === 'object' &&
      typeof se.name === 'string' &&
      typeof se.url === 'string' &&
      se.url.length > 0
  );
}

/**
 * The engine a search goes to: the selected one, else the first in the list. Null when the list
 * has none to use.
 */
export function defaultEngine(value: unknown): SearchEngine | null {
  const list = usableEngines(value);
  return list.find((se) => se.selected) || list[0] || null;
}

/** The list with only `index` selected. An index outside the list changes nothing. */
export function selectEngine(list: SearchEngine[], index: number): SearchEngine[] {
  if (!(index >= 0 && index < list.length)) return list;
  return list.map((se, i) => withSelected(se, i === index));
}

/**
 * The list without `index`. When it removes the default, the first engine left becomes the
 * default, so a search never goes to an engine the user removed. The last engine stays.
 */
export function removeEngine(list: SearchEngine[], index: number): SearchEngine[] {
  if (!(index >= 0 && index < list.length) || list.length <= 1) return list;
  const wasDefault = defaultEngine(list) === list[index];
  const rest = list.filter((_, i) => i !== index);
  if (!wasDefault && rest.some((se) => se.selected)) return rest;
  return selectEngine(rest, 0);
}

function withSelected(se: SearchEngine, selected: boolean): SearchEngine {
  const { selected: _, ...rest } = se;
  return selected ? { ...rest, selected: true } : rest;
}
