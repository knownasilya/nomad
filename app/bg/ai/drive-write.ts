// The AI's writes into a drive, as files of any kind: writeDriveFile's arguments (text `content` or
// `base64` bytes), what a write's undo Checkpoint keeps of the file before it (`priorContent` on the
// 'write' tool event), and what a Linux command left in a drive's Draft. The pure parts; ai.ts
// executeTool does the I/O. Tests: tests/unit/drive-write.test.js.

import b4a from 'b4a';

// The most of a binary file a 'write' event carries for its undo, as base64. A bigger one can't be
// put back from the chat; the drive's version history still has it.
export const MAX_PRIOR_BINARY = 1024 * 1024;

export interface DriveWrite {
  path: string;
  // A string is text, written as UTF-8. Bytes are written as they are.
  data: string | Uint8Array;
  binary: boolean;
  size: number;
}

/** writeDriveFile's arguments, checked: a file path and exactly one of `content` or `base64`. */
export function driveWriteArgs(args: any): DriveWrite {
  const a = args && typeof args === 'object' ? args : {};
  // Models often add a trailing slash to a file path; drop it. Only slashes left means a folder.
  const path = String(a.path || '').replace(/\/+$/, '');
  if (!path) {
    throw new Error(
      `Invalid path "${a.path ?? ''}": provide a full file path including a filename (e.g. /index.html), not a directory.`
    );
  }
  const hasText = a.content != null;
  const hasBytes = a.base64 != null && a.base64 !== '';
  if (hasText === hasBytes) {
    throw new Error(
      'Pass exactly one of `content` (the text of the file) or `base64` (the bytes of a picture, model or other binary file)'
    );
  }
  if (hasText) {
    const data = typeof a.content === 'string' ? a.content : String(a.content);
    return { path, data, binary: false, size: b4a.byteLength(data) };
  }
  const raw = String(a.base64)
    .replace(/^data:[^,]*;base64,/, '')
    .replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(raw) || raw.length % 4 === 1) {
    throw new Error('`base64` isn’t base64');
  }
  const data = new Uint8Array(b4a.from(raw, 'base64'));
  return { path, data, binary: true, size: data.length };
}

/** Whether these bytes read as text: valid UTF-8 with no NUL. */
export function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * A file's content before a write, as the 'write' tool event carries it for the undo Checkpoint:
 * null when there was no file, its text, `{ base64 }` for a binary file, or `{ size }` alone for a
 * binary file too big to carry (the sidebar can't put that one back).
 */
export type PriorContent = string | null | { base64: string } | { size: number };

export function priorContent(bytes: Uint8Array | null | undefined): PriorContent {
  if (bytes == null) return null;
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as any);
  if (isText(b)) return b4a.toString(b4a.from(b.buffer, b.byteOffset, b.byteLength), 'utf8');
  if (b.length > MAX_PRIOR_BINARY) return { size: b.length };
  return { base64: b4a.toString(b4a.from(b.buffer, b.byteOffset, b.byteLength), 'base64') };
}

/** What readDriveFile gives for a file that isn't text. */
// The most readDriveFile gives as base64 (16 MB of bytes): enough for a .wasm module or a picture an
// execute module works on, small enough to cross to the execute process and back.
export const MAX_BASE64_READ = 16 * 1024 * 1024;

export function binaryFileText(path: string, size: number): string {
  return (
    `${path} is a binary file (${size} bytes), not text, so it isn't shown. ` +
    'It is there: link it, write a new version with writeDriveFile `base64`, or read its bytes in an execute ' +
    'module with readDriveFile `base64`.'
  );
}

export interface StagedChange {
  path: string;
  // The file before the run (null: there was none), whether there is one in the Draft now, and
  // whether the published drive has one.
  prior: Uint8Array | null;
  exists: boolean;
  published: boolean;
}

/**
 * What a Linux command left in a drive's Draft: each path it changed becomes a 'write' event (the
 * Draft banner counts them), except a path with no file in the Draft or the published drive, such as
 * a temporary file the command made and removed: a Draft entry there would change nothing, so it is
 * dropped from the Draft instead.
 */
export function settleStagedRun(changes: StagedChange[]): {
  written: { path: string; priorContent: PriorContent }[];
  discard: string[];
} {
  const written: { path: string; priorContent: PriorContent }[] = [];
  const discard: string[] = [];
  for (const c of [...changes].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    if (!c.exists && !c.published) discard.push(c.path);
    else written.push({ path: c.path, priorContent: priorContent(c.prior) });
  }
  return { written, discard };
}
