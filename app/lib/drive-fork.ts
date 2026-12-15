// Forking a drive that is an Autobase (every drive made since ADR-0010): which records the copy
// leaves out, and the new drive's index.json. The I/O is `forkDrive` in app/bg/web-apis/bg/autobase.ts.
// Tests: tests/unit/drive-fork.test.js.

import { WRITERS_PREFIX } from '../../shared/fs-core.mjs';
import { INVITES_PREFIX } from '../../shared/drive-invites.mjs';

// Left out of a fork:
// - index.json: the fork writes its own (forkFields).
// - writer records and invite links: they name who can write the drive forked from, not the fork.
// - Nomad's own records under /.data/nomad/.
// - durable object calls (/.objects/): each is signed by a Writer of the drive forked from, so the
//   fork's objects start from their code's `initial` state.
const SKIP_PREFIXES = [WRITERS_PREFIX, INVITES_PREFIX, '/.data/nomad/', '/.objects/'];

export function forkSkips(path: string): boolean {
  const p = String(path || '');
  return p === '/index.json' || SKIP_PREFIXES.some((prefix) => p.startsWith(prefix));
}

export interface ForkOpts {
  title?: string;
  description?: string;
  /** A copy that doesn't say what it came from. */
  detached?: boolean;
}

/** The fork's index.json, from the source's: a new title and description if given, `forkOf`. */
export function forkFields(
  srcMeta: Record<string, any> | null | undefined,
  srcUrl: string,
  opts: ForkOpts = {}
): Record<string, any> {
  const src = srcMeta && typeof srcMeta === 'object' ? srcMeta : {};
  const out: Record<string, any> = {};
  for (const k of Object.keys(src)) {
    if (k === 'author' || k === 'forkOf') continue;
    out[k] = src[k];
  }
  const title = typeof opts.title === 'string' ? opts.title.trim() : '';
  const description = typeof opts.description === 'string' ? opts.description.trim() : '';
  if (title) out.title = title;
  if (description) out.description = description;
  if (!opts.detached) out.forkOf = srcUrl;
  return out;
}
