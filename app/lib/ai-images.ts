// Pictures the user adds to a message for their own AI: the AI Sidebar's picker, paste and drop
// (app/fg/shell-window/ai-sidebar.js), and what bg does with them for a model that can't see
// (app/bg/web-apis/bg/ai.ts runChat). The phone's AI panel picks and shrinks its photos the same
// way in mobile/lib/pickImages.ts and AiPanel's fitImages; keep the numbers alike.
//
// A user message with pictures is `{ role: 'user', content: 'text', images: ['data:image/jpeg;…'] }`,
// nomad.ai.chat's short form (app/bg/ai/chat-messages.mjs). `content` stays a string, so a saved
// chat's title, preview and search (shared/ai-chats.mjs) read it as before.

// At most this many pictures on one message.
export const MAX_IMAGES = 4;
// A picture is scaled to at most this many pixels on its long side (models scale larger ones down
// anyway) and saved as JPEG, so one is a few hundred KB.
export const MAX_SIDE = 1568;
export const JPEG_QUALITY = 0.82;
// Every turn sends the whole chat. Past this many data-URL characters the oldest pictures are left
// out of the request (the chat keeps them).
export const IMAGE_BUDGET = 8_000_000;
// A file bigger than this isn't read at all.
export const MAX_FILE_BYTES = 40 * 1024 * 1024;

type Msg = { role: string; content?: any; images?: string[] };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

// The size a `width` x `height` picture is drawn at: the same shape, at most `max` on its long side.
export function fitSize(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const w = Math.max(1, Math.round(width) || 1);
  const h = Math.max(1, Math.round(height) || 1);
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// A file the sidebar can read as a picture (Chromium decodes these; not HEIC).
export function isImageFile(file: { type?: string; name?: string } | null | undefined): boolean {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  if (type) return /^image\/(png|jpe?g|webp|gif|bmp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(type);
  return /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico)$/i.test(String(file.name || ''));
}

// How many more pictures fit on the message being written.
export function roomFor(attached: number, max = MAX_IMAGES): number {
  return Math.max(0, max - Math.max(0, attached || 0));
}

// Why some files weren't added: '' when all were.
export function skippedText({ notImages = 0, tooMany = 0, unreadable = 0 } = {}): string {
  const parts = [];
  if (notImages) parts.push(`${plural(notImages, 'file')} ${notImages === 1 ? 'isn’t a picture' : 'aren’t pictures'}`);
  if (tooMany) parts.push(`a message takes at most ${MAX_IMAGES} pictures`);
  if (unreadable) parts.push(`${plural(unreadable, 'picture')} couldn’t be read`);
  if (!parts.length) return '';
  const text = parts.join('; ');
  return text[0].toUpperCase() + text.slice(1) + '.';
}

const imagesOf = (m: Msg) => (Array.isArray(m?.images) ? m.images.filter((u) => typeof u === 'string') : []);
const sizeOf = (m: Msg) => imagesOf(m).reduce((n, url) => n + url.length, 0);

// The chat as the model gets it: role, content and pictures only, with the oldest pictures left
// out (and a line saying so) once all of them pass `budget` characters.
export function fitImages<M extends Msg>(history: M[], budget = IMAGE_BUDGET): Msg[] {
  let total = history.reduce((n, m) => n + sizeOf(m), 0);
  return history.map((msg) => {
    const images = imagesOf(msg);
    const m: Msg = images.length ? { role: msg.role, content: msg.content, images } : { role: msg.role, content: msg.content };
    if (total <= budget || !images.length) return m;
    total -= sizeOf(m);
    const note = `[${plural(images.length, 'earlier picture')} not sent again]`;
    const text = typeof m.content === 'string' ? m.content : '';
    return { role: m.role, content: text ? `${text}\n${note}` : note };
  });
}

// The line that stands in for pictures a model can't see. It tells the model, so its answer can
// tell the user, rather than the server refusing the turn.
export function unseenNote(count: number): string {
  return (
    `[The user attached ${plural(count, 'picture')} here, but the model answering can’t see pictures, ` +
    'so they were left out. If they matter, say so and suggest choosing a model that can see ' +
    'pictures, or turning on Vision for this model in the AI Sidebar if it can.]'
  );
}

const isImagePart = (p: any) => p && typeof p === 'object' && p.type === 'image_url';

// Whether any user message has a picture, after normalizeChatMessages (image_url parts).
export function hasImageParts(messages: Msg[]): boolean {
  return (messages || []).some((m) => m?.role === 'user' && Array.isArray(m.content) && m.content.some(isImagePart));
}

// The same messages with every user message's pictures swapped for unseenNote, one per message.
export function withoutImages<M extends Msg>(messages: M[]): M[] {
  return (messages || []).map((m) => {
    if (m?.role !== 'user' || !Array.isArray(m.content)) return m;
    const count = m.content.filter(isImagePart).length;
    if (!count) return m;
    const kept = m.content.filter((p) => !isImagePart(p));
    return { ...m, content: [...kept, { type: 'text', text: unseenNote(count) }] };
  });
}

// — Pictures sent while the assistant works —
//
// A message the user sends while a turn runs is steered into it (bg/ai/steering.mjs), text only.
// One with pictures can be written and sent then too, but it waits in the queue and goes as the
// next turn once this one ends; its Send now stops the answer and sends it at once. The phone's
// AI panel keeps a copy of these rules in mobile/lib/aiSteer.ts (tests/unit/ai-images.test.js
// runs both).

// A message waiting in the sidebar while a turn runs. `now`: the user pressed Send now.
export type QueuedMessage = { id: string; text: string; images?: string[]; now?: boolean };

// What the sidebar sends for one: the text, or { content, images } with pictures.
export type TurnInput = string | { content: string; images: string[] };

// Whether a waiting message has pictures, and so waits for the turn to end instead of steering.
export function waitsForTurn(q: { images?: string[] } | null | undefined): boolean {
  return Array.isArray(q?.images) && q.images.length > 0;
}

export function turnInput(q: QueuedMessage): TurnInput {
  return waitsForTurn(q) ? { content: q.text, images: q.images as string[] } : q.text;
}

// What happens to the messages a turn never read, once it ends. After an answer they go as the
// next turn (`send`). After a Stop or an error they go back in the input (`back`: their text and
// pictures, at most `room` pictures, `dropped` the rest), unless the user stopped it to send a
// message with pictures now: then they all go.
export function afterTurn(
  left: QueuedMessage[],
  { answered, room = MAX_IMAGES }: { answered: boolean; room?: number }
):
  | { send: TurnInput[] }
  | { back: { text: string; images: string[]; dropped: number } }
  | null {
  const items = (left || []).filter((q) => q && (q.text?.trim() || waitsForTurn(q)));
  if (!items.length) return null;
  if (answered || items.some((q) => q.now && waitsForTurn(q))) return { send: items.map(turnInput) };
  const text = items
    .map((q) => q.text.trim())
    .filter(Boolean)
    .join('\n\n');
  const all = items.flatMap((q) => (waitsForTurn(q) ? (q.images as string[]) : []));
  const keep = Math.max(0, room);
  return { back: { text, images: all.slice(0, keep), dropped: Math.max(0, all.length - keep) } };
}

// — In a page (the AI Sidebar) —

// A picture file as a data:image/jpeg URL, at most MAX_SIDE on its long side. Transparent parts
// turn white (JPEG has no transparency). Throws when the browser can't read it.
export async function imageToDataUrl(file: Blob): Promise<string> {
  if (file.size > MAX_FILE_BYTES) throw new Error('This picture is too big to add.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const { width, height } = fitSize(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not draw the picture.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The picture files among `files`, read as data URLs, at most `room` of them, and what was
// skipped (skippedText says it in words).
export async function readImageFiles(
  files: ArrayLike<File> | File[],
  room: number
): Promise<{ urls: string[]; skipped: { notImages: number; tooMany: number; unreadable: number } }> {
  const all = Array.from(files || []);
  const images = all.filter(isImageFile);
  const skipped = { notImages: all.length - images.length, tooMany: Math.max(0, images.length - room), unreadable: 0 };
  const urls = [];
  for (const file of images.slice(0, Math.max(0, room))) {
    try {
      urls.push(await imageToDataUrl(file));
    } catch {
      skipped.unreadable += 1;
    }
  }
  return { urls, skipped };
}
