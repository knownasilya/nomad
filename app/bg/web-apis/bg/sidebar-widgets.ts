// Internal web API: nomad.sidebarWidgets (bg/ui/sidebar-widgets.ts), the widgets pinned to the
// desktop sidebar (ADR-0060 amendment 2). nomad:// pages only (bg.ts internalOnly), and their main
// frames: a widget's own frame never reaches it. setHeight and showMenu answer only the shelf view.

import { EventEmitter } from 'events';
import emitStream from 'emit-stream';
import { Menu, dialog } from 'electron';
import * as sidebarWidgets from '../../ui/sidebar-widgets';
import * as sidebarShelf from '../../ui/subwindows/sidebar-shelf';
import * as driveWidgets from '../../ui/drive-widgets';
import * as tabManager from '../../ui/tabs/manager';
import * as filesystem from '../../filesystem/index';
import { spaceKeyOf } from './vault-apps';
import { findWebContentsParentWindow } from '../../lib/electron';
import { MAX_PINNED, parseKey, widgetKey } from '../../../../shared/sidebar-widgets.mjs';

// The caller's local Space id: its tab's (or the shelf view's), else the Space its window shows.
function spaceIdOf(ctx: any): number {
  const sender = ctx?.sender;
  let id = sender ? filesystem.getSpaceIdForWebContents(sender.id) : null;
  if (!id && sender) {
    const win = sidebarShelf.windowOf(sender.id) || findWebContentsParentWindow(sender);
    if (win) id = tabManager.getWindowActiveSpaceId(win);
  }
  return Number(id) || 1;
}

function shelfWindow(ctx: any) {
  const win = ctx?.sender ? sidebarShelf.windowOf(ctx.sender.id) : null;
  if (!win) throw new Error('Only the sidebar’s shelf can do that');
  return win;
}

const keyOf = (key: unknown) => {
  if (!parseKey(key)) throw new Error('Not a widget');
  return String(key);
};

export default {
  async list() {
    const spaceId = spaceIdOf(this);
    const state = sidebarWidgets.forSpace(spaceId);
    return { ...state, max: MAX_PINNED };
  },

  watch() {
    const spaceId = spaceIdOf(this);
    const out = new EventEmitter();
    const changed = (e: { spaceId: number }) => {
      if (e.spaceId === spaceId) out.emit('changed', {});
    };
    sidebarWidgets.events.on('changed', changed);
    const stream = emitStream(out);
    stream.on('close', () => sidebarWidgets.events.removeListener('changed', changed));
    return stream;
  },

  async forDrive(url: unknown) {
    const spaceId = spaceIdOf(this);
    const drive = await driveWidgets.driveKeyOf(String(url || ''));
    if (!drive) return null;
    const pinned = await sidebarWidgets.pinnedIds(spaceId, drive);
    const state = sidebarWidgets.forSpace(spaceId);
    return { drive, pinned, count: state.widgets.length, max: MAX_PINNED, writable: state.writable };
  },

  async pin(url: unknown, id: unknown) {
    return sidebarWidgets.pin(spaceIdOf(this), String(url || ''), String(id || ''));
  },

  async unpin(key: unknown) {
    await sidebarWidgets.unpin(spaceIdOf(this), keyOf(key));
  },

  async move(key: unknown, to: unknown) {
    await sidebarWidgets.move(spaceIdOf(this), keyOf(key), Number(to));
  },

  async fold(key: unknown, folded: unknown) {
    await sidebarWidgets.fold(spaceIdOf(this), keyOf(key), !!folded);
  },

  async setHeight(px: unknown) {
    shelfWindow(this);
    sidebarShelf.setHeight(this.sender.id, px);
  },

  // A widget's menu (its ⋯ button or a right-click on its header). Refresh is the page's own; the
  // rest is done here.
  async showMenu(key: unknown, at?: { x?: unknown; y?: unknown }) {
    const win = shelfWindow(this);
    const k = keyOf(key);
    const spaceId = spaceIdOf(this);
    const state = sidebarWidgets.forSpace(spaceId);
    const i = state.widgets.findIndex((w) => w.key === k);
    if (i < 0) return null;
    const w = state.widgets[i];
    const fail = (err: any) => {
      if (win.isDestroyed()) return;
      dialog
        .showMessageBox(win, {
          type: 'warning',
          message: 'Could not change the sidebar’s widgets',
          detail: err?.message || String(err),
        })
        .catch(() => {});
    };
    return new Promise<string | null>((resolve) => {
      const pick = (v: string | null, run?: () => Promise<unknown> | void) => () => {
        resolve(v);
        Promise.resolve()
          .then(() => run?.())
          .catch(fail);
      };
      const menu = Menu.buildFromTemplate([
        { label: 'Refresh', enabled: !w.folded && !w.gone, click: pick('refresh') },
        {
          label: w.folded ? 'Open' : 'Fold',
          click: pick(null, () => sidebarWidgets.fold(spaceId, k, !w.folded)),
        },
        { type: 'separator' },
        {
          label: 'Move Up',
          enabled: state.writable && i > 0,
          click: pick(null, () => sidebarWidgets.move(spaceId, k, i - 1)),
        },
        {
          label: 'Move Down',
          enabled: state.writable && i < state.widgets.length - 1,
          click: pick(null, () => sidebarWidgets.move(spaceId, k, i + 1)),
        },
        { type: 'separator' },
        {
          label: 'Open the Drive',
          click: pick(null, () => {
            tabManager.create(win, `hyper://${w.drive}/`, { setActive: true });
          }),
        },
        {
          label: 'Add to Home Page',
          enabled: !w.gone,
          click: pick(null, async () => {
            const space = await spaceKeyOf(spaceId);
            await driveWidgets.add(space, `hyper://${w.drive}/`, w.id);
          }),
        },
        { type: 'separator' },
        {
          label: 'Unpin From Sidebar',
          enabled: state.writable,
          click: pick(null, () => sidebarWidgets.unpin(spaceId, widgetKey(w))),
        },
      ]);
      // Under the button that opened it (`at`, in the page), else where the pointer is.
      const box = sidebarShelf.boundsOf(win);
      const x = Math.round(Number(at?.x));
      const y = Math.round(Number(at?.y));
      const place = box && Number.isFinite(x) && Number.isFinite(y) ? { x: box.x + x, y: box.y + y } : {};
      menu.popup({ window: win, ...place, callback: () => setTimeout(() => resolve(null), 100) });
    });
  },
};
