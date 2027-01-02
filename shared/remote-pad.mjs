// nomad/shared/remote-pad.mjs
//
// The phone as a remote and a game controller for one of the user's computers (ADR-0064): what the
// two say to each other. They say it over the proved link live Notes use (shared/note-live.mjs
// createNoteLink, on a protocol of its own): each side signs the other's challenge with its Vault
// writer key, so only a Device the user's Vault lists can press a button here.
//
//   phone -> computer
//     USE { name }                     this phone is the remote now
//     PAD { buttons, x, y, x2, y2 }    everything held now, on each change. The whole state, so a
//                                      late or lost frame never leaves a button stuck
//     TEXT { text, done }              the whole text of the field in use; done presses Enter
//     SAY { text }                     something the user said, for TV mode to do
//     VOLUME { by }                    -1..1, louder or quieter
//     TV {}                            show TV mode
//     BYE {}                           done
//   computer -> phone
//     SCREEN { name, on, screen, title, field }   once a Device checks out, and on each change while a phone
//                                      is in use. on: phones may control this computer
//     RUMBLE { ms, strong }            shake
//
// Pure, with no imports of its own but the link's: desktop (app/bg/ui/phone-remote.ts) and the phone's
// backend (mobile/backend/lib/remote-pad.mjs) both run it. Tests: tests/unit/remote-pad.test.js.

export const REMOTE_PROTOCOL = 'nomad/remote-pad';

export const REMOTE = Object.freeze({
  USE: 'use',
  PAD: 'pad',
  TEXT: 'text',
  SAY: 'say',
  VOLUME: 'volume',
  TV: 'tv',
  BYE: 'bye',
  SCREEN: 'screen',
  RUMBLE: 'rumble',
});

// nomad.input's buttons (shared/page-input.mjs), in the Gamepad API's order, and the remote's Play.
export const PAD_BUTTONS = Object.freeze([
  'ok', 'back', 'x', 'y', 'l1', 'r1', 'l2', 'r2', 'view', 'menu', 'l3', 'r3', 'up', 'down', 'left', 'right', 'home',
]);
export const REMOTE_BUTTONS = Object.freeze([...PAD_BUTTONS, 'play']);

export const MAX_TEXT = 500;
// A phone says what it holds again this often; one not heard from for longer let go of everything.
export const PAD_AGAIN_MS = 1000;
export const PAD_SILENT_MS = 3000;

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const axis = (v) => (Number.isFinite(v) ? Math.round(Math.max(-1, Math.min(1, v)) * 100) / 100 : 0);

const SCREENS = ['tv', 'page', 'none'];

/** The link's `decodeOther`: a frame with only what it may carry, or null. */
export function decodeRemote(f) {
  switch (f?.t) {
    case REMOTE.USE:
      return { t: f.t, name: str(f.name, 60).trim() || 'Phone' };
    case REMOTE.PAD:
      return padFrame(f);
    case REMOTE.TEXT:
      return typeof f.text === 'string' ? { t: f.t, text: str(f.text, MAX_TEXT), done: f.done === true } : null;
    case REMOTE.SAY: {
      const text = str(f.text, MAX_TEXT).trim();
      return text ? { t: f.t, text } : null;
    }
    case REMOTE.VOLUME:
      return Number.isFinite(f.by) ? { t: f.t, by: axis(f.by) } : null;
    case REMOTE.TV:
    case REMOTE.BYE:
      return { t: f.t };
    case REMOTE.SCREEN:
      return screenFrame(f);
    case REMOTE.RUMBLE:
      return { t: f.t, ms: Math.max(0, Math.min(2000, Number(f.ms) || 0)), strong: Math.max(0, axis(f.strong)) };
    default:
      return null; // a newer Device's frame
  }
}

export function padFrame({ buttons = [], x = 0, y = 0, x2 = 0, y2 = 0 } = {}) {
  const held = Array.isArray(buttons) ? REMOTE_BUTTONS.filter((b) => buttons.includes(b)) : [];
  return { t: REMOTE.PAD, buttons: held, x: axis(x), y: axis(y), x2: axis(x2), y2: axis(y2) };
}

/** What the computer shows. name: its own, for one the Vault has no name for. field: the text field in use there, { label, text, secret }, or null. */
export function screenFrame({ name = '', on = true, screen = 'none', title = '', field = null } = {}) {
  const secret = field?.secret === true;
  return {
    t: REMOTE.SCREEN,
    name: str(name, 60),
    on: on !== false,
    screen: SCREENS.includes(screen) ? screen : 'page',
    title: str(title, 120),
    field: field && typeof field === 'object'
      ? { label: str(field.label, 80), text: secret ? '' : str(field.text, MAX_TEXT), secret }
      : null,
  };
}

/** Which of `now`'s buttons weren't held in `before`. */
export function newlyPressed(before, now) {
  const had = new Set(before || []);
  return (now || []).filter((b) => !had.has(b));
}

/** A held state as the Gamepad API would show it. `play` isn't one of its buttons: it goes last. */
export function gamepadShape({ id, name, buttons = [], x = 0, y = 0, x2 = 0, y2 = 0 }) {
  return {
    id,
    name,
    remote: true,
    mapping: 'standard',
    connected: true,
    axes: [x, y, x2, y2],
    buttons: REMOTE_BUTTONS.map((b) => ({ pressed: buttons.includes(b), value: buttons.includes(b) ? 1 : 0 })),
  };
}
