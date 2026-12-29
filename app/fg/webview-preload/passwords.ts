import { ipcRenderer } from 'electron';

// Saved passwords (#303, ADR-0056), the page's side. Runs in the preload's isolated world (world
// 999), so the page's scripts never see it. It does two things:
// - When the user sends a form with a password (submit, a click on its button, Enter in it), it
//   tells bg the username and password typed. bg only holds them: it asks whether to save them once
//   the sign-in went through, when the page goes to a new address or the form goes away
//   (bg/ui/passwords.ts), so nothing opens over the page while it is still signing in. bg reads the
//   site from the frame, never from here.
// - bg calls window.__nomadPasswords for the context menu: what the right-click was on, filling a
//   saved login in, and putting a suggested password in the field.
// - A click in a sign-in form's username or password field (or typing in its username field, or
//   the down arrow there) asks bg for the list of saved logins under it. bg draws that list in a
//   view of its own (bg/ui/subwindows/login-suggestions.ts), so the page never sees the usernames;
//   this side only forwards the arrow keys, Enter and Escape while the list is open, and fills the
//   login the user picks.
// Top frame only, like Highlights.

const CONTEXT_MAX_AGE = 3000;
const RESEND_MS = 5000;
// After a form is sent: how often to look whether its password field went away (a sign-in that
// never leaves the page), how long it must stay away, and how long to keep looking.
const GONE_POLL_MS = 250;
const GONE_FOR_MS = 1000;
const GONE_WATCH_MS = 30000;

type Field = HTMLInputElement;

const TEXTY = new Set(['text', 'email', 'tel', '']);

function visible(el: Element) {
  return el instanceof HTMLElement && el.getClientRects().length > 0;
}
function isPassword(el: unknown): el is Field {
  return el instanceof HTMLInputElement && el.type === 'password';
}
function isUserField(el: unknown): el is Field {
  return el instanceof HTMLInputElement && TEXTY.has(el.type);
}
function scopeOf(el: Element | null): ParentNode {
  return (el && (el as Field).form) || document;
}
function passwordsIn(scope: ParentNode): Field[] {
  return [...scope.querySelectorAll('input[type=password]')].filter((el) => visible(el) && !(el as Field).disabled) as Field[];
}

// The username field for a password field: one marked autocomplete=username, else the last text
// or email field before it.
function usernameFor(pw: Field | null, scope: ParentNode): Field | null {
  const marked = scope.querySelector('input[autocomplete~="username"]');
  if (marked instanceof HTMLInputElement && visible(marked)) return marked;
  const inputs = [...scope.querySelectorAll('input')].filter((el) => visible(el)) as Field[];
  const at = pw ? inputs.indexOf(pw) : inputs.length;
  for (let i = (at < 0 ? inputs.length : at) - 1; i >= 0; i--) {
    const el = inputs[i];
    if (isUserField(el) && !/search/i.test(el.name + ' ' + el.id + ' ' + (el.getAttribute('role') || ''))) return el;
  }
  return null;
}

// Set a field's value the way typing does, so the page's framework sees it.
function setValue(el: Field, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

// The new password and the username a form holds as it is sent, or null when it holds none.
// Two password fields with different values are a change of password (current, new); three are
// current, new and confirm; two equal ones are a new account.
export function readLogin(scope: ParentNode): { username: string; password: string; field: Field } | null {
  const pws = passwordsIn(scope).filter((el) => el.value);
  if (!pws.length) return null;
  let pw = pws[0];
  if (pws.length === 2 && pws[0].value !== pws[1].value) pw = pws[1];
  else if (pws.length >= 3) pw = pws[1];
  const user = usernameFor(pws[0], scope);
  return { username: (user?.value || '').trim(), password: pw.value, field: pw };
}

// Whether the page shows a sign-in form: a password field that isn't for a new password. bg asks
// the page it lands on after a form was sent; the same site showing one again means the sign-in
// didn't go through.
export function loginFormShown(): boolean {
  return passwordsIn(document).some((el) => !/new-password/.test(el.autocomplete || ''));
}

// Which list a field gets under it: its saved logins, or none. A sign-up or new-password field gets
// none (a saved login doesn't belong there). A username field counts when it's marked
// autocomplete=username (a sign-in page that asks for the password on the next step) or is the
// username of a form with a password field.
export function suggestKind(el: unknown): 'username' | 'password' | null {
  if (!(el instanceof HTMLInputElement) || el.disabled || el.readOnly || !visible(el)) return null;
  const scope = scopeOf(el);
  const pws = passwordsIn(scope);
  const auto = el.autocomplete || '';
  if (isPassword(el)) {
    if (/new-password/.test(auto)) return null;
    if (/current-password/.test(auto)) return 'password';
    return pws.length === 1 ? 'password' : null;
  }
  if (!isUserField(el)) return null;
  if (pws.length && /new-password/.test(pws[0].autocomplete || '') && pws.every((p) => !/current-password/.test(p.autocomplete || ''))) return null;
  if (/(^|\s)username(\s|$)/.test(auto)) return 'username';
  if (pws.length === 1 && usernameFor(pws[0], scope) === el) return 'username';
  return null;
}

export function setupPasswords() {
  if (window.top !== window) return;
  let context: { at: number; el: Field } | null = null;
  // The field the context menu was opened on, kept until the next right-click: picking Fill
  // Password can take a while (a submenu, then Touch ID), longer than CONTEXT_MAX_AGE.
  let menuTarget: Field | null = null;
  let lastSent = { key: '', at: 0 };

  // The password field of the form last sent, watched until it goes away (then bg asks to save) or
  // the page leaves (then bg sees the navigation itself).
  let watching: { field: Field; until: number; goneSince: number; timer: ReturnType<typeof setInterval> } | null = null;
  const stopWatching = () => {
    if (watching) clearInterval(watching.timer);
    watching = null;
  };
  const watchGone = (field: Field) => {
    stopWatching();
    const w = {
      field,
      until: Date.now() + GONE_WATCH_MS,
      goneSince: 0,
      timer: setInterval(() => {
        const now = Date.now();
        if (now > w.until) return stopWatching();
        const gone = !w.field.isConnected || !visible(w.field);
        if (!gone) {
          w.goneSince = 0;
          return;
        }
        if (!w.goneSince) w.goneSince = now;
        else if (now - w.goneSince >= GONE_FOR_MS) {
          stopWatching();
          ipcRenderer.send('nomad-passwords:form-gone');
        }
      }, GONE_POLL_MS),
    };
    watching = w;
  };
  window.addEventListener('pagehide', stopWatching);

  const send = (scope: ParentNode) => {
    const login = readLogin(scope);
    if (!login) return;
    watchGone(login.field);
    const key = login.username + '\u0000' + login.password;
    if (key === lastSent.key && Date.now() - lastSent.at < RESEND_MS) return;
    lastSent = { key, at: Date.now() };
    ipcRenderer.send('nomad-passwords:submitted', { username: login.username, password: login.password, origin: location.origin });
  };

  document.addEventListener('submit', (e) => {
    if (e.target instanceof HTMLFormElement) send(e.target);
  }, true);

  // Many sign-in pages never send a form: they read the fields on a button's click.
  document.addEventListener('click', (e) => {
    const btn = (e.target as Element | null)?.closest?.('button, input[type=submit], input[type=image], [role=button]');
    if (!btn) return;
    const scope = scopeOf(btn);
    if (passwordsIn(scope).length) send(scope);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    const scope = scopeOf(e.target);
    if (passwordsIn(scope).length) send(scope);
  }, true);

  window.addEventListener('contextmenu', (e) => {
    const el = e.composedPath()[0];
    context = el instanceof HTMLInputElement ? { at: Date.now(), el } : null;
  }, true);

  const fieldOf = () => (context && Date.now() - context.at < CONTEXT_MAX_AGE && context.el.isConnected ? context.el : null);

  // The list of saved logins under a field. `listFor` is the field it was asked for; `listOpen`
  // whether bg says it shows; `choosing` whether the user moved through it with the arrow keys, so
  // Enter picks a login rather than sending the form.
  let listFor: Field | null = null;
  let listOpen = false;
  let choosing = false;
  ipcRenderer.on('nomad-passwords:suggest-state', (_e, state) => {
    listOpen = !!state?.open;
    if (!listOpen) choosing = false;
  });
  const askList = (el: Field) => {
    const kind = suggestKind(el);
    if (!kind) return closeList();
    listFor = el;
    choosing = false;
    const r = el.getBoundingClientRect();
    ipcRenderer.send('nomad-passwords:field', {
      kind,
      rect: { left: r.left, top: r.top, bottom: r.bottom, width: r.width },
      typed: kind === 'username' ? el.value.slice(0, 256) : '',
    });
  };
  const closeList = () => {
    choosing = false;
    if (!listFor && !listOpen) return;
    listFor = null;
    listOpen = false;
    ipcRenderer.send('nomad-passwords:field-close');
  };

  document.addEventListener('mousedown', (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    const el = e.composedPath()[0];
    if (el instanceof HTMLInputElement && suggestKind(el)) {
      // After the click has moved focus and the caret, so the field is where it'll stay.
      setTimeout(() => el.isConnected && askList(el), 0);
    } else if (listFor) {
      closeList();
    }
  }, true);

  document.addEventListener('input', (e) => {
    if (!e.isTrusted) return;
    const el = e.composedPath()[0];
    if (!(el instanceof HTMLInputElement)) return;
    if (suggestKind(el) === 'username') askList(el);
    else if (el === listFor) closeList(); // typing a password of their own
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    const el = e.composedPath()[0];
    if (!(el instanceof HTMLInputElement)) return;
    if (el !== listFor || !listOpen) {
      if (e.key === 'ArrowDown' && !e.altKey && !e.metaKey && suggestKind(el)) askList(el);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopImmediatePropagation();
      choosing = true;
      ipcRenderer.send('nomad-passwords:field-key', e.key === 'ArrowDown' ? 'down' : 'up');
    } else if (e.key === 'Enter' && choosing) {
      e.preventDefault();
      e.stopImmediatePropagation();
      ipcRenderer.send('nomad-passwords:field-key', 'enter');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeList();
    } else if (e.key === 'Tab') {
      closeList();
    }
  }, true);

  // Focus moving elsewhere in the page closes it. Focus leaving the page (a click in the list
  // itself, another app) is bg's to judge.
  document.addEventListener('focusout', (e) => {
    if (e.target !== listFor) return;
    setTimeout(() => {
      if (document.hasFocus() && document.activeElement !== listFor) closeList();
    }, 0);
  }, true);
  window.addEventListener('blur', () => listOpen && ipcRenderer.send('nomad-passwords:field-blur'));
  window.addEventListener('scroll', () => listFor && closeList(), true);
  window.addEventListener('resize', () => listFor && closeList());
  window.addEventListener('pagehide', () => closeList());
  document.addEventListener('visibilitychange', () => document.hidden && closeList());

  Object.defineProperty(window, '__nomadPasswords', {
    value: Object.freeze({
      loginFormShown,
      // What the last right-click was on: a password field (with its rules, for a suggestion) or
      // the username field of a form that has one. Null for anything else.
      context() {
        const el = fieldOf();
        menuTarget = el;
        if (!el) return null;
        const scope = scopeOf(el);
        if (isPassword(el)) {
          return {
            field: 'password',
            newPassword: /new-password/.test(el.autocomplete || '') || passwordsIn(scope).length > 1,
            rules: {
              passwordrules: el.getAttribute('passwordrules'),
              minlength: el.getAttribute('minlength'),
              maxlength: el.getAttribute('maxlength'),
              pattern: el.getAttribute('pattern'),
            },
          };
        }
        if (isUserField(el) && passwordsIn(scope).length) return { field: 'username' };
        return null;
      },
      // Fill a saved login into the form the right-click was in (`from` 'menu'), or the one whose
      // field the list of saved logins is open under ('list').
      fill(username: string, password: string, from: 'menu' | 'list' = 'menu') {
        const el = from === 'list' ? listFor : menuTarget;
        if (from === 'list') closeList();
        if (!el || !el.isConnected) return false;
        const scope = scopeOf(el);
        const pw = isPassword(el) ? el : passwordsIn(scope)[0] || null;
        const user = isUserField(el) ? el : usernameFor(pw, scope);
        if (user && username) setValue(user, username);
        if (pw) setValue(pw, password);
        return !!pw || !!user;
      },
      // Put a suggested password in the field, and in a confirm field beside it.
      suggest(password: string) {
        const el = menuTarget && menuTarget.isConnected ? menuTarget : null;
        if (!el || !isPassword(el)) return false;
        const scope = scopeOf(el);
        const all = passwordsIn(scope);
        setValue(el, password);
        for (const other of all) {
          if (other === el || /current-password/.test(other.autocomplete || '')) continue;
          if (all.indexOf(other) > all.indexOf(el) && !other.value) setValue(other, password);
        }
        return true;
      },
    }),
  });
}
