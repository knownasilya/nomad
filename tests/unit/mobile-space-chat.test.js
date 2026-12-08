// Chat in a shared Space on the phone (mobile/backend/lib/space-chat.mjs, ADR-0051 §9) against REAL
// Autobases on the Drive reducer, replicating in memory: a computer that owns the Vault, the Space
// Library and the Space Chat, and a phone it added to the Vault. The computer writes records the
// way desktop does; the phone reads the chat, asks for its key through the Vault, posts once it has
// it, moves its read mark, and works out what to notify.
//
// Test deps load from app/node_modules (see fs-core.mjs header); the phone module loads its own
// from mobile/node_modules, as it does in the app.

import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import os from 'os'
import fs from 'fs'
import * as sc from '../../shared/space-chat.mjs'
import * as sl from '../../shared/space-library.mjs'
import { grantPath, grantsPrefix } from '../../shared/drive-writers.mjs'
import { createFsCore, makeMetadata, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'
import { createPhoneChat } from '../../mobile/backend/lib/space-chat.mjs'

let Autobase, Hyperbee, Corestore, b4a
let open, apply

async function loadAppDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Autobase, Hyperbee, Corestore, b4a] = await Promise.all(['autobase', 'hyperbee', 'corestore', 'b4a'].map(loadAppDep))
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

const SPACE = 'e'.repeat(64) // the Space's Root Drive key
const ME = 'a'.repeat(32) // the user, an editor
const BEN = 'b'.repeat(32) // another member, the owner
const members = [
  { type: sl.MEMBER_TYPE, memberId: BEN, name: 'Ben', role: 'owner' },
  { type: sl.MEMBER_TYPE, memberId: ME, name: 'Ilse', role: 'editor' }
]

const people = sc.directory(members, [])
const putJson = (p, o) => ({ op: 'put', path: p, metadata: makeMetadata({ mtime: 1, ctime: 1 }), value: Buffer.from(JSON.stringify(o)).toString('base64') })
const hex = (buf) => b4a.toString(buf, 'hex')

async function readJson (base, p) {
  await base.update()
  const node = await base.view.get(p)
  return node ? JSON.parse(Buffer.from(node.value.value, 'base64').toString()) : null
}

async function readPrefix (base, prefix) {
  await base.update()
  const out = []
  for await (const node of base.view.createReadStream({ gte: prefix, lt: prefix + '\xff' })) out.push(JSON.parse(Buffer.from(node.value.value, 'base64').toString()))
  return out
}

async function until (check, ms = 15000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}

async function withSpace (fn) {
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'phone-chat-')))
  const [storeA, storeB] = dirs.map((d) => new Corestore(d))
  await storeA.ready(); await storeB.ready()
  const sa = storeA.replicate(true)
  const sb = storeB.replicate(false)
  sa.pipe(sb).pipe(sa)
  const mk = (store, ns, key) => new Autobase(store.namespace(ns), key, { open, apply, ...AUTOBASE_OPTS })

  // The computer: Vault, Space Library and Space Chat.
  const vaultA = mk(storeA, 'vault', null)
  const library = mk(storeA, 'library', null)
  const chatA = mk(storeA, 'chat', null)
  await Promise.all([vaultA.ready(), library.ready(), chatA.ready()])
  const chatKey = hex(chatA.key)
  await vaultA.append(putJson(`/.vault/spaces/${SPACE}.json`, { rootDriveKey: SPACE, name: 'Home', color: '#3a7', library: hex(library.key), memberId: ME, role: 'editor' }))
  for (const m of members) await library.append(putJson(sl.memberPath(m.memberId), m))
  await library.append(putJson(sl.LIB_CHAT, sl.makeChatPointer({ key: chatKey, createdBy: BEN })))
  const desk = sc.createChatStore(sc.autobaseAdapter(chatA, b4a))
  const ben = { memberId: BEN, role: 'owner' }
  await chatA.append(putJson(sc.CHAT_INDEX, sc.makeIndex()))
  await desk.setPerson({ memberId: BEN, name: 'Ben' })

  // The phone: a writer on the Vault; the Library and the chat it opens through its manager.
  const vaultB = mk(storeB, 'vault', vaultA.key)
  await vaultB.ready()
  await vaultA.append({ addWriter: hex(vaultB.local.key) })
  await vaultA.update()
  await until(async () => { await vaultB.update(); return vaultB.writable })
  const opened = new Map()
  const manager = {
    swarm: { connections: [], on () {} },
    async open (_type, key) {
      const k = hex(key)
      if (!opened.has(k)) {
        const base = mk(storeB, 'open-' + k, key)
        await base.ready()
        await until(async () => { await base.update(); return base.view.version > 0 })
        opened.set(k, { drive: base, refs: 1 })
      }
      return opened.get(k)
    },
    drives: new Map(),
    cacheKey: (t, k) => t + ':' + k
  }
  const events = []
  const phone = createPhoneChat({ getVault: () => vaultB, manager, emit: (e) => events.push(e) })
  try {
    return await fn({ phone, desk, ben, chatA, chatKey, vaultA, vaultB, library, opened, events })
  } finally {
    for (const { drive } of opened.values()) await drive.close()
    await vaultB.close(); await chatA.close(); await library.close(); await vaultA.close()
    sa.destroy(); sb.destroy()
    await storeA.close(); await storeB.close()
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  }
}

describe('Chat on the phone (ADR-0051 §9)', () => {
  it('reads the chat, asks for its key through the Vault, and posts once it has it', async () => {
    await withSpace(async ({ phone, desk, ben, chatA, chatKey, vaultA, opened }) => {
      const hello = await desk.post({ me: ben, members, channel: 'general', text: 'Dinner at 7?', name: 'Ben' })

      // The Library replicates in; its /chat.json names the chat.
      await until(async () => (await phone.handle('spaces'))[0]?.hasChat)
      const [home] = await phone.handle('spaces')
      expect(home).toMatchObject({ space: SPACE, name: 'Home', hasChat: true })
      await until(async () => (await phone.handle('spaces'))[0].unread === 1)

      const ov = await phone.handle('overview', { space: SPACE })
      expect(ov).toMatchObject({ state: 'ready', chat: chatKey, canPost: false, memberId: ME })
      expect(ov.channels.map((c) => c.name)).toEqual(['general'])
      expect(ov.people.map((p) => p.name)).toEqual(['Ben', 'Ilse'])

      const page = await phone.handle('messages', { space: SPACE, channel: 'general' })
      expect(page.messages.map((m) => [m.author, m.text])).toEqual([['Ben', 'Dinner at 7?']])

      // It can't post yet: it asks the user's computers for a key on the chat.
      await expect(phone.handle('post', { space: SPACE, channel: 'general', text: 'Yes!' })).rejects.toThrow(/can’t post here yet/)
      const phoneChat = opened.get(chatKey).drive
      const writerKey = hex(phoneChat.local.key)
      await until(async () => !!(await readJson(vaultA, grantPath(chatKey, writerKey))))
      expect((await readPrefix(vaultA, grantsPrefix(chatKey)))[0]).toMatchObject({ drive: chatKey, writerKey })

      // The computer grants it (drive-writers.ts sync); the phone writes.
      await chatA.append({ addWriter: writerKey })
      await chatA.update()
      await until(async () => { await phoneChat.update(); return phoneChat.writable })
      await phone.refresh(SPACE)
      const reply = await phone.handle('post', { space: SPACE, channel: 'general', text: 'Yes! @Ben I’ll bring bread', thread: hello.id })
      expect(reply).toMatchObject({ by: ME, thread: hello.id, mentions: [BEN] })
      await until(async () => { await chatA.update(); return (await desk.thread('general', hello.id))?.replies.length === 1 })

      // The phone wrote a Person for this member, since none was there.
      expect((await desk.people()).map((p) => p.name).sort()).toEqual(['Ben', 'Ilse'])

      // Reactions, and the read mark in the Vault.
      await phone.handle('react', { space: SPACE, channel: 'general', id: hello.id, emoji: '👍' })
      const t = await phone.handle('thread', { space: SPACE, channel: 'general', id: hello.id })
      expect(t.root.reactions).toEqual([{ emoji: '👍', count: 1, mine: true, by: [ME] }])
      expect(t.replies[0].runs.some((r) => r.mention === BEN)).toBe(true)
      await until(async () => (await readJson(vaultA, sc.readPath(SPACE, 'general')))?.last === reply.id)

      // A message to the Assistant stays on the computer.
      await expect(phone.handle('post', { space: SPACE, channel: 'general', text: '@Assistant what time is it?' })).rejects.toThrow(/Assistant/)
    })
  }, 60000)

  it('notifies a mention and an answer in a thread the person wrote in, never the first look', async () => {
    await withSpace(async ({ phone, desk, ben, chatA, chatKey }) => {
      const old = await desk.post({ me: ben, members, people, channel: 'general', text: 'Old news @Ilse', name: 'Ben' })
      await until(async () => (await phone.refreshAll()) === 1)
      await until(async () => (await phone.handle('messages', { space: SPACE, channel: 'general' })).messages.length === 1)
      const first = await phone.handle('notifications', { since: null })
      expect(first.notify).toEqual([])
      expect(first.since[chatKey]).toBe(old.id)

      // A mention.
      const ping = await desk.post({ me: ben, members, people, channel: 'general', text: '@Ilse can you pick up milk?', name: 'Ben' })
      await chatA.update()
      await until(async () => (await phone.handle('notifications', { since: first.since })).notify.length === 1)
      const second = await phone.handle('notifications', { since: first.since })
      expect(second.notify[0]).toMatchObject({ title: 'Ben mentioned you in #general in Home', body: '@Ilse can you pick up milk?', space: SPACE, channel: 'general', id: ping.id, thread: null })
      expect(second.since[chatKey]).toBe(ping.id)
      expect((await phone.handle('notifications', { since: second.since })).notify).toEqual([])

      // An answer in a thread this person started (written as them from the computer).
      const mine = await desk.post({ me: { memberId: ME, role: 'editor' }, members, channel: 'general', text: 'Who wants pizza?', name: 'Ilse' })
      const answer = await desk.post({ me: ben, members, channel: 'general', text: 'Me', thread: mine.id, name: 'Ben' })
      await chatA.update()
      await until(async () => (await phone.handle('notifications', { since: second.since })).notify.length === 1)
      const third = await phone.handle('notifications', { since: second.since })
      expect(third.notify[0]).toMatchObject({ title: 'Ben answered you in #general in Home', id: answer.id, thread: mine.id })
    })
  }, 60000)
})
