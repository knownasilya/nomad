// What My Library → Downloads shows of each download (views/downloads.js): the day it's listed
// under, its time, its file icon, its size and where it went. The list comes from
// bg/ui/downloads.ts; these rules only read it. Tests: tests/unit/download-list.test.js.

const DAY = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** When a download started, in ms (bg sends seconds, as Electron does). */
export function startedAt(d) {
  const t = Number(d && d.startTime) || 0;
  return t > 1e12 ? t : t * 1000;
}

function midnight(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The heading a download sits under: Today, Yesterday, a weekday this week, else "Dec 24" (and the year when it isn't this one). */
export function dayLabel(ms, now = Date.now()) {
  if (!ms) return 'Earlier';
  const days = Math.round((midnight(now) - midnight(ms)) / DAY);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const d = new Date(ms);
  if (days < 7) return WEEKDAYS[d.getDay()];
  const label = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? label : `${label}, ${d.getFullYear()}`;
}

/** "3:42 PM": the time of day on a 12-hour clock, as the rest of Nomad shows times. */
export function timeLabel(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The downloads under their day, newest first; `filter` keeps those whose name has it. */
export function groupByDay(list, now = Date.now(), filter = '') {
  const q = String(filter || '').trim().toLowerCase();
  const sorted = (list || [])
    .filter((d) => d && d.name && (!q || d.name.toLowerCase().includes(q)))
    .sort((a, b) => startedAt(b) - startedAt(a));
  const groups = [];
  for (const d of sorted) {
    const label = dayLabel(startedAt(d), now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(d);
    else groups.push({ label, items: [d] });
  }
  return groups;
}

const ICONS = [
  ['fa-file-image', /\.(png|jpe?g|gif|webp|avif|heic|bmp|svg|ico|tiff?)$/i],
  ['fa-file-video', /\.(mp4|mov|m4v|webm|mkv|avi)$/i],
  ['fa-file-audio', /\.(mp3|m4a|wav|flac|ogg|opus|aac)$/i],
  ['fa-file-pdf', /\.pdf$/i],
  ['fa-file-archive', /\.(zip|dmg|pkg|tar|gz|tgz|bz2|xz|7z|rar|iso|deb|rpm|appimage)$/i],
  ['fa-file-code', /\.(js|mjs|ts|json|html?|css|py|rb|go|rs|sh|wasm)$/i],
  ['fa-file-alt', /\.(txt|md|csv|rtf|log|epub|docx?|odt)$/i],
];

/** The Font Awesome icon for a file's kind, from its name. */
export function fileIcon(name) {
  const hit = ICONS.find(([, re]) => re.test(String(name || '')));
  return hit ? hit[0] : 'fa-file';
}

/** A size as people read it: 0 B, 512 B, 12 KB, 3.4 MB, 1.2 GB. */
export function formatBytes(n) {
  n = Math.max(0, Number(n) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

/**
 * Where the download went, as the chips on its row: the folder it was saved in (a click shows the
 * file there) and Assets once it's in (a click opens it). Both when a file was saved and then added.
 * Nothing for one that didn't finish.
 */
export function destinations(d) {
  if (!d || d.state !== 'completed') return [];
  const out = [];
  if (!d.toAssets && d.folder) out.push({ kind: 'folder', label: d.folder, title: `Show in ${d.folder}` });
  if (d.asset && d.asset.state === 'added' && d.asset.id) {
    const space = d.asset.spaceName ? ` · ${d.asset.spaceName}` : '';
    out.push({ kind: 'assets', label: `Assets${space}`, title: 'Open in Assets', id: d.asset.id });
  }
  return out;
}

/** The line under the name: where it came from, when, and its size or how far it is. */
export function metaLine(d, host = '') {
  const parts = [];
  if (host) parts.push(host);
  const when = timeLabel(startedAt(d));
  if (when) parts.push(when);
  const got = d.receivedBytes || 0;
  if (d.state === 'progressing') {
    const total = d.totalBytes ? ` of ${formatBytes(d.totalBytes)}` : '';
    parts.push(d.isPaused ? `Paused · ${formatBytes(got)}${total}` : `${formatBytes(got)}${total}`);
    if (!d.isPaused && d.downloadSpeed) parts.push(`${formatBytes(d.downloadSpeed)}/s`);
  } else if (d.state === 'completed') {
    parts.push(formatBytes(d.totalBytes || got));
  } else if (d.state === 'cancelled') {
    parts.push('Cancelled');
  } else {
    parts.push('Failed');
  }
  return parts.join(' · ');
}

/** How many downloads Clear all takes off the list: every one that isn't running. */
export function clearableCount(list) {
  return (list || []).filter((d) => d && d.state !== 'progressing').length;
}
