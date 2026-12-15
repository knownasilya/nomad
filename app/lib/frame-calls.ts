// Which page API calls a frame inside a page may make (app/bg/web-apis/bg.ts secureOnly).
//
// Every call runs with the webContents as its sender, so the APIs see the top page's address, not
// the frame's. That is why a frame gets only a few reads (IFRAME_WHITELIST). A frame on one of
// Nomad's own pages is a sharper case: its calls would run as that nomad:// page, which is trusted
// (it may read hyper://private/, for one). A drive's widget on the home page (ADR-0060) is such a
// frame, so there a frame may reach only its own drive.
//
// Tests: tests/unit/frame-calls.test.js.

export const IFRAME_WHITELIST = [
  'fs.loadDrive',
  'fs.getInfo',
  'fs.diff',
  'fs.stat',
  'fs.readFile',
  'fs.readdir',
  'fs.query',
  'fs.watch',
];

const INTERNAL = /^nomad:/i;

// The origin of a hyper:// address, lowercased: 'hyper://<host>'. Null for anything else.
function hyperOrigin(url: unknown): string | null {
  const m = /^hyper:\/\/([^/?#]+)/i.exec(String(url ?? ''));
  return m ? `hyper://${m[1].toLowerCase()}` : null;
}

/**
 * Whether a frame (not the top page) may make this call. `frameUrl` is the frame's address,
 * `topUrl` the page's it is in.
 */
export function frameMayCall(
  api: string,
  method: string,
  args: unknown[],
  frameUrl: string,
  topUrl: string
): boolean {
  if (!IFRAME_WHITELIST.includes(`${api}.${method}`)) return false;
  if (!INTERNAL.test(String(topUrl || ''))) return true;
  // On a nomad:// page: the frame's own drive only, named by its full address.
  const own = hyperOrigin(frameUrl);
  if (!own) return false;
  const list = Array.isArray(args) ? args : [];
  const target = list[0];
  if (typeof target !== 'string' || hyperOrigin(target) !== own) return false;
  // Nor the user's own Draft of it: the frame sees what the drive published.
  return !list.some((a) => a && typeof a === 'object' && (a as { draft?: unknown }).draft);
}
