// The tab title for My Library: "<item> · <page> · My Library".
//
// PAGES drives both the sidebar nav and the title, so a page added here gets its title with no
// other change. A page that opens one item (a Job, a Mod, a Persona, a Secret) names it with
// setItemTitle(this, name) from its updated(); the app resets it when the page changes.

export const APP_TITLE = 'My Library';

// The sidebar's sections (#295), in order: [heading, [[id, label, icon classes], …]]. What belongs
// to the Space the tab is in comes first; then people, what runs for you, keys, and activity.
export const SECTIONS = [
  ['This Space', [
    ['space', 'Space', 'fas fa-fw fa-layer-group'],
    ['drives', 'Hyperdrives', 'fas fa-fw fa-sitemap'],
    ['bookmarks', 'Bookmarks', 'far fa-fw fa-star'],
    ['names', 'Names', 'fas fa-fw fa-tag'],
    ['listings', 'Listings', 'fas fa-fw fa-broadcast-tower'],
    ['sharing', 'Sharing', 'fas fa-fw fa-user-friends'],
  ]],
  ['People', [
    ['personas', 'Personas', 'fas fa-fw fa-id-badge'],
    ['contacts', 'Contacts', 'far fa-fw fa-address-card'],
  ]],
  ['Automation', [
    ['jobs', 'Jobs', 'fas fa-fw fa-clock'],
    ['mods', 'Mods', 'fas fa-fw fa-magic'],
  ]],
  ['Passwords and keys', [
    ['passwords', 'Passwords', 'fas fa-fw fa-unlock-alt'],
    ['passkeys', 'Passkeys', 'fas fa-fw fa-fingerprint'],
    ['secrets', 'Secrets', 'fas fa-fw fa-key'],
  ]],
  ['Activity', [
    ['history', 'History', 'fas fa-fw fa-history'],
    ['downloads', 'Downloads', 'fas fa-fw fa-arrow-down'],
    ['import', 'Import', 'fas fa-fw fa-file-import'],
  ]],
];

// [id, label, icon classes] for every page, in sidebar order.
export const PAGES = SECTIONS.flatMap(([, pages]) => pages);

export const DEFAULT_PAGE = 'drives';

export function pageLabel(view) {
  const page = PAGES.find(([id]) => id === view);
  return page ? page[1] : '';
}

export function pageTitle(view, item = '') {
  const label = pageLabel(view);
  const name = String(item || '').replace(/\s+/g, ' ').trim();
  return [name, label, APP_TITLE].filter(Boolean).join(' · ');
}

// The event a page sends up to the app with the item it has open ('' for none).
export const ITEM_TITLE_EVENT = 'library-item-title';

export function setItemTitle(el, item) {
  const name = item || '';
  if (el._itemTitle === name) return;
  el._itemTitle = name;
  el.dispatchEvent(new CustomEvent(ITEM_TITLE_EVENT, { detail: name, bubbles: true, composed: true }));
}
