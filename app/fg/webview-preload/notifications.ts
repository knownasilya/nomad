import { ipcRenderer, webFrame } from 'electron';

// A website's own notifications (the page's `new Notification(…)`): a click on one shows the tab
// it came from, switching the window to that tab's Space (bg/ui/notification-open.ts). Electron
// gives bg no event for it, so the page's side watches for it.
//
// A small script in the page's main world wraps `Notification` so each one it makes gets a click
// listener. Only a click the browser itself dispatched counts (`isTrusted`, which a page can't
// fake), and the script tells this isolated world through an event whose name is random per page
// load, kept in the script's closure, so the page can't call it or listen to it. bg finds the tab
// from the frame that sent the IPC. Notifications a service worker shows (showNotification) aren't
// covered: their clicks go to the worker.

/** Runs in the page's main world, from its `toString()`: no imports, nothing from outside. */
function installNotificationClicks(secret: string) {
  const N = window.Notification;
  if (typeof N !== 'function') return;
  const apply = Reflect.apply;
  const construct = Reflect.construct;
  const add = EventTarget.prototype.addEventListener;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const Ev = Event;
  const target = window;
  const onClick = (e: Event) => {
    if (e && e.isTrusted === true) apply(dispatch, target, [new Ev(secret)]);
  };
  const wrapped = new Proxy(N, {
    construct(t, args, newTarget) {
      const n = construct(t, args, newTarget);
      try {
        apply(add, n, ['click', onClick]);
      } catch {}
      return n;
    },
  });
  const desc = Object.getOwnPropertyDescriptor(window, 'Notification');
  Object.defineProperty(window, 'Notification', {
    configurable: desc ? desc.configurable : true,
    enumerable: desc ? desc.enumerable : false,
    writable: desc && 'writable' in desc ? desc.writable : true,
    value: wrapped,
  });
}

function randomName() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `nomad-notification-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function setupNotifications() {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return;
  const secret = randomName();
  window.addEventListener(secret, () => ipcRenderer.send('nomad-notifications:clicked'));
  webFrame
    .executeJavaScript(`(${installNotificationClicks.toString()})(${JSON.stringify(secret)}); undefined`)
    .catch((err) => console.warn('[notifications] could not set up', err));
}
