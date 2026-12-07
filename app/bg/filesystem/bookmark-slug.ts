import b4a from 'b4a';
import sodium from 'sodium-universal';

// The file name of a bookmark record, /bookmarks/<slug>.json: BLAKE2b-256 of the href in hex, the name
// the phone gives it (hypercore-crypto 3's hash(), mobile/backend/lib/drive-manager.mjs addBookmark), so
// a page bookmarked on both lands in one record. The app's hypercore-crypto is 2.x, which has no hash(),
// so this calls libsodium itself (as shared/inbox.mjs cryptoFromSodium does).
export function bookmarkSlug(href: string): string {
  const out = b4a.alloc(32);
  sodium.crypto_generichash(out, b4a.from(href));
  return b4a.toString(out, 'hex');
}
