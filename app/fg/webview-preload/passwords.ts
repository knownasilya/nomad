import { ipcRenderer } from 'electron';

// Saved passwords (#303, ADR-0056), the page's side. Runs in the preload's isolated world (world
// 999), so the page's scripts never see it. It does two things:
// - When the user signs in (a form with a password is sent: submit, a click on its button, Enter
//   in it), it tells bg the username and password typed, and bg asks whether to save them
//   (bg/ui/passwords.ts). bg reads the site from the frame, never from here.
// - bg calls window.__nomadPasswords for the context menu: what the right-click was on, filling a
//   saved login in, and putting a suggested password in the field.
// Top frame only, like Highlights.

const CONTEXT_MAX_AGE = 3000;
const RESEND_MS = 5000;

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
export function readLogin(scope: ParentNode): { username: string; password: string } | null {
  const pws = passwordsIn(scope).filter((el) => el.value);
  if (!pws.length) return null;
  let pw = pws[0];
  if (pws.length === 2 && pws[0].value !== pws[1].value) pw = pws[1];
  else if (pws.length >= 3) pw = pws[1];
  const user = usernameFor(pws[0], scope);
  return { username: (user?.value || '').trim(), password: pw.value };
}

export function setupPasswords() {
  if (window.top !== window) return;
  let context: { at: number; el: Field } | null = null;
  let lastSent = { key: '', at: 0 };

  const send = (scope: ParentNode) => {
    const login = readLogin(scope);
    if (!login) return;
    const key = login.username + '\u0000' + login.password;
    if (key === lastSent.key && Date.now() - lastSent.at < RESEND_MS) return;
    lastSent = { key, at: Date.now() };
    ipcRenderer.send('nomad-passwords:submitted', login);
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

  Object.defineProperty(window, '__nomadPasswords', {
    value: Object.freeze({
      // What the last right-click was on: a password field (with its rules, for a suggestion) or
      // the username field of a form that has one. Null for anything else.
      context() {
        const el = fieldOf();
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
      // Fill a saved login into the form the right-click was in.
      fill(username: string, password: string) {
        const el = fieldOf();
        if (!el) return false;
        const scope = scopeOf(el);
        const pw = isPassword(el) ? el : passwordsIn(scope)[0] || null;
        const user = isUserField(el) ? el : usernameFor(pw, scope);
        if (user && username) setValue(user, username);
        if (pw) setValue(pw, password);
        return !!pw || !!user;
      },
      // Put a suggested password in the field, and in a confirm field beside it.
      suggest(password: string) {
        const el = fieldOf();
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
