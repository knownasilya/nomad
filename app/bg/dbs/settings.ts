import EventEmitter from 'events';
import sqlite3 from 'sqlite3';
import path from 'path';
import { cbPromise } from '../../lib/functions';
import { setupSqliteDB, type Migration } from '../lib/db';
import { getEnvVar } from '../lib/env';
import * as profileDb from './profile-data-db';

const CACHED_VALUES = ['new_tabs_in_foreground', 'url_routing_rules'];
const JSON_ENCODED_SETTINGS = [
  'search_engines',
  'adblock_lists',
  'sidebar_collapsed_groups',
  'cert_exceptions',
  'ai_servers',
  'ai_runtime_models',
  'ai_drive_models',
  'ai_sidebar_prefs',
  'url_routing_rules',
  'search_sources',
  'linux_machines',
  'sidebar_widgets_folded',
];

// Settings that are always global (never per-space)
const GLOBAL_SETTINGS = new Set([
  'auto_update_enabled',
  'auto_update_prerelease',
  'remote_update_enabled',
  'remote_update_restarting',
  'run_background',
  'launch_on_startup',
  'analytics_enabled',
  'active_space_id',
  'no_welcome_tab',
  'tab_layout',
  'sidebar_side',
  'sidebar_width',
  'sidebar_collapsed_groups',
  'ai_base_url',
  'ai_default_model',
  'ai_access_token',
  'ai_servers',
  'ai_runtime_models',
  'ai_drive_models',
  'ai_active',
  'ai_share_provider',
  'ai_keep_awake',
  'ai_auto_names',
  'ai_memory',
  'ai_reader_topics',
  'ai_note_topics',
  'dictation_language',
  'speech_voice',
  'speech_speed',
  'ai_sidebar_width',
  'cert_exceptions',
  'crawler_enabled',
  'search_sources',
  'highlights_hidden',
  'editor_vscode',
  'linux_machine',
  'linux_machine_net',
  'linux_machine_memory',
  'linux_machine_cpus',
  'linux_machine_disk',
  'linux_machines',
  'linux_machine_default',
  'url_routing_rules',
  'sync_open_tabs',
  'phone_remote',
  'hosting_pause_battery_saver',
  'inbox_notify',
  'notify_jobs',
  'passwords_offer_save',
  'passwords_touch_id',
  'sealed_sync',
  'notify_space_notices',
  'notify_prompts',
  'notify_calendar',
  'notify_chat',
  'job_notify_since',
  'space_notice_since',
  'space_chat_alert_since',
  'calendar_remind_since',
]);

// The built-in search page (userland/search), which runs the ?q= it opens with.
const NOMAD_SEARCH_URL = 'nomad://search/?q=';
// Older versions pointed the Nomad engine at the desktop, which drops the query. Saved engine lists
// still have it, so upgradeValue() swaps it on read.
const OLD_NOMAD_SEARCH_URL = 'nomad://desktop/?q=';

// globals
// =

var db: sqlite3.Database;
var migrations: Migration[];
var setupPromise: Promise<void>;
var defaultSettings: Record<string, any>;
var events = new EventEmitter();
var cachedValues: Record<string, any> = {};

// exported methods
// =

export const setup = async function (opts: { userDataPath: string; homePath?: string }) {
  // open database
  var dbPath = path.join(opts.userDataPath, 'Settings');
  db = new sqlite3.Database(dbPath);
  setupPromise = setupSqliteDB(db, { migrations }, '[SETTINGS]');

  defaultSettings = {
    auto_update_enabled: 1,
    // Settings → Auto Updater → Beta releases: update to GitHub prereleases too (bg/browser.ts).
    auto_update_prerelease: 0,
    // Settings → Auto Updater: the user's other Devices (their phone) may update and restart Nomad
    // here (bg/remote-update.js).
    remote_update_enabled: 1,
    // A notification for each new Message from a Contact (bg/hyper/inbox.js, ADR-0036). Never for
    // a request.
    inbox_notify: 1,
    // OS notifications on this computer (bg/ui/desktop-notifications.js): a Job's result, another
    // member's notice in a shared Space, and a permission prompt that waits while Nomad isn't in front.
    notify_jobs: 1,
    // Offer to save a password when the user signs in to a site (bg/ui/passwords.ts, #303).
    passwords_offer_save: 1,
    // Touch ID before a saved password is filled, shown or copied, on a Mac that can ask
    // (bg/passwords/unlock.ts). Turning it off asks for Touch ID too.
    passwords_touch_id: 1,
    // Sync saved passwords, passkeys and Secrets with the user's other computers, sealed with a
    // key only they hold (bg/lib/sealed-sync.ts, ADR-0056 amendment).
    sealed_sync: 1,
    notify_space_notices: 1,
    notify_prompts: 1,
    // Reminders for calendar events that have one (shared/calendar.mjs remindersBetween).
    notify_calendar: 1,
    // A mention of you, or an answer in a thread you wrote in, in a shared Space's chat (ADR-0051).
    notify_chat: 1,
    auto_redirect_to_dat: 1,
    custom_start_page: 'blank',
    new_tab: 'nomad://desktop/',
    new_tabs_in_foreground: 0,
    run_background: 1,
    default_zoom: 0,
    launch_on_startup: 0,
    browser_theme: 'system',
    analytics_enabled: 1,
    extended_network_index: 'default',
    extended_network_index_url: '',
    search_engines: [
      {
        name: 'Startpage',
        url: 'https://startpage.com/do/dsearch?query=',
        selected: true,
      },
      {
        name: 'DuckDuckGo',
        url: 'https://www.duckduckgo.com/?q=',
      },
      { name: 'Nomad', url: NOMAD_SEARCH_URL },
      { name: 'Google', url: 'https://www.google.com/search?q=' },
    ],
    tab_layout: 'top-bar',
    sidebar_side: 'left',
    sidebar_width: 220,
    sidebar_collapsed_groups: [],
    ai_sidebar_width: 380,
    ai_base_url: 'http://localhost:11434/v1',
    ai_default_model: '',
    ai_access_token: '',
    ai_servers: [],
    // The model each runtime uses, by runtime id (#298). ai_default_model is the active one's.
    ai_runtime_models: {},
    // The runtime and model a drive's own pages use, by drive key (bg/ai/drive-ai.ts, #299).
    ai_drive_models: {},
    ai_active: '',
    ai_space_default: '',
    ai_share_provider: 0, // opt-in (ADR-0013 §7): off until the user shares this Device's AI
    ai_keep_awake: 0, // opt-in: hold a powerSaveBlocker while sharing, so an idle Device stays reachable
    // The AI names sites the user visits often (bg/hyper/auto-names.js). The AI page turns it off.
    ai_auto_names: 1,
    // The user's assistant remembers things about them across chats (bg/ai/memory.js, ADR-0032).
    // nomad://ai/memory turns it off.
    ai_memory: 1,
    // The AI sorts the articles saved to Reader into topics (bg/web-apis/bg/reader-articles.ts).
    ai_reader_topics: 1,
    // The AI sorts Notes into topics (bg/web-apis/bg/note-topics.ts, ADR-0035).
    ai_note_topics: 1,
    // The AI Sidebar's dictation language (bg/dictation): '' is the computer's own language.
    dictation_language: '',
    // The voice that reads aloud and how fast (bg/speech, lib/speech.ts).
    speech_voice: 'F1',
    speech_speed: 1,
    // The drive editor is VS Code's workbench (nomad://editor/vscode/) when on, else the classic
    // editor (Settings → Experimental).
    editor_vscode: 0,
    // The experimental Linux machine (ADR-0050): off, and with no network, until the user says so.
    linux_machine: 0,
    linux_machine_net: 0,
    // The Linux machine's size (bg/machines/resources.ts): MiB of memory, processors, GiB of disk.
    linux_machine_memory: 1024,
    linux_machine_cpus: 1,
    linux_machine_disk: 4,
    // More Linux machines (bg/machines/machine-list.ts, ADR-0050 amendment 7): the first, `main`, is
    // the settings above; the others are records here. And the one the terminal and the AI use when
    // they name none.
    linux_machines: [],
    linux_machine_default: 'main',
    // Per Space (not in GLOBAL_SETTINGS): the machine its terminal and AI use when they name none
    // (My Library → Space). '' is the computer's default.
    linux_machine_space: '',
    // Run the discovery crawler that nomad://search queries (bg/hyper/crawler-host.js). Synced to
    // the user's other Devices through the Vault (bg/hyper/synced-settings.js).
    crawler_enabled: 1,
    // Other indexes nomad://search asks besides the built-in crawler: [{ id, name, url, enabled }].
    // Synced like crawler_enabled.
    search_sources: [],
    // View > Hide Highlights: no page draws the user's Highlights (bg/ui/highlights.ts).
    highlights_hidden: 0,
    // Air Traffic Control: ordered list of { id, pattern, spaceId, enabled } rules that send a
    // new tab's URL to a specific Space instead of the window's active one (bg/ui/tabs/manager.ts).
    url_routing_rules: [],
    // Per Space (not in GLOBAL_SETTINGS), this computer only: the keys (drive/id) of the widgets
    // pinned to the sidebar that are folded here (bg/ui/sidebar-widgets.ts, shared/sidebar-widgets.mjs).
    sidebar_widgets_folded: [],
    // Share this Device's open tabs with the user's other Devices through the Vault
    // (bg/ui/open-tabs.js). Settings → Devices turns it off; off also removes them from the Vault.
    sync_open_tabs: 1,
    // The user's own phones can be a remote and a controller for this computer (bg/ui/phone-remote.ts).
    phone_remote: 1,
    // Stop hosting drives for other people while the computer is in battery saver mode
    // (bg/hyper/hosting-pause.ts). Settings → Browser Settings turns it off.
    hosting_pause_battery_saver: 1,

    cert_exceptions: [],
    adblock_lists: [
      {
        name: 'EasyList',
        url: 'https://easylist.to/easylist/easylist.txt',
        selected: true,
      },
      {
        name: 'EasyPrivacy',
        url: 'https://easylist.to/easylist/easyprivacy.txt',
      },
      {
        name: 'EasyList Cookie List',
        url: 'https://easylist-downloads.adblockplus.org/easylist-cookie.txt',
      },
      {
        name: "Fanboy's Social Blocking List",
        url: 'https://easylist.to/easylist/fanboy-social.txt',
      },
      {
        name: "Fanboy's Annoyance List",
        url: 'https://easylist.to/easylist/fanboy-annoyance.txt',
      },
      {
        name: 'Adblock Warning Removal List',
        url: 'https://easylist-downloads.adblockplus.org/antiadblockfilters.txt',
      },
      {
        name: 'HaGeZi NSFW (Adult Content)',
        url: 'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/nsfw.txt',
      },
      {
        name: 'oisd NSFW (Adult Content)',
        url: 'https://nsfw.oisd.nl/',
      },
    ],
  };

  for (let k of CACHED_VALUES) {
    cachedValues[k] = await get(k);
  }
};

export const on = events.on.bind(events);
export const once = events.once.bind(events);

/**
 * Store a setting. A JSON-encoded one (search_engines, ai_servers, …) takes the value itself.
 * Emits 'set' (key, stored) and 'set:<key>' (stored), with the stored form: JSON text for those.
 */
export async function set(key: string, value: unknown): Promise<void> {
  // The cache keeps the decoded value (getCached callers expect what get() returns). The 'set'
  // events still carry the stored string, which their listeners parse.
  let stored: unknown = value;
  if (JSON_ENCODED_SETTINGS.includes(key)) {
    stored = JSON.stringify(value);
  }
  await setupPromise.then(() =>
    cbPromise((cb) => {
      db.run(
        `
      INSERT OR REPLACE
        INTO settings (key, value, ts)
        VALUES (?, ?, ?)
    `,
        [key, stored, Date.now()],
        cb
      );
    })
  );
  if (CACHED_VALUES.includes(key)) cachedValues[key] = value;
  events.emit('set', key, stored);
  events.emit('set:' + key, stored);
}

// Whether `key` is stored as JSON text. Its 'set' events carry that text, not the value.
export function isJsonEncoded(key: string): boolean {
  return JSON_ENCODED_SETTINGS.includes(key);
}

/** The decoded value of a cached setting (new_tabs_in_foreground, url_routing_rules). */
export function getCached(key: string): any {
  return cachedValues[key];
}

export function setCachedValue(key: string, value: unknown) {
  if (CACHED_VALUES.includes(key)) cachedValues[key] = value;
}

/**
 * A setting's value: what was stored (decoded for a JSON-encoded one), or its default.
 */
export const get = function (key: string): Promise<any> {
  // env variables
  if (key === 'no_welcome_tab') {
    return Promise.resolve(Number(getEnvVar('NOMAD_NO_WELCOME_TAB')) === 1);
  }
  // stored values
  return setupPromise.then(() =>
    cbPromise((cb) => {
      db.get(`SELECT value FROM settings WHERE key = ?`, [key], (err, found: any) => {
        let row = found;
        if (row) {
          row = row.value;
          if (JSON_ENCODED_SETTINGS.includes(key)) {
            try {
              row = upgradeValue(key, JSON.parse(row));
            } catch (e) {
              row = defaultSettings[key];
            }
          }
        }
        if (typeof row === 'undefined') {
          row = defaultSettings[key];
        }
        cb(err, row);
      });
    })
  );
};

/** Every setting: the defaults, overlaid with what is stored. */
export const getAll = function (): Promise<Record<string, any>> {
  return setupPromise.then(() =>
    cbPromise((cb) => {
      db.all(`SELECT key, value FROM settings`, (err, rows: { key: string; value: any }[]) => {
        if (err) {
          return cb(err);
        }
        var obj: Record<string, any> = {};
        rows.forEach((row) => {
          // parse non-string values
          if (JSON_ENCODED_SETTINGS.includes(row.key)) {
            try {
              row.value = upgradeValue(row.key, JSON.parse(row.value));
            } catch (e) {
              row.value = defaultSettings[row.key];
            }
          }
          obj[row.key] = row.value;
        });

        obj = Object.assign({}, defaultSettings, obj);
        obj.no_welcome_tab = Number(getEnvVar('NOMAD_NO_WELCOME_TAB')) === 1;
        cb(null, obj);
      });
    })
  );
};

/**
 * Every setting stored on this computer (not the defaults), decoded. For a move to a new computer
 * (ADR-0061, bg/hyper/device-move.ts), which keeps the ones app/lib/device-move.ts says move.
 */
export const listStored = function (): Promise<Record<string, any>> {
  return setupPromise.then(() =>
    cbPromise((cb) => {
      db.all(`SELECT key, value FROM settings`, (err, rows: { key: string; value: any }[]) => {
        if (err) return cb(err);
        const obj: Record<string, any> = {};
        for (const row of rows) {
          let val = row.value;
          if (JSON_ENCODED_SETTINGS.includes(row.key)) {
            try {
              val = upgradeValue(row.key, JSON.parse(val));
            } catch {
              continue;
            }
          }
          obj[row.key] = val;
        }
        cb(null, obj);
      });
    })
  );
};

/** Each Space's own stored settings, by its local id, decoded. For a move (see listStored). */
export async function listStoredForSpaces(): Promise<Record<number, Record<string, any>>> {
  const rows = await profileDb.all('SELECT spaceId, key, value FROM space_settings', []);
  const out: Record<number, Record<string, any>> = {};
  for (const row of rows) {
    let val = row.value;
    if (JSON_ENCODED_SETTINGS.includes(row.key)) {
      try {
        val = upgradeValue(row.key, JSON.parse(val));
      } catch {
        continue;
      }
    }
    (out[row.spaceId] = out[row.spaceId] || {})[row.key] = val;
  }
  return out;
}

/**
 * Get a setting for a specific space.
 * For global keys, reads from the global settings table.
 * For per-space keys, reads from space_settings and falls back to hardcoded defaults
 * (never the shared global settings table, so spaces are fully isolated).
 */
export async function getForSpace(spaceId: number, key: string): Promise<any> {
  if (!spaceId || GLOBAL_SETTINGS.has(key)) return get(key);
  const row = await profileDb.get(
    'SELECT value FROM space_settings WHERE spaceId = ? AND key = ?',
    [spaceId, key]
  );
  if (row && row.value !== undefined) {
    let val = row.value;
    if (JSON_ENCODED_SETTINGS.includes(key)) {
      try {
        val = upgradeValue(key, JSON.parse(val));
      } catch (e) {
        val = defaultSettings[key];
      }
    }
    return val;
  }
  // Fall back to hardcoded defaults — not the global settings table —
  // so changes in one space can never bleed into another.
  return defaultSettings[key];
}

/**
 * Get all settings for a specific space.
 * Merges: hardcoded defaults + global settings (for GLOBAL_SETTINGS keys only) + space overrides.
 */
export async function getAllForSpace(spaceId: number): Promise<Record<string, any>> {
  if (!spaceId) return getAll();

  // Start from hardcoded defaults
  var obj: Record<string, any> = Object.assign({}, defaultSettings);

  // Overlay global-only keys from the global settings table
  for (const key of GLOBAL_SETTINGS) {
    const val = await get(key);
    if (val !== undefined) obj[key] = val;
  }

  // Overlay space-specific settings
  const rows = await profileDb.all('SELECT key, value FROM space_settings WHERE spaceId = ?', [
    spaceId,
  ]);
  for (const row of rows) {
    let val = row.value;
    if (JSON_ENCODED_SETTINGS.includes(row.key)) {
      try {
        val = upgradeValue(row.key, JSON.parse(val));
      } catch (e) {
        continue;
      }
    }
    obj[row.key] = val;
  }

  obj.no_welcome_tab = Number(getEnvVar('NOMAD_NO_WELCOME_TAB')) === 1;
  return obj;
}

/**
 * Set a setting for a specific space.
 */
export async function setForSpace(spaceId: number, key: string, value: unknown): Promise<void> {
  if (!spaceId || GLOBAL_SETTINGS.has(key)) return set(key, value);
  let stored: unknown = value;
  if (JSON_ENCODED_SETTINGS.includes(key)) stored = JSON.stringify(value);
  await profileDb.run(
    'INSERT OR REPLACE INTO space_settings (spaceId, key, value, ts) VALUES (?, ?, ?, ?)',
    [spaceId, key, stored, Date.now()]
  );
  // Emit space-scoped events only — NOT the global 'set:key' events,
  // so other spaces' caches and listeners are not affected.
  events.emit('set-space:' + spaceId, key, value);
  events.emit('set-space:' + spaceId + ':' + key, value);
}

// internal methods
// =

/**
 * Fix a stored value that an older version saved in a shape this one no longer uses.
 */
function upgradeValue(key: string, value: any): any {
  if (key === 'search_engines' && Array.isArray(value)) {
    return value.map((se) =>
      se && se.url === OLD_NOMAD_SEARCH_URL ? { ...se, url: NOMAD_SEARCH_URL } : se
    );
  }
  return value;
}

migrations = [
  // version 1
  function (cb) {
    db.exec(
      `
      CREATE TABLE settings(
        key PRIMARY KEY,
        value,
        ts
      );
      INSERT INTO settings (key, value) VALUES ('auto_update_enabled', 1);
      PRAGMA user_version = 1;
    `,
      cb
    );
  },
  // version 2
  function (cb) {
    db.exec(
      `
      INSERT INTO settings (key, value) VALUES ('start_page_background_image', '');
      PRAGMA user_version = 2
    `,
      cb
    );
  },
];
