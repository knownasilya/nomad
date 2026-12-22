// Sealing the old computer's things to the new one (ADR-0061 §4). The new computer makes an X25519
// key pair for each run of Nomad and keeps the private half in memory only; the old one seals to the
// public half with a fresh key of its own (ECDH, HKDF-SHA256, AES-256-GCM). Once the new computer
// has opened it, or restarted, nothing can open the sealed copy the Vault keeps, though its log
// keeps the bytes. Node's crypto only: this runs in the main process.

import crypto from 'crypto';

const VERSION = 1;
const INFO = Buffer.from('nomad device move v1');

export interface Box {
  publicKey: string; // hex, 32 bytes
  privateKey: crypto.KeyObject;
}

const rawPublic = (key: crypto.KeyObject) =>
  Buffer.from(key.export({ format: 'jwk' }).x as string, 'base64url');

const publicFrom = (hex: string) =>
  crypto.createPublicKey({
    key: {
      kty: 'OKP',
      crv: 'X25519',
      x: Buffer.from(hex, 'hex').toString('base64url'),
    },
    format: 'jwk',
  });

function keyFor(shared: Buffer, eph: Buffer, to: Buffer): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', shared, Buffer.concat([eph, to]), INFO, 32),
  );
}

export function newBox(): Box {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { publicKey: rawPublic(publicKey).toString('hex'), privateKey };
}

/** Seal `plain` to a box's public key: version, the sender's one-time key, iv, tag, ciphertext. */
export function seal(plain: Buffer, toHex: string): Buffer {
  if (!/^[0-9a-f]{64}$/.test(toHex)) throw new Error('Not a box key');
  const to = publicFrom(toHex);
  const eph = crypto.generateKeyPairSync('x25519');
  const ephRaw = rawPublic(eph.publicKey);
  const shared = crypto.diffieHellman({
    privateKey: eph.privateKey,
    publicKey: to,
  });
  const key = keyFor(shared, ephRaw, Buffer.from(toHex, 'hex'));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([
    Buffer.from([VERSION]),
    ephRaw,
    iv,
    cipher.getAuthTag(),
    body,
  ]);
}

/** Open what seal() made for `box`. Throws when it was sealed to another key or changed. */
export function open(sealed: Buffer, box: Box): Buffer {
  if (
    !Buffer.isBuffer(sealed) ||
    sealed.length < 1 + 32 + 12 + 16 ||
    sealed[0] !== VERSION
  )
    throw new Error('Not a sealed handover');
  const ephRaw = sealed.subarray(1, 33);
  const iv = sealed.subarray(33, 45);
  const tag = sealed.subarray(45, 61);
  const body = sealed.subarray(61);
  const shared = crypto.diffieHellman({
    privateKey: box.privateKey,
    publicKey: publicFrom(ephRaw.toString('hex')),
  });
  const key = keyFor(shared, ephRaw, Buffer.from(box.publicKey, 'hex'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}
