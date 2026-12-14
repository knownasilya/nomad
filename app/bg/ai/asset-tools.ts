// The AI and the user's Assets (ADR-0044 amendments, Dec 2026): listAssets and readAsset read them,
// updateAsset changes one (its text or bytes in place, its name, folder, tags or caption) and
// deleteAsset removes some. The pure parts: finding an Asset by what the model passes, what a change
// may be, what the prompts show and what the model gets back. bg/web-apis/bg/assets.ts reads and
// writes the records and the bytes; ai-vault.ts and ai.ts ask `assetsRead`, `assetsEdit` and
// `assetsDelete:<n>` first.
//
// Assets aren't a drive. A model that was told only "you can't read Assets" went looking for a
// budget.json in a drive named "budget" (Dec 2026), so every error here says what to call instead.

import b4a from 'b4a';
import {
  changeTags,
  cleanFolder,
  cleanName,
  inFolder,
  isTextKind,
  kindOf,
  KINDS,
  MAX_AI_BYTES,
  MAX_BATCH,
  MAX_CAPTION,
  mimeOf,
  normalizeTags,
} from '../../../shared/assets.mjs';
import { assetLink, ASSETS_LINK } from '../../../shared/item-links.mjs';
import { partFields, textPart } from './text-part.mjs';

export const ASSETS_READ = 'assetsRead';
// Renaming, moving, tagging and changing a file's content: asked once a turn, like saving one.
export const ASSETS_EDIT = 'assetsEdit';
// Removing files: asked on every call, with their names (`assetsDelete:<n>`), in auto mode too.
export const ASSETS_DELETE = 'assetsDelete';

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
  canDelete?: boolean;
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
    // In a shared Space only whoever added a file, or the Space's owner, removes it or changes its
    // content (shared/assets.mjs canDelete).
    ...(a.canDelete === false ? { canDelete: false } : {}),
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
export function findAsset(list: Asset[], args: any = {}, tool = 'readAsset'): Asset {
  const id = typeof args.id === 'string' ? args.id.trim() : '';
  if (id) {
    const hit = list.find((a) => a.id === id);
    if (hit) return hit;
    throw new Error(`No Asset has the id "${id}". listAssets gives each one's id.`);
  }
  const raw = typeof args.name === 'string' ? args.name.trim() : '';
  if (!raw) {
    throw new Error(`${tool} needs the Asset's \`id\` (from listAssets) or its \`name\`, e.g. ${tool}({ name: "budget.json" })`);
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

// Changing and removing Assets
// =

export type AssetEdit = {
  // A new name, caption, folder ('' is the top) or whole list of tags: what the Assets page edits.
  change: { name?: string; caption?: string; folder?: string; tags?: string[] };
  addTags: string[];
  removeTags: string[];
  // New content in place of the file's: the text or bytes the model gave, and a type for it.
  content: { bytes: Uint8Array; mime: string } | null;
};

const strings = (v: unknown, what: string): string[] => {
  if (v == null) return [];
  const list = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list) || list.some((t) => typeof t !== 'string')) throw new Error(`\`${what}\` is a list of words, e.g. ["receipts"]`);
  return list as string[];
};

/**
 * What updateAsset was asked to change: at least one of `rename`, `folder`, `tags` (or `addTags` /
 * `removeTags`), `caption`, and new content as `text` or `base64` (not both). The file is found by
 * `id` or `name`, so `name` is never a new name.
 */
export function editRequest(args: any = {}): AssetEdit {
  const change: AssetEdit['change'] = {};
  if (args.rename != null) {
    if (typeof args.rename !== 'string' || !args.rename.trim()) throw new Error('`rename` is the new file name, with its extension, e.g. "budget-2027.json"');
    change.name = cleanName(args.rename);
  }
  if (args.folder != null) {
    if (typeof args.folder !== 'string') throw new Error('`folder` is a folder path, e.g. "Taxes/2026", or "" for the top of Assets');
    change.folder = cleanFolder(args.folder);
  }
  if (args.caption != null) {
    if (typeof args.caption !== 'string') throw new Error('`caption` is a line of text');
    change.caption = args.caption.slice(0, MAX_CAPTION);
  }
  if (args.tags != null) change.tags = normalizeTags(strings(args.tags, 'tags'));
  const addTags = strings(args.addTags, 'addTags');
  const removeTags = strings(args.removeTags, 'removeTags');
  if (change.tags && (addTags.length || removeTags.length)) {
    throw new Error('Pass `tags` (the whole new list) or `addTags`/`removeTags`, not both');
  }
  const given = ['text', 'base64'].filter((k) => args[k] != null);
  if (given.length > 1) throw new Error('Pass the new content as `text` or as `base64`, not both');
  let content: AssetEdit['content'] = null;
  if (given[0] === 'text') {
    if (typeof args.text !== 'string') throw new Error('`text` must be a string: the whole new text of the file');
    content = { bytes: b4a.from(args.text), mime: typeof args.mime === 'string' ? args.mime : '' };
  } else if (given[0] === 'base64') {
    const raw = String(args.base64).replace(/^data:[^,]*;base64,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) throw new Error('`base64` isn’t base64');
    content = { bytes: b4a.from(raw, 'base64'), mime: typeof args.mime === 'string' ? args.mime : '' };
  }
  if (content) {
    if (!content.bytes.length) throw new Error('That content is empty. To remove the file, use deleteAsset.');
    if (content.bytes.length > MAX_AI_BYTES) throw new Error(`That file is too big for Assets (at most ${MAX_AI_BYTES / 1048576} MB)`);
  }
  if (!Object.keys(change).length && !addTags.length && !removeTags.length && !content) {
    throw new Error(
      'updateAsset needs something to change: `text` or `base64` (new content), `rename`, `folder`, `tags`, `addTags`, `removeTags` or `caption`. ' +
        'To find the file, pass its `id` or `name`.'
    );
  }
  return { change, addTags, removeTags, content };
}

/**
 * The type of a file's new content: from its name, else the type the model gave, else the one it had
 * (a file whose extension says nothing keeps its type).
 */
export function contentMime(name: string, given: string, prev = ''): string {
  const type = mimeOf(name, given);
  return type === 'application/octet-stream' && prev ? prev : type;
}

/** The tags an edit leaves on `prev`. */
export function editedTags(prev: string[] | undefined, edit: AssetEdit): string[] | undefined {
  if (edit.change.tags) return edit.change.tags;
  if (!edit.addTags.length && !edit.removeTags.length) return undefined;
  return changeTags(prev, { add: edit.addTags, remove: edit.removeTags });
}

/** What updateAsset tells the model: the file as it is now, and what changed. */
export function editResult(rec: Asset, before: Asset, { content = false }: { content?: boolean } = {}) {
  const changed = [
    ...(rec.name !== before.name ? [`renamed from ${before.name}`] : []),
    ...((rec.folder || '') !== (before.folder || '') ? [`moved to ${rec.folder || 'the top of Assets'}`] : []),
    ...((rec.tags || []).join('\n') !== (before.tags || []).join('\n') ? ['tags'] : []),
    ...((rec.caption || '') !== (before.caption || '') ? ['caption'] : []),
    ...(content ? ['content'] : []),
  ];
  return { ...assetSummary(rec), changed };
}

/**
 * The Assets deleteAsset names: `id`, `ids`, `name` or `names` (each found as readAsset finds one),
 * at most MAX_BATCH at once, each once.
 */
export function deleteTargets(list: Asset[], args: any = {}): Asset[] {
  const ids = strings(args.ids, 'ids');
  const names = strings(args.names, 'names');
  const asked: any[] = [
    ...(typeof args.id === 'string' && args.id.trim() ? [{ id: args.id }] : []),
    ...ids.map((id) => ({ id })),
    ...(typeof args.name === 'string' && args.name.trim() ? [{ name: args.name }] : []),
    ...names.map((name) => ({ name })),
  ];
  if (!asked.length) {
    throw new Error('deleteAsset needs the files to remove: `id` or `ids` (from listAssets), or `name` or `names`, e.g. deleteAsset({ name: "old-draft.md" })');
  }
  if (asked.length > MAX_BATCH) throw new Error(`deleteAsset removes at most ${MAX_BATCH} files at a time`);
  const out = new Map<string, Asset>();
  for (const a of asked) {
    const hit = findAsset(list, a, 'deleteAsset');
    out.set(hit.id, hit);
  }
  return [...out.values()];
}

const shownName = (a: Asset) => `${a.folder ? a.folder + '/' : ''}${a.name}`;

/**
 * What the `assetsDelete` prompt shows: plain strings only. The phone gets them as `request`
 * (kind 'assetsDelete').
 */
export function deletePromptOpts(targets: Asset[], { shared = false, space = '' }: { shared?: boolean; space?: string | null } = {}) {
  const shown = { files: targets.map(shownName), shared: !!shared, space: space || '' };
  return { ...shown, request: { kind: 'assetsDelete', ...shown } };
}

/** What deleteAsset tells the model. */
export function deleteResult(removed: Asset[], refused: Asset[], gone: Asset[] = []) {
  return {
    removed: removed.map(shownName),
    ...(refused.length
      ? {
          refused: refused.map(shownName),
          why: 'Only the person who added a file, or the Space’s owner, can remove it. Tell the user who can.',
        }
      : {}),
    ...(gone.length ? { alreadyGone: gone.map(shownName) } : {}),
    url: ASSETS_LINK,
  };
}
