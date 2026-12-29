// The list of saved logins under a sign-in field (bg/ui/subwindows/login-suggestions.ts). This page
// is Nomad's own, in a view over the website: it shows usernames only, never a password, and tells
// bg which one the user picked. bg drives it with window.setLogins / move / selected.

import { ipcRenderer } from 'electron';

interface Item {
  username: string;
  host: string | null;
}

declare global {
  interface Window {
    setLogins: (items: Item[]) => void;
    move: (dir: number) => void;
    selected: () => number;
  }
}

let items: Item[] = [];
let sel = -1;

const KEY_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M10.5 1a4.5 4.5 0 0 0-4.24 6.01L1.15 12.12a.5.5 0 0 0-.15.35V14.5c0 .28.22.5.5.5h2a.5.5 0 0 0 .5-.5V13h1.5a.5.5 0 0 0 .5-.5V11h1.5a.5.5 0 0 0 .35-.15l.84-.84A4.5 4.5 0 1 0 10.5 1Zm1 3a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/></svg>';

function render() {
  const list = document.getElementById('list');
  if (!list) return;
  list.textContent = '';
  items.forEach((item, i) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'row' + (i === sel ? ' selected' : '');
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(i === sel));
    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.innerHTML = KEY_ICON;
    const text = document.createElement('span');
    text.className = 'text';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = item.username || 'No username';
    const sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = '••••••••' + (item.host ? ` · ${item.host}` : '');
    text.append(name, sub);
    row.append(icon, text);
    row.addEventListener('mouseenter', () => setSel(i));
    // On mousedown, so the click counts even though focus moves to this view as it's pressed.
    row.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      ipcRenderer.send('login-suggestions:pick', i);
    });
    list.append(row);
  });
}

function setSel(i: number) {
  sel = i;
  const rows = document.querySelectorAll('#list .row');
  rows.forEach((r, j) => {
    r.classList.toggle('selected', j === sel);
    r.setAttribute('aria-selected', String(j === sel));
  });
  rows[sel]?.scrollIntoView({ block: 'nearest' });
}

window.setLogins = (next: Item[]) => {
  items = Array.isArray(next) ? next : [];
  sel = -1;
  render();
};

window.move = (dir: number) => {
  if (!items.length) return;
  const n = items.length;
  setSel(sel < 0 ? (dir > 0 ? 0 : n - 1) : (sel + dir + n) % n);
};

window.selected = () => sel;

window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('manage')?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    ipcRenderer.send('login-suggestions:manage');
  });
  render();
});
