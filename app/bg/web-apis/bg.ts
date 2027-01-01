import * as rpc from 'pauls-electron-rpc';
import { findTab } from '../ui/tabs/manager';
import { frameMayCall } from '../../lib/frame-calls';

// internal manifests
import loggerManifest from './manifests/internal/logger';
import drivesManifest from './manifests/internal/drives';
import beakerBrowserManifest from './manifests/internal/browser';
import nomadFilesystemManifest from './manifests/internal/nomad-filesystem';
import bookmarksManifest from './manifests/internal/bookmarks';
import downloadsManifest from './manifests/internal/downloads';
import folderSyncManifest from './manifests/internal/folder-sync';
import historyManifest from './manifests/internal/history';
import hyperdebugManifest from './manifests/internal/hyperdebug';
import sitedataManifest from './manifests/internal/sitedata';
import watchlistManifest from './manifests/internal/watchlist';
import vaultManifest from './manifests/internal/vault';
import secretsManifest from './manifests/internal/secrets';
import passkeysManifest from './manifests/internal/passkeys';
import passwordsManifest from './manifests/internal/passwords';
import machinesManifest from './manifests/internal/machines';
import dictationManifest from './manifests/internal/dictation';
import speechManifest from './manifests/internal/speech';
import tvManifest from './manifests/internal/tv';
import sidebarWidgetsManifest from './manifests/internal/sidebar-widgets';
import objectsDevtoolsManifest from './manifests/internal/objects-devtools';
import browserImportManifest from './manifests/internal/browser-import';
import webmcpDevtoolsManifest from './manifests/internal/webmcp';
import aiShellManifest from './manifests/internal/ai-shell';
import aiChatsManifest from './manifests/internal/ai-chats';
import aiSitesManifest from './manifests/internal/ai-sites';
import sharedFilesManifest from './manifests/internal/shared-files';
import personasManifest from './manifests/internal/personas';
import inboxManifest from './manifests/internal/inbox';
import spaceChatManifest from './manifests/internal/space-chat';

// internal apis
import { WEBAPI as loggerAPI } from '../logger';
import { WEBAPI as auditLogAPI } from '../dbs/audit-log';
import drivesAPI from './bg/drives';
import * as bookmarksAPI from '../filesystem/bookmarks';
import nomadFilesystemAPI from './bg/nomad-filesystem';
import folderSyncAPI from './bg/folder-sync';
import historyAPI from './bg/history';
import hyperdebugAPI from './bg/hyperdebug';
import { WEBAPI as sitedataAPI } from '../dbs/sitedata';
import watchlistAPI from './bg/watchlist';
import vaultAPI from './bg/vault';
import secretsAPI from './bg/secrets';
import passkeysAPI from './bg/passkeys';
import passwordsAPI from './bg/passwords';
import machinesAPI from './bg/machines';
import dictationAPI from './bg/dictation';
import speechAPI from './bg/speech';
import tvAPI from './bg/tv';
import sidebarWidgetsAPI from './bg/sidebar-widgets';
import objectsDevtoolsAPI from './bg/objects-devtools';
import browserImportAPI from './bg/browser-import';
import webmcpDevtoolsAPI from './bg/webmcp-devtools';
import aiShellAPI from './bg/ai-shell';
import aiChatsAPI from './bg/ai-chats';
import aiSitesAPI from './bg/ai-sites';
import sharedFilesAPI from './bg/shared-files';
import personasAPI from './bg/personas';
import inboxAPI from './bg/inbox';
import spaceChatAPI from './bg/space-chat';
import { WEBAPI as downloadsAPI } from '../ui/downloads';
import { WEBAPI as beakerBrowserAPI } from '../browser';

// external manifests
import aiManifest from './manifests/external/ai';
import capabilitiesManifest from './manifests/external/capabilities';
import contactsManifest from './manifests/external/contacts';
import fsManifest from './manifests/external/fs';
import markdownManifest from './manifests/external/markdown';
import modelContextManifest from './manifests/external/model-context';
import panesManifest from './manifests/external/panes';
import peersocketsManifest from './manifests/external/peersockets';
import objectsManifest from './manifests/external/objects';
import schemasManifest from './manifests/external/schemas';
import sessionManifest from './manifests/external/session';
import shellManifest from './manifests/external/shell';

// external apis
import aiAPI from './bg/ai';
import capabilitiesAPI from './bg/capabilities';
import contactsAPI from './bg/contacts';
import fsAPI from './bg/fs';
// NOTE: bg/hyperdrive.js + bg/autobase.js are no longer exposed as public APIs (ADR-0010).
// They remain as INTERNAL implementations that bg/fs.js delegates to behind nomad.fs.
import markdownAPI from './bg/markdown';
import modelContextAPI from './bg/model-context';
import panesAPI from './bg/panes';
import peersocketsAPI from './bg/peersockets';
import objectsAPI from './bg/objects';
import schemasAPI from './bg/schemas';
import sessionAPI from './bg/session';
import * as shellAPI from './bg/shell';

// experimental manifests
import experimentalCapturePageManifest from './manifests/external/experimental/capture-page';
import experimentalGlobalFetchManifest from './manifests/external/experimental/global-fetch';

// experimental apis
import experimentalCapturePageAPI from './bg/experimental/capture-page';
import experimentalGlobalFetchAPI from './bg/experimental/global-fetch';

const INTERNAL_ORIGIN_REGEX = /^(nomad:)/i;
const SITE_ORIGIN_REGEX = /^(nomad:|hyper:|https?:|data:)/i;

// exported api
// =

export const setup = function () {
  // internal apis
  rpc.exportAPI('logger', loggerManifest, Object.assign({}, auditLogAPI, loggerAPI), internalOnly);
  rpc.exportAPI('nomad-browser', beakerBrowserManifest, beakerBrowserAPI, internalOnly);
  rpc.exportAPI('nomad-filesystem', nomadFilesystemManifest, nomadFilesystemAPI, internalOnly);
  rpc.exportAPI('bookmarks', bookmarksManifest, bookmarksAPI, internalOnly);
  rpc.exportAPI('downloads', downloadsManifest, downloadsAPI, internalOnly);
  rpc.exportAPI('drives', drivesManifest, drivesAPI, internalOnly);
  rpc.exportAPI('folder-sync', folderSyncManifest, folderSyncAPI, internalOnly);
  rpc.exportAPI('history', historyManifest, historyAPI, internalOnly);
  rpc.exportAPI('hyperdebug', hyperdebugManifest, hyperdebugAPI, internalOnly);
  rpc.exportAPI('sitedata', sitedataManifest, sitedataAPI, internalOnly);
  rpc.exportAPI('watchlist', watchlistManifest, watchlistAPI, internalOnly);
  rpc.exportAPI('vault', vaultManifest, vaultAPI, internalOnly);
  rpc.exportAPI('secrets', secretsManifest, secretsAPI, internalOnly);
  rpc.exportAPI('passkeys', passkeysManifest, passkeysAPI, internalOnly);
  rpc.exportAPI('passwords', passwordsManifest, passwordsAPI, internalOnly);
  rpc.exportAPI('machines', machinesManifest, machinesAPI, internalOnly);
  rpc.exportAPI('dictation', dictationManifest, dictationAPI, internalOnly);
  rpc.exportAPI('speech', speechManifest, speechAPI, internalOnly);
  rpc.exportAPI('tv', tvManifest, tvAPI, internalOnly);
  rpc.exportAPI('sidebar-widgets', sidebarWidgetsManifest, sidebarWidgetsAPI, internalOnly);
  rpc.exportAPI('objects-devtools', objectsDevtoolsManifest, objectsDevtoolsAPI, internalOnly);
  rpc.exportAPI('browser-import', browserImportManifest, browserImportAPI, internalOnly);
  rpc.exportAPI('webmcp-devtools', webmcpDevtoolsManifest, webmcpDevtoolsAPI, internalOnly);
  rpc.exportAPI('ai-shell', aiShellManifest, aiShellAPI, internalOnly);
  rpc.exportAPI('ai-chats', aiChatsManifest, aiChatsAPI, internalOnly);
  rpc.exportAPI('ai-sites', aiSitesManifest, aiSitesAPI, internalOnly);
  rpc.exportAPI('shared-files', sharedFilesManifest, sharedFilesAPI, internalOnly);
  rpc.exportAPI('personas', personasManifest, personasAPI, internalOnly);
  rpc.exportAPI('inbox', inboxManifest, inboxAPI, internalOnly);
  rpc.exportAPI('space-chat', spaceChatManifest, spaceChatAPI, internalOnly);

  // external apis
  rpc.exportAPI('ai', aiManifest, aiAPI, secureOnly('ai'));
  rpc.exportAPI('capabilities', capabilitiesManifest, capabilitiesAPI, secureOnly('capabilities'));
  rpc.exportAPI('contacts', contactsManifest, contactsAPI, secureOnly('contacts'));
  rpc.exportAPI('fs', fsManifest, fsAPI, secureOnly('fs'));
  rpc.exportAPI('markdown', markdownManifest, markdownAPI);
  rpc.exportAPI('model-context', modelContextManifest, modelContextAPI, secureOnly('model-context'));
  rpc.exportAPI('panes', panesManifest, panesAPI, secureOnly('panes'));
  rpc.exportAPI('schemas', schemasManifest, schemasAPI);
  rpc.exportAPI('session', sessionManifest, sessionAPI, secureOnly('session'));
  rpc.exportAPI('peersockets', peersocketsManifest, peersocketsAPI, secureOnly('peersockets'));
  rpc.exportAPI('objects', objectsManifest, objectsAPI, secureOnly('objects'));
  rpc.exportAPI('shell', shellManifest, shellAPI, secureOnly('shell'));

  // experimental apis
  rpc.exportAPI(
    'experimental-capture-page',
    experimentalCapturePageManifest,
    experimentalCapturePageAPI,
    secureOnly
  );
  rpc.exportAPI(
    'experimental-global-fetch',
    experimentalGlobalFetchManifest,
    experimentalGlobalFetchAPI,
    secureOnly
  );
};

function internalOnly(event, methodName, args) {
  if (!(event && event.sender)) {
    return false;
  }
  var senderInfo = getSenderInfo(event);
  return senderInfo.isMainFrame && INTERNAL_ORIGIN_REGEX.test(senderInfo.url);
}

const secureOnly = (apiName) => (event, methodName, args) => {
  if (!(event && event.sender)) {
    return false;
  }
  var senderInfo = getSenderInfo(event);
  if (!SITE_ORIGIN_REGEX.test(senderInfo.url)) {
    return false;
  }
  if (!senderInfo.isMainFrame) {
    return frameMayCall(apiName, methodName, args, senderInfo.url, senderInfo.topUrl);
  }
  return true;
};

// Which frame sent the call. Electron's senderFrame says it exactly; the pane's frame ids are
// routing ids, which a frame in another process (a hyper:// frame on a nomad:// page) can share
// with the top frame, so they're only a fallback.
function getSenderInfo(event): { isMainFrame: boolean; url: string; topUrl: string } {
  const topUrl = safeUrl(() => event.sender.getURL());
  const frame = safeUrl(() => event.senderFrame) as any;
  if (frame && typeof frame === 'object') {
    return { isMainFrame: !frame.parent, url: safeUrl(() => frame.url), topUrl };
  }
  var tab = findTab(event.sender);
  if (tab) return { ...tab.getIPCSenderInfo(event), topUrl };
  return { isMainFrame: true, url: topUrl, topUrl };
}

// senderFrame and its url throw once the frame is gone.
function safeUrl(get: () => any): any {
  try {
    return get() ?? '';
  } catch {
    return '';
  }
}
