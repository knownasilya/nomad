// Whether this computer's keychain can encrypt for Nomad right now (saved passwords, passkeys,
// Secrets, the sealed sync's keys). One check shared by all of them.
//
// safeStorage's isAsyncEncryptionAvailable() says yes as soon as Chromium asked the keychain, even
// when the keychain gave no key: on a Mac when the user answered Deny to "Nomad wants to use your
// confidential information stored in “Nomad Safe Storage”", when the prompt couldn't show, or when
// the lookup failed. Chromium then keeps that keyless encryptor for the life of the process, so
// every encryptStringAsync() rejects ("Error while encrypting the text provided to
// safeStorage.encryptStringAsync.") until Nomad is opened again, which asks the keychain again.
// So the check also encrypts a few bytes, once per process, and says what to do when that fails.
// Only safeStorage's async methods: the sync ones are deprecated in Electron 45 and go in 46.

import { safeStorage } from 'electron';

export type KeychainKind = 'ok' | 'none' | 'denied';
export type KeychainCheck = { kind: KeychainKind; platform: string };

/** What the user's things are, for the sentence: "passwords", "passkeys" or "secrets". */
export type KeychainWhat = 'passwords' | 'passkeys' | 'secrets';

type SafeStorageLike = {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(text: string): Promise<Buffer>;
  getSelectedStorageBackend?: () => string;
};

let checking: Promise<KeychainCheck> | null = null;

/** The kind of keychain this process has. A key, or no key, stays until a restart, so it's asked once. */
export function check(storage: SafeStorageLike = safeStorage as any, platform: string = process.platform): Promise<KeychainCheck> {
  if (!checking) {
    checking = (async (): Promise<KeychainCheck> => {
      let available = false;
      let backend: string | null = null;
      try {
        available = await storage.isAsyncEncryptionAvailable();
        if (platform === 'linux' && typeof storage.getSelectedStorageBackend === 'function') {
          backend = storage.getSelectedStorageBackend();
        }
      } catch {}
      // Linux's 'basic_text' backend is a fixed key, not a keychain.
      if (!available || backend === 'basic_text' || backend === 'unknown') return { kind: 'none', platform };
      try {
        await storage.encryptStringAsync('nomad keychain check');
      } catch {
        return { kind: 'denied', platform };
      }
      return { kind: 'ok', platform };
    })();
    // Only a key or a refused key lasts the process; ask again about no keychain (cheap, and an
    // early call can fail before the keychain is ready).
    const mine = checking;
    mine.then((c) => {
      if (c.kind === 'none' && checking === mine) checking = null;
    });
  }
  return checking;
}

/** For tests: forget the answer. */
export function resetForTests() {
  checking = null;
}

/** The sentence the Passwords, Passkeys and Secrets pages show, or null when all is well. */
export function reasonFor(c: KeychainCheck, what: KeychainWhat): string | null {
  if (c.kind === 'ok') return null;
  if (c.kind === 'none') {
    const keep = what === 'secrets' ? 'secrets can’t be saved here' : `it can’t keep ${what} here`;
    return `This computer has no keychain Nomad can use, so ${keep}. On Linux, install and unlock a keyring (GNOME Keyring or KWallet).`;
  }
  if (c.platform === 'darwin') {
    return `Nomad couldn’t get its key from this Mac’s keychain, so it can’t save, show or sync ${what} right now. Quit Nomad and open it again. When macOS asks to use “Nomad Safe Storage”, enter your Mac password and choose Always Allow.`;
  }
  if (c.platform === 'linux') {
    return `Nomad couldn’t get its key from this computer’s keyring, so it can’t save, show or sync ${what} right now. Unlock your keyring, then quit Nomad and open it again.`;
  }
  return `Nomad couldn’t get its key from this computer’s keychain, so it can’t save, show or sync ${what} right now. Quit Nomad and open it again.`;
}

/** { ok, reason } as the stores have always returned it. */
export async function status(what: KeychainWhat): Promise<{ ok: boolean; reason: string | null }> {
  const c = await check();
  return { ok: c.kind === 'ok', reason: reasonFor(c, what) };
}
