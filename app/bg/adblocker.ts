// The ad blocker. Its filter lists are a setting of each Space (Settings → Blocking writes them for
// the Space its tab is in), and each Space's pages load in a session of their own (Personal's is
// the default session), so each session is matched against its own Space's lists. Spaces that pick
// the same lists share one engine.
import { FiltersEngine, Request } from '@cliqz/adblocker';
import { session } from 'electron';
import type { Session } from 'electron';
import fetch from 'cross-fetch';
import * as settingsDb from './dbs/settings';
import * as spacesDb from './dbs/spaces';
import * as logLib from './logger';

const logger = logLib.child({ category: 'browser', subcategory: 'adblocker' });

const nomadUrls = /^(nomad|blob)/;
const PERSONAL = 1;

interface AdblockList {
  name?: string;
  url: string;
  selected?: boolean;
}

// globals
// =

// list key -> engine (undefined when no list is selected, or none could be fetched)
var engines = new Map<string, Promise<FiltersEngine | undefined>>();
// Space id -> its engine, once built
var bySpace = new Map<number, FiltersEngine | undefined>();
var sessionSpaces = new WeakMap<Session, number>();
var building: Promise<void> | null = null;
var again = false;
var watching = false;

// exported API
// =

/** (Re)build every Space's engine from its lists. Settings calls this after a change. */
export function setup(): Promise<void> {
  if (!watching) {
    watching = true;
    // A new Space starts with the default lists: build its engine (shared with any Space that has them).
    spacesDb.events.on('changed', () => setup().catch(() => {}));
  }
  if (building) {
    again = true;
    return building;
  }
  building = build().finally(() => {
    building = null;
    if (again) {
      again = false;
      setup().catch(() => {});
    }
  });
  return building;
}

export function onBeforeRequest(details, callback, sess?: Session) {
  const blocker = blockerFor(sess);
  if (!blocker) {
    return callback({ cancel: false });
  }

  // Matching network filters
  const {
    match, // `true` if there is a match
    redirect, // data url to redirect to if any
  } = blocker.match(Request.fromRawDetails({ url: details.url }));
  const shouldBeBlocked = !details.url.match(nomadUrls) && match;
  callback({ cancel: shouldBeBlocked, redirectURL: redirect });
}

/** Which lists a Space's setting turns on, as one key (order and repeats don't matter). */
export function listKey(lists: AdblockList[] | undefined): string {
  if (!Array.isArray(lists)) return '';
  const urls = lists
    .filter((l) => l && l.selected && typeof l.url === 'string')
    .map((l) => l.url);
  return [...new Set(urls)].sort().join('\n');
}

// internal methods
// =

async function build() {
  let spaces = await spacesDb.list().catch(() => []);
  if (!spaces.length) spaces = [{ id: PERSONAL } as spacesDb.Space];
  const keys = await Promise.all(
    spaces.map(async (space) =>
      listKey(await settingsDb.getForSpace(space.id, 'adblock_lists')),
    ),
  );
  // Every distinct set of lists loads at once, so no Space waits on another's download.
  const used = new Map<string, Promise<FiltersEngine | undefined>>();
  for (const key of keys)
    if (!used.has(key)) used.set(key, engines.get(key) || makeEngine(key));
  const ready = new Map<string, FiltersEngine | undefined>();
  await Promise.all(
    [...used].map(async ([key, engine]) => ready.set(key, await engine)),
  );
  // a list that couldn't be fetched is tried again next time
  for (const [key, engine] of ready) if (key && !engine) used.delete(key);
  engines = used;
  bySpace = new Map(
    spaces.map((space, i): [number, FiltersEngine | undefined] => [
      space.id,
      ready.get(keys[i]),
    ]),
  );
}

function makeEngine(key: string): Promise<FiltersEngine | undefined> {
  if (!key) return Promise.resolve(undefined);
  return FiltersEngine.fromLists(fetch, key.split('\n')).catch((err) => {
    logger.error('Could not load the ad block lists', {
      lists: key.split('\n'),
      err: String(err),
    });
    return undefined;
  });
}

function blockerFor(sess?: Session): FiltersEngine | undefined {
  // A Space made since the last build, or a session no Space names, uses Personal's lists until then.
  const id = sess ? spaceOfSession(sess) : undefined;
  return id !== undefined && bySpace.has(id)
    ? bySpace.get(id)
    : bySpace.get(PERSONAL);
}

function spaceOfSession(sess: Session): number | undefined {
  const known = sessionSpaces.get(sess);
  if (known !== undefined) return known;
  for (const space of spacesDb.getCachedAll() || []) {
    const s = space.partition
      ? session.fromPartition(space.partition)
      : session.defaultSession;
    if (s === sess || (s.storagePath && s.storagePath === sess.storagePath)) {
      sessionSpaces.set(sess, space.id);
      return space.id;
    }
  }
  return undefined;
}
