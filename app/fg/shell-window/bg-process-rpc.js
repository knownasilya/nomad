import * as rpc from 'pauls-electron-rpc';
import bookmarksManifest from '../../bg/web-apis/manifests/internal/bookmarks';
import browserManifest from '../../bg/web-apis/manifests/internal/browser';
import downloadsManifest from '../../bg/web-apis/manifests/internal/downloads';
import drivesManifest from '../../bg/web-apis/manifests/internal/drives';
import folderSyncManifest from '../../bg/web-apis/manifests/internal/folder-sync';
import historyManifest from '../../bg/web-apis/manifests/internal/history';
import fsManifest from '../../bg/web-apis/manifests/external/fs';
import aiShellManifest from '../../bg/web-apis/manifests/internal/ai-shell';
import dictationManifest from '../../bg/web-apis/manifests/internal/dictation';
import overlayManifest from '../../bg/rpc-manifests/overlay';
import spacesManifest from '../../bg/rpc-manifests/spaces';
import viewsManifest from '../../bg/rpc-manifests/views';
import watchlistManifest from '../../bg/web-apis/manifests/internal/watchlist';
import vaultManifest from '../../bg/web-apis/manifests/internal/vault';

export const bookmarks = rpc.importAPI('bookmarks', bookmarksManifest);
export const beakerBrowser = rpc.importAPI('nomad-browser', browserManifest);
export const downloads = rpc.importAPI('downloads', downloadsManifest);
export const drives = rpc.importAPI('drives', drivesManifest);
export const folderSync = rpc.importAPI('folder-sync', folderSyncManifest);
export const history = rpc.importAPI('history', historyManifest);
export const fs = rpc.importAPI('fs', fsManifest);
export const aiShell = rpc.importAPI('ai-shell', aiShellManifest);
// The AI Sidebar's microphone (bg/dictation).
export const dictation = rpc.importAPI('dictation', dictationManifest);
export const overlay = rpc.importAPI('background-process-overlay', overlayManifest);
export const spaces = rpc.importAPI('background-process-spaces', spacesManifest);
export const views = rpc.importAPI('background-process-views', viewsManifest);
export const watchlist = rpc.importAPI('watchlist', watchlistManifest);
// The user's names, for the URL bar (bg/hyper/names.ts).
export const vault = rpc.importAPI('vault', vaultManifest);
