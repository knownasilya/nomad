// Nomad objects on this Device (shared/objects.mjs): which are open, the drive I/O they use, and the
// ones kept running with no page open. A page opens one of its own drive's objects through
// nomad.objects (bg/web-apis/bg/objects.ts). While this Device writes that drive, the object is
// "kept" (<userData>/objects.json) and opened again at the next start, so its alarms fire and
// visitors' calls are taken with no page open. The phone runs the same objects with the same shared
// files (mobile/backend/lib/objects.mjs, ADR-0052 amendment 2).

import { app } from 'electron';
import path from 'path';
import { promises as fs } from 'fs';
import b4a from 'b4a';
import hcrypto from 'hypercore-crypto';
import { EventEmitter } from 'events';
import * as logLib from '../logger';
import * as daemon from '../hyper/daemon';
import * as autobases from '../hyper/autobases';
import { writerSignerKey } from '../hyper/writer-proof';
import * as O from '../../../shared/objects.mjs';
import { createSandbox } from './sandbox';
import { createObject, type NomadObject } from './runtime';
import { createObjectChannel } from './channel';

const logger = logLib.get().child({ category: 'objects' });
const FILE = 'objects.json';
export const MAX_KEPT = 100;

// 'changed' { drive, name }: an object's state or info changed.
export const events = new EventEmitter();

interface Open {
  drive: string;
  name: string;
  object: NomadObject;
  channel: ReturnType<typeof createObjectChannel>;
  sess: any;
  writable: boolean;
}

const open = new Map<string, Promise<Open>>();
const signers = new Map<string, Buffer>(); // writer key -> its signing key
const keyOf = (drive, name) => `${drive}/${name}`;
const hex = (b) => b4a.toString(b, 'hex');

function filePath() {
  return path.join(app.getPath('userData'), FILE);
}

async function readKept(): Promise<Array<{ drive: string; name: string; at: number }>> {
  try {
    const data = JSON.parse(await fs.readFile(filePath(), 'utf8'));
    return Array.isArray(data?.objects) ? data.objects.filter((o) => /^[0-9a-f]{64}$/.test(o?.drive) && !O.nameError(o?.name)) : [];
  } catch {
    return [];
  }
}

async function writeKept(list) {
  await fs.writeFile(filePath(), JSON.stringify({ objects: list }, null, 2));
}

async function keep(drive: string, name: string) {
  const list = await readKept();
  if (list.some((o) => o.drive === drive && o.name === name)) return;
  list.push({ drive, name, at: Date.now() });
  while (list.length > MAX_KEPT) list.shift();
  await writeKept(list);
}

// Stop keeping an object (it stays open until this Device restarts or nothing uses it).
export async function forget(drive: string, name: string) {
  await writeKept((await readKept()).filter((o) => !(o.drive === drive && o.name === name)));
}

export async function listKept() {
  return readKept();
}

async function signerOf(writer: string) {
  let k = signers.get(writer);
  if (!k) {
    k = await writerSignerKey(daemon.getCorestore(), writer);
    signers.set(writer, k);
  }
  return k;
}

// A key that writes or wrote the drive: its creator, or any key its writer set ever had.
async function everWriter(base, writer: string) {
  const key = b4a.from(writer, 'hex');
  if (b4a.equals(key, base.key)) return true;
  if (!base.system) return false;
  return !!(await base.system.get(key));
}

function ioFor(sess, name: string) {
  const base = sess.base;
  return {
    async readCode() {
      const buf = await autobases.readContent(sess, O.codePath(name));
      return buf ? b4a.toString(buf) : null;
    },
    async listMessages() {
      const out = [];
      for (const { path: p, record } of await autobases.listRecords(sess, O.logPrefix(name))) {
        if (!record || !p.endsWith('.json')) continue;
        const buf = await autobases.resolveRecordContent(record).catch(() => null);
        if (buf) out.push({ path: p, text: b4a.toString(buf) });
      }
      return out;
    },
    async put(p: string, text: string) {
      await autobases.putInline(sess, p, text);
    },
    writerKey: () => (base.writable && base.local?.keyPair?.secretKey ? hex(base.local.key) : null),
    sign: (text: string) => hex(hcrypto.sign(b4a.from(text), base.local.keyPair.secretKey)),
    async verify(msg) {
      if (!(await everWriter(base, msg.writer))) return false;
      return hcrypto.verify(b4a.from(O.signedText(msg)), b4a.from(msg.sig, 'hex'), await signerOf(msg.writer));
    },
    onUpdate(fn: () => void) {
      let timer = null;
      const on = () => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          fn();
        }, 150);
      };
      base.on('update', on);
      return () => {
        base.removeListener('update', on);
        if (timer) clearTimeout(timer);
      };
    },
  };
}

async function load(drive: string, name: string): Promise<Open> {
  const sess = await autobases.getOrLoadCollaborativeDrive(drive);
  if (!sess?.base) throw new Error('nomad.objects needs a collaborative drive');
  const io = ioFor(sess, name);
  let object: NomadObject;
  const entry: any = { drive, name, sess, writable: !!io.writerKey() };
  const channel = createObjectChannel({
    driveKey: drive,
    name,
    swarm: daemon.getSwarm(),
    store: daemon.getCorestore(),
    base: () => sess.base,
    myWriterKey: io.writerKey,
    onCall: (action, args) => object.call(action, args, { relayed: true }),
    onPeersChanged: () => {
      object?.hostChanged();
      events.emit('changed', { drive, name });
    },
  });
  object = createObject({
    name,
    io,
    createSandbox,
    isHost: () => channel.isHost(),
    onChange: () => {
      // Became a Writer since it opened: prove it, and keep the object running.
      const writable = !!io.writerKey();
      if (writable && !entry.writable) {
        channel.writableChanged();
        keep(drive, name).catch(() => {});
      }
      entry.writable = writable;
      events.emit('changed', { drive, name });
    },
  });
  entry.object = object;
  entry.channel = channel;
  await object.open();
  if (entry.writable) await keep(drive, name).catch(() => {});
  return entry;
}

// The object, opened once per Device.
export function get(drive: string, name: string): Promise<Open> {
  const err = O.nameError(name);
  if (err) return Promise.reject(new Error(err));
  if (!/^[0-9a-f]{64}$/.test(drive)) return Promise.reject(new Error('nomad.objects works on a drive page'));
  const k = keyOf(drive, name);
  let p = open.get(k);
  if (!p) {
    p = load(drive, name);
    open.set(k, p);
    p.catch(() => open.delete(k));
  }
  return p;
}

// A call from a page of the drive: this Device appends it, or relays it to a Writer online.
export async function call(drive: string, name: string, action: string, args: any) {
  const o = await get(drive, name);
  if (o.sess.base.writable) return o.object.call(action, args);
  return o.channel.relay(action, args);
}

export async function read(drive: string, name: string) {
  const o = await get(drive, name);
  const mine = o.sess.base.writable ? hex(o.sess.base.local.key) : null;
  return o.object.read(mine);
}

export async function info(drive: string, name: string) {
  const o = await get(drive, name);
  return { drive, ...o.object.info(), peers: o.channel.peers().length, writersOnline: o.channel.writersOnline().length };
}

// At start: open the objects this Device keeps, so their alarms run with no page open.
export async function setup() {
  for (const { drive, name } of await readKept()) {
    get(drive, name).catch((e) => logger.warn('Could not open a kept object', { drive, name, error: String(e?.message || e) }));
  }
}

export async function closeAll() {
  for (const p of open.values()) {
    const o = await p.catch(() => null);
    if (!o) continue;
    o.object.close();
    o.channel.close();
  }
  open.clear();
}

// --- Devtools (nomad://objects, internal object-devtools API) -------------------------------------

async function titleOf(sess): Promise<string> {
  try {
    const buf = await autobases.readContent(sess, '/index.json');
    const t = buf ? JSON.parse(b4a.toString(buf))?.title : '';
    return typeof t === 'string' ? t : '';
  } catch {
    return '';
  }
}

// Every object open on this Device, and the kept ones that failed to open.
export async function listAll() {
  const out = [];
  const seen = new Set<string>();
  for (const [k, p] of open) {
    const o = await p.catch(() => null);
    if (!o) continue;
    seen.add(k);
    out.push({
      drive: o.drive,
      name: o.name,
      title: await titleOf(o.sess),
      kept: false,
      open: true,
      ...o.object.info(),
      peers: o.channel.peers().length,
      writersOnline: o.channel.writersOnline().length,
    });
  }
  const kept = await readKept();
  for (const r of out) r.kept = kept.some((x) => x.drive === r.drive && x.name === r.name);
  for (const x of kept) {
    if (seen.has(keyOf(x.drive, x.name))) continue;
    out.push({ drive: x.drive, name: x.name, title: '', kept: true, open: false, ready: false, error: 'Not open on this Device' });
  }
  return out;
}

// The objects a drive has code for (/objects/<name>.js), open or not.
export async function namesIn(drive: string): Promise<string[]> {
  if (!/^[0-9a-f]{64}$/.test(drive)) return [];
  const sess = await autobases.getOrLoadCollaborativeDrive(drive).catch(() => null);
  if (!sess?.drive) return [];
  const names = [];
  for (const { path: p } of await autobases.listRecords(sess, O.CODE_ROOT)) {
    const m = /^\/objects\/([^/]+)\.js$/.exec(p);
    if (m && !O.nameError(m[1])) names.push(m[1]);
  }
  return names.sort();
}

export async function inspect(drive: string, name: string, upTo: string | null = null) {
  const o = await get(drive, name);
  const peers = o.channel.peers();
  return {
    drive,
    title: await titleOf(o.sess),
    info: { ...o.object.info(), peers: peers.length, writersOnline: o.channel.writersOnline().length },
    me: o.sess.base.writable ? hex(o.sess.base.local.key) : null,
    ...(await o.object.inspect(upTo)),
  };
}

export async function fireAlarm(drive: string, name: string, key: string) {
  const o = await get(drive, name);
  return o.object.fireAlarm(key);
}
