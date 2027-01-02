// The user's phone as a remote and a controller (ADR-0064), in the page: what bg/ui/phone-remote.ts
// sends to the page in front. To a page that uses nomad.input the phone is one more controller. On
// any other page its direction pad is the arrow keys, and Play, skip and volume work the page's own
// player. It also tells bg which text field is in use, so the phone can show what it types into.
//
// All of it stays in this isolated world: a page can't see that a phone is there, other than as a
// controller, and can't ask for a key.

import { ipcRenderer } from 'electron';
import { gamepadShape, newlyPressed } from '../../../shared/remote-pad.mjs';

// What createInput reads (shared/page-input.mjs `extra`).
export const remotePads: { pads: any[]; used?: boolean; wake?: () => void } = { pads: [] };

const KEYS: Record<string, string> = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', ok: 'Return' };
const SKIP: Record<string, number> = { l1: -10, r1: 30, l2: -60, r2: 60 };
const TYPED = /^(text|search|url|email|tel|number|password|)$/i;

let watching = false;
const held = new Map<string, string[]>(); // phone -> buttons

export function setupPhoneRemote() {
  ipcRenderer.on('nomad-phone-remote:pad', (_e, pad) => {
    const before = held.get(pad.id);
    const pressed = newlyPressed(before, pad.buttons);
    held.set(pad.id, pad.buttons);
    remotePads.pads = remotePads.pads.filter((p) => p.id !== pad.id).concat({ ...gamepadShape(pad), vibrationActuator: motor(pad.id) });
    if (remotePads.used) remotePads.wake?.();
    // A guest's phone is a controller and nothing else.
    else if (!pad.guest) for (const b of pressed) pageButton(b);
  });
  // The phone left, or turned to another tab.
  ipcRenderer.on('nomad-phone-remote:gone', (_e, id) => {
    held.delete(id);
    remotePads.pads = remotePads.pads.filter((p) => p.id !== id);
    remotePads.wake?.();
  });
  ipcRenderer.on('nomad-phone-remote:text', (_e, msg) => typeText(String(msg?.text ?? '')));
  ipcRenderer.on('nomad-phone-remote:volume', (_e, by) => {
    for (const m of players()) {
      m.volume = Math.max(0, Math.min(1, Math.round((m.volume + Number(by)) * 100) / 100));
      if (by > 0) m.muted = false;
    }
  });
  ipcRenderer.on('nomad-phone-remote:watch', (_e, on) => {
    if (on && !watching) {
      document.addEventListener('focusin', sendField);
      document.addEventListener('focusout', sendFieldSoon);
      document.addEventListener('input', sendFieldSoon);
    } else if (!on && watching) {
      document.removeEventListener('focusin', sendField);
      document.removeEventListener('focusout', sendFieldSoon);
      document.removeEventListener('input', sendFieldSoon);
    }
    watching = !!on;
    if (watching) sendField();
  });
}

const motor = (id: string) => ({
  async playEffect(_kind: string, opts: any) {
    ipcRenderer.send('nomad-phone-remote:rumble', { id, ms: opts?.duration, strong: Math.max(opts?.strongMagnitude || 0, opts?.weakMagnitude || 0) });
  },
});

// A button on a page that doesn't use nomad.input.
function pageButton(button: string) {
  const media = mainPlayer();
  if (button === 'play' && media) return void (media.paused ? media.play().catch(() => {}) : media.pause());
  if (SKIP[button] && media) {
    media.currentTime = Math.max(0, Math.min(media.duration || Infinity, media.currentTime + SKIP[button]));
    return;
  }
  if (button === 'play') return ipcRenderer.send('nomad-phone-remote:key', 'Space');
  if (button === 'back') return ipcRenderer.send('nomad-phone-remote:key', document.fullscreenElement ? 'Escape' : 'Back');
  if (KEYS[button]) ipcRenderer.send('nomad-phone-remote:key', KEYS[button]);
}

// The page's players, in open shadow roots too.
function players(root: Document | ShadowRoot = document, out: HTMLMediaElement[] = []) {
  for (const el of root.querySelectorAll('*')) {
    if (el instanceof HTMLMediaElement) out.push(el);
    if (el.shadowRoot) players(el.shadowRoot, out);
  }
  return out;
}

// The one playing, else the biggest.
function mainPlayer() {
  const list = players().filter((m) => m.currentSrc);
  const size = (m: HTMLMediaElement) => m.clientWidth * m.clientHeight;
  return list.find((m) => !m.paused && !m.muted) || list.sort((a, b) => size(b) - size(a))[0];
}

function focused() {
  let el: any = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function fieldInUse(): HTMLInputElement | HTMLTextAreaElement | null {
  const el = focused();
  if (!el || el.disabled || el.readOnly) return null;
  return el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TYPED.test(el.type)) ? el : null;
}

let soon: any = 0;
function sendFieldSoon() {
  clearTimeout(soon);
  soon = setTimeout(sendField, 60); // a field losing focus to another says so once
}

function sendField() {
  clearTimeout(soon);
  const el = fieldInUse();
  const secret = (el as HTMLInputElement)?.type === 'password';
  ipcRenderer.send(
    'nomad-phone-remote:field',
    el && {
      label: el.getAttribute('aria-label') || el.labels?.[0]?.textContent?.trim() || el.placeholder || '',
      text: secret ? '' : el.value,
      secret,
    }
  );
}

function typeText(text: string) {
  const el = fieldInUse();
  if (!el || el.value === text) return;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
  el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText', data: text }));
}
