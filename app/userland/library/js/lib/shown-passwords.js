// How long a password shown on My Library → Passwords stays on screen, and the timers that hide
// it again (views/passwords.js). A shown password also hides when the page goes out of view: the
// user switches tabs, Spaces or windows, or leaves for another page of My Library.

export const SHOW_MS = 30_000;

/** Words for the page: "30 seconds". */
export function showFor(ms = SHOW_MS) {
  const s = Math.round(ms / 1000);
  if (s >= 60 && s % 60 === 0) return s === 60 ? 'a minute' : `${s / 60} minutes`;
  return s === 1 ? '1 second' : `${s} seconds`;
}

/**
 * One timer per shown password. `start(id)` (again on each Show) calls `onHide(id)` after `ms`;
 * `stop(id)` and `stopAll()` cancel without calling it.
 */
export function hideTimers(onHide, { ms = SHOW_MS, set = setTimeout, clear = clearTimeout } = {}) {
  const timers = new Map();
  return {
    start(id) {
      if (timers.has(id)) clear(timers.get(id));
      timers.set(
        id,
        set(() => {
          timers.delete(id);
          onHide(id);
        }, ms)
      );
    },
    stop(id) {
      if (!timers.has(id)) return;
      clear(timers.get(id));
      timers.delete(id);
    },
    stopAll() {
      for (const t of timers.values()) clear(t);
      timers.clear();
    },
    get size() {
      return timers.size;
    },
  };
}

/**
 * The edit form once its login's password hides: a field still holding the revealed password is
 * emptied (an empty field keeps the saved password, so nothing is lost), and one the user typed
 * into is masked. `revealed` is the password that was shown.
 */
export function editorAfterHide(editing, revealed) {
  if (!editing) return editing;
  if (revealed !== undefined && editing.password === revealed) return { ...editing, password: '', showPassword: false };
  return editing.showPassword ? { ...editing, showPassword: false } : editing;
}
