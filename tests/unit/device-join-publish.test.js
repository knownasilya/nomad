// A Device that just paired in publishes its own record (name, platform, version, Spaces) to the
// Vault, but its Vault writer only linearises seconds after the member approves — publishOwnSpaces
// then returns false silently and nothing re-fires it, so the owner's Devices page showed the
// newcomer with no Spaces at all (#348). The fix retries until the record carries a `spaces` list;
// vault.ts can't be imported in a unit test (Electron deps), so these are source checks, the same
// pattern as vault-key-writers.test.js's vault.ts block.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('a joining Device publishes its Spaces (#348)', () => {
  it('publishOwnRecordWithRetry stops on the record showing a spaces list, not on a return value', () => {
    const src = read('app/bg/hyper/vault.ts');
    const fn = src.slice(src.indexOf('export async function publishOwnRecordWithRetry'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    // publishOwnSpaces returns false for "no change" too, so its return can't be the stop
    // condition: the record's `spaces` array is the observable published state.
    expect(body).toMatch(/Array\.isArray\(rec\?\.spaces\)/);
    // Bounded: a Device that never becomes writable stops quietly.
    expect(body).toMatch(/attempts = \d+/);
    expect(body).toMatch(/for \(let i = 0; i < attempts; i\+\+\)/);
  });

  it('submitInvite fires it once paired, in the background', () => {
    const src = read('app/bg/web-apis/bg/vault.ts');
    const fn = src.slice(src.indexOf('async submitInvite'));
    const body = fn.slice(0, fn.indexOf('\n  },'));
    // After pairing.submitInvite — the member exists, so the record to retry on is the newcomer's.
    expect(body.indexOf('publishOwnRecordWithRetry')).toBeGreaterThan(body.indexOf('pairing.submitInvite'));
    // Fire-and-forget: joining must not wait out the Vault linearising.
    expect(body).toMatch(/publishOwnRecordWithRetry\(\{[\s\S]*?\}\)[\s\S]*?\.catch\(/);
    // The name, platform and version come from the same helpers registerOwnDevice uses.
    expect(body).toMatch(/defaultDeviceName\(\)/);
    expect(body).toMatch(/thisPlatform\(\)/);
    expect(body).toMatch(/app\.getVersion\(\)/);
  });
});
