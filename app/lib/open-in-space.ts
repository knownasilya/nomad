// Opening a page where it already is, in whichever Space that is. A click on one of Nomad's own
// notifications (a Job's run, a chat mention, a calendar reminder, a Message) shows the tab that
// already has its page, switching the window to that tab's Space, instead of opening a second copy
// in the Space in front. A link from another app to a page pinned in another Space opens there.
// The I/O is `showTab` / `openPinnedLink` in app/bg/ui/tabs/manager.ts and
// app/bg/ui/notification-open.ts. Tests: tests/unit/open-in-space.test.js.
import { normalizePinUrl } from '../../shared/pins.mjs';

export type TabLike = { url?: string; spaceId?: number };

// The page without its #fragment.
function page(url: string): string {
  return normalizePinUrl(url).replace(/#.*$/, '');
}

// A nomad:// app page without its query: nomad://chat/?space=…&channel=… is the chat app wherever
// it is, which then goes to the channel. Other schemes have no "same app" short of the same address.
function appPage(url: string): string {
  const href = page(url);
  return href.startsWith('nomad://') ? href.replace(/\?.*$/, '') : '';
}

/**
 * The index in `tabs` of the tab to show for a notification's `url`, or -1 for none: a tab on the
 * same page first, else a tab of the same nomad:// app page; a tab in the Space the window shows
 * (`activeSpaceId`) wins over one in another Space, and then the earlier tab.
 */
export function tabForPage(url: string, tabs: TabLike[], activeSpaceId?: number): number {
  const want = page(url);
  if (!want) return -1;
  const wantApp = appPage(url);
  let best = -1;
  let bestRank = Infinity;
  (tabs || []).forEach((t, i) => {
    if (!t?.url) return;
    let rank;
    if (page(t.url) === want) rank = 0;
    else if (wantApp && appPage(t.url) === wantApp) rank = 2;
    else return;
    if (t.spaceId !== activeSpaceId) rank += 1;
    if (rank < bestRank) {
      best = i;
      bestRank = rank;
    }
  });
  return best;
}

/** Does showing `tab` for `url` need the tab to load `url`? (It has the app open on another page.) */
export function needsLoad(url: string, tab: TabLike | undefined): boolean {
  return !!tab && page(tab.url || '') !== page(url);
}

/**
 * The Spaces whose pinned pages a link from another app may open, in the order to look: a
 * URL-routing rule's Space alone when a rule matches the link (the rule wins), otherwise the Space
 * the window shows, then every other Space.
 */
export function pinnedLinkSpaces(
  activeId: number | undefined,
  routedId: number | undefined,
  allIds: number[]
): number[] {
  if (routedId !== undefined && (allIds || []).includes(routedId)) return [routedId];
  const rest = (allIds || []).filter((id) => id !== activeId);
  return activeId === undefined ? rest : [activeId, ...rest];
}
