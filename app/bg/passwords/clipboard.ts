// A password copied to the clipboard is taken off it again after a minute (ADR-0056 amendment,
// 2026-12-29), unless something else was copied since. Only My Library's Copy puts one there.
import { clipboard } from 'electron';

export const CLEAR_AFTER_MS = 60_000;

let timer: NodeJS.Timeout | null = null;

type Clip = {
  writeText(text: string): unknown;
  readText(): string | Promise<string>;
  clear(): unknown;
};

/** Copy `text`, and clear the clipboard after CLEAR_AFTER_MS if it still holds it. */
export async function copyForAMinute(text: string, clip: Clip = clipboard) {
  await clip.writeText(text);
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    timer = null;
    try {
      if ((await clip.readText()) === text) await clip.clear();
    } catch {}
  }, CLEAR_AFTER_MS);
  timer.unref?.();
}
