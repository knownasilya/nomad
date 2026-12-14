// The site-info popup's layout (app/userland/site-info): which tabs it shows, which one opens, the
// title at its top, and what the drive's More menu offers for the library. The popup is 400px wide,
// so the tabs are at most six, each an icon over its label (see main.css.js).
// Tests: tests/unit/site-info.test.js.

export type SiteInfoView = 'identity' | 'permissions' | 'editors' | 'online' | 'ai' | 'forks';

export interface SiteInfoTab {
  id: SiteInfoView;
  label: string;
  icon: string; // Font Awesome classes
  tip: string; // the tab's tooltip: what it holds
}

export interface TabsFor {
  isDrive: boolean;
  // An Autobase drive (`collaborative` is set, true or false, on its info); old Hyperdrives have no Editors.
  collaborative?: boolean;
}

const TABS: Record<SiteInfoView, SiteInfoTab> = {
  identity: { id: 'identity', label: 'Identity', icon: 'fas fa-user', tip: 'Who runs this site' },
  permissions: {
    id: 'permissions',
    label: 'Permissions',
    icon: 'fas fa-key',
    tip: 'What this site can use, and who you’re logged in as',
  },
  editors: { id: 'editors', label: 'Editors', icon: 'fas fa-user-friends', tip: 'Who can change this drive' },
  online: { id: 'online', label: 'Online', icon: 'fas fa-cloud', tip: 'Who can get a copy, and what keeps it online' },
  ai: { id: 'ai', label: 'AI', icon: 'fas fa-robot', tip: 'The AI this drive’s pages use' },
  forks: { id: 'forks', label: 'Forks', icon: 'fas fa-code-branch', tip: 'Copies of this drive you made' },
};

export const MAX_TABS = 6;

export function siteInfoTabs({ isDrive, collaborative }: TabsFor): SiteInfoTab[] {
  const ids: SiteInfoView[] = ['identity', 'permissions'];
  if (isDrive) {
    if (collaborative !== undefined) ids.push('editors');
    ids.push('online', 'ai', 'forks');
  }
  return ids.map((id) => TABS[id]);
}

// The tab a view opens on. The Session ("Logged in", ADR-0031) is the top of Permissions now, so the
// old `session` view opens there; anything this site doesn't have opens Identity.
export function tabForView(view: unknown, tabs: SiteInfoTab[]): SiteInfoView {
  const want = view === 'session' ? 'permissions' : view;
  const hit = tabs.find((t) => t.id === want);
  return hit ? hit.id : 'identity';
}

// The tab an arrow key moves to (left/right wrap, Home and End), or null for any other key.
export function tabAfterKey(key: string, current: SiteInfoView, tabs: SiteInfoTab[]): SiteInfoView | null {
  if (!tabs.length) return null;
  const i = Math.max(0, tabs.findIndex((t) => t.id === current));
  if (key === 'ArrowRight') return tabs[(i + 1) % tabs.length].id;
  if (key === 'ArrowLeft') return tabs[(i - 1 + tabs.length) % tabs.length].id;
  if (key === 'Home') return tabs[0].id;
  if (key === 'End') return tabs[tabs.length - 1].id;
  return null;
}

// The name at the top of the popup: the drive's title, or the host.
export function siteTitle(url: string, info?: { title?: string } | null): string {
  const title = typeof info?.title === 'string' ? info.title.trim() : '';
  if (title) return title;
  try {
    const u = new URL(url);
    if (u.protocol === 'hyper:' && /^[0-9a-f]{64}$/i.test(u.hostname)) return `${u.hostname.slice(0, 6)}…${u.hostname.slice(-2)}`;
    return u.hostname || url;
  } catch {
    return url;
  }
}

// The More menu's library item for a drive: a drive you can write is in your library or not; one you
// can't is one you host (keep a copy of and share) or not. None for internal drives (hyper://private/).
export function libraryAction({
  writable,
  saved,
  internal,
}: {
  writable?: boolean;
  saved?: boolean;
  internal?: boolean;
}): { label: string; icon: string } | null {
  if (internal) return null;
  if (writable) {
    return saved
      ? { label: 'Remove from library', icon: 'fas fa-fw fa-trash' }
      : { label: 'Add back to library', icon: 'fas fa-fw fa-trash-restore' };
  }
  return saved
    ? { label: 'Stop hosting', icon: 'fas fa-fw fa-times' }
    : { label: 'Host this site', icon: 'fas fa-fw fa-share-alt' };
}
