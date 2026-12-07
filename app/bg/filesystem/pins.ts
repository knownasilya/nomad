import b4a from 'b4a';
import * as filesystem from './index';
import * as autobases from '../hyper/autobases';
import { normalizeUrl } from '../../lib/urls';

// exported api
// =

export async function setup() {
  // The private drive is an Autobase (ADR-0010); pins live in the file body of /nomad/pins.json.
  // Fresh drives have no legacy metadata-encoded pins to migrate, so just ensure the file exists.
  const sess = filesystem.get();
  const existing = await autobases.readContent(sess, '/nomad/pins.json');
  if (existing) return;
  await write([]);
}

export async function getCurrent(): Promise<string[]> {
  return read();
}

export async function isPinned(url: string): Promise<boolean> {
  return (await read()).includes(url);
}

export async function add(url: string) {
  var data = await read();
  if (!data.includes(url)) {
    data.push(url);
    await write(data);
  }
}

export async function remove(url: string) {
  var data = await read();
  var index = data.indexOf(url);
  if (index === -1) return;
  data.splice(index, 1);
  await write(data);
}

// internal methods
// =

async function read(): Promise<string[]> {
  var data: unknown[];
  try {
    const buf = await autobases.readContent(filesystem.get(), '/nomad/pins.json');
    data = buf ? JSON.parse(b4a.toString(buf)) : [];
  } catch (e) {
    data = [];
  }
  return data.filter((b) => b && typeof b === 'string').map((v) => normalizeUrl(v));
}

async function write(data: unknown[]) {
  data = data && Array.isArray(data) ? data : [];
  data = data.filter((b) => b && typeof b === 'string');
  await autobases.putInline(
    filesystem.get(),
    '/nomad/pins.json',
    b4a.from(JSON.stringify(data, null, 2))
  );
}
