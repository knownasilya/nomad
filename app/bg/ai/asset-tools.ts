// The AI reading the user's Assets (ADR-0044 amendment, Dec 2026): listAssets and readAsset. The pure
// parts: finding an Asset by what the model passes, and what it gets back. bg/web-apis/bg/assets.ts
// reads the records and the bytes; ai.ts asks `assetsRead` first.
//
// Assets aren't a drive. A model that was told only "you can't read Assets" went looking for a
// budget.json in a drive named "budget" (Dec 2026), so every error here says what to call instead.

import { cleanFolder, inFolder, isTextKind, kindOf, KINDS } from '../../../shared/assets.mjs';
import { assetLink, ASSETS_LINK } from '../../../shared/item-links.mjs';
import { partFields, textPart } from './text-part.mjs';

export const ASSETS_READ = 'assetsRead';

// A text file is read whole each time a part is asked for, so this is the most readAsset reads.
// `base64` gives bytes to code up to the same size.
export const MAX_READ_BYTES = 8 * 1024 * 1024;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// Kinds read as text: the text kinds, plus a web page (its HTML) and an SVG picture.
export function readsAsText(rec: { kind?: string; mime?: string; name?: string }): boolean {
  const kind = rec.kind || kindOf(rec.mime, rec.name);
  return isTextKind(kind) || kind === 'html' || String(rec.mime || '').toLowerCase() === 'image/svg+xml';
}

type Asset = {
  id: string;
  name: string;
  mime?: string;
  kind?: string;
  bytes?: number;
  folder?: string;
  tags?: string[];
  caption?: string;
  addedAt?: string;
  takenAt?: string;
  source?: string;
};

const words = (s: unknown) => String(s || '').toLowerCase().split(/\s+/).filter(Boolean);

function matches(a: Asset, query: string): boolean {
  const want = words(query);
  if (!want.length) return true;
  const text = [a.name, a.folder, a.caption, ...(a.tags || [])].join('\n').toLowerCase();
  return want.every((w) => text.includes(w));
}

/** What the model sees for one Asset in a list. */
export function assetSummary(a: Asset) {
  const kind = a.kind || kindOf(a.mime, a.name);
  return {
    id: a.id,
    name: a.name,
    kind,
    ...(a.folder ? { folder: a.folder } : {}),
    ...(a.tags?.length ? { tags: a.tags } : {}),
    ...(a.caption ? { caption: a.caption } : {}),
    bytes: a.bytes || 0,
    addedAt: a.addedAt,
    readable: readsAsText({ ...a, kind }),
    url: assetLink(a.id),
  };
}

/**
 * The Assets that fit: `query` (every word in the name, folder, caption or tags), `folder` (that
 * folder and the ones in it), `tag`, `kind`; newest first, at most `limit`.
 */
export function listForModel(list: Asset[], args: any = {}, folders: string[] = []) {
  const folder = cleanFolder(args.folder || '');
  const tag = String(args.tag || '').trim().toLowerCase();
  const kind = String(args.kind || '').trim().toLowerCase();
  if (kind && !KINDS.includes(kind)) {
    throw new Error(`\`kind\` is one of ${KINDS.join(', ')}. Leave it out to list every kind.`);
  }
  const n = Math.floor(Number(args.limit));
  const limit = n > 0 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT;
  const fit = list.filter(
    (a) =>
      inFolder(a.folder || '', folder) &&
      (!tag || (a.tags || []).some((t) => t.toLowerCase() === tag)) &&
      (!kind || (a.kind || kindOf(a.mime, a.name)) === kind) &&
      matches(a, args.query)
  );
  return {
    assets: fit.slice(0, limit).map(assetSummary),
    total: fit.length,
    ...(fit.length > limit ? { more: `${fit.length - limit} more: narrow it with query, folder, tag or kind, or raise limit` } : {}),
    folders,
    url: ASSETS_LINK,
    next: 'Read one with readAsset({ id }). `readable: false` files (pictures, PDFs, videos) have no text to read.',
  };
}

const closeNames = (list: Asset[], name: string) => {
  const want = words(name.replace(/\.[a-z0-9]+$/i, ' ').replace(/[-_.]/g, ' '));
  return list
    .filter((a) => want.some((w) => a.name.toLowerCase().includes(w)))
    .slice(0, 5)
    .map((a) => `${a.name} (${a.id})`);
};

/**
 * The Asset `args` names: `id`, or `name` (its file name, any case, optionally with its folder:
 * "Budget/budget.json"). An error says what is there instead.
 */
export function findAsset(list: Asset[], args: any = {}): Asset {
  const id = typeof args.id === 'string' ? args.id.trim() : '';
  if (id) {
    const hit = list.find((a) => a.id === id);
    if (hit) return hit;
    throw new Error(`No Asset has the id "${id}". listAssets gives each one's id.`);
  }
  const raw = typeof args.name === 'string' ? args.name.trim() : '';
  if (!raw) {
    throw new Error('readAsset needs the Asset\'s `id` (from listAssets) or its `name`, e.g. readAsset({ name: "budget.json" })');
  }
  const path = cleanFolder(raw);
  const slash = path.lastIndexOf('/');
  const folder = slash >= 0 ? path.slice(0, slash).toLowerCase() : null;
  const name = (slash >= 0 ? path.slice(slash + 1) : path).toLowerCase();
  const hits = list.filter(
    (a) => a.name.toLowerCase() === name && (folder == null || (a.folder || '').toLowerCase() === folder)
  );
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    const which = hits.map((a) => `${a.folder ? a.folder + '/' : ''}${a.name} (${a.id})`).join(', ');
    throw new Error(`${hits.length} Assets are named "${raw}": ${which}. Pass the one you want as \`id\`.`);
  }
  const close = closeNames(list, name);
  throw new Error(
    `No Asset is named "${raw}".` +
      (close.length ? ` Close ones: ${close.join(', ')}.` : '') +
      ' listAssets({ query }) finds them by name, folder, caption or tag.'
  );
}

/**
 * What readAsset gives for `rec` with its `bytes`: the text (one part from `offset`, text-part.mjs),
 * or with `base64` the bytes for code.
 */
export function assetForModel(rec: Asset, bytes: Uint8Array, args: any = {}, offset = 0) {
  const kind = rec.kind || kindOf(rec.mime, rec.name);
  const head = { id: rec.id, name: rec.name, kind, mime: rec.mime, bytes: bytes.length, url: assetLink(rec.id) };
  if (args.base64) return { ...head, base64: Buffer.from(bytes).toString('base64') };
  if (!readsAsText({ ...rec, kind })) {
    throw new Error(
      `${rec.name} is ${kind === 'image' || kind === 'audio' || kind === 'archive' ? 'an' : 'a'} ${kind} file, which has no text to read. ` +
        'Pass base64: true to get its bytes for code in an execute module, or tell the user to open it in Assets.'
    );
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  const part = textPart(text, { offset });
  return { ...head, text: part.text, ...partFields(part, 'readAsset', 'id') };
}

/** The error when an Asset is too big to read here. */
export function tooBig(rec: Asset, size: number): Error {
  const mb = (n: number) => `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
  return new Error(`${rec.name} is ${mb(size)}; readAsset reads files up to ${mb(MAX_READ_BYTES)}. The user can open it in Assets.`);
}

// Added to a drive tool's "No drive is named …" error: a model looking for an Asset by a drive name
// (Dec 2026, "budget") learns where the file is.
export const NOT_A_DRIVE_HINT =
  "If you're looking for a file in the user's Assets: Assets aren't a drive. Find it with listAssets({ query }) and read it with readAsset({ name }).";

/** `resolve` for the drive tools, with the Assets hint on a name that isn't a drive. */
export function withAssetsHint(resolve: (input: unknown) => string) {
  return (input: unknown): string => {
    try {
      return resolve(input);
    } catch (err: any) {
      if (/^No drive is named/.test(err?.message || '')) err.message = `${err.message}. ${NOT_A_DRIVE_HINT}`;
      throw err;
    }
  };
}
