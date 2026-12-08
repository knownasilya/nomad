// Chat in a shared Space on the phone (ADR-0051 §9; desktop: app/bg/hyper/space-chat.ts). The same
// Space Chat desktop writes: its own Autobase, named by the Space Library's /chat.json, run through
// the store in shared/space-chat.mjs, so every rule (who may post, edit, delete, react, who a
// mention names, what alerts) is desktop's. backend.mjs makes this once (createPhoneChat) and
// reaches it over RPC_APPS `chat`.
//
// Writing: the phone asks for its own key on the chat two ways. The Vault drive-writers flow
// (askToEdit), which any of the user's computers that writes the chat answers; and, when this person
// can edit the Space and the phone writes its Library, a Space Writer grant of kind 'member', which
// any member's Device that writes the chat answers. A phone that writes both grants other members'
// asks the same way desktop does (writersToGrant).
//
// Starting a Space's chat, making and renaming channels, and the @Assistant stay on the computer.
// Read marks are the person's own, in their Vault. Typing and online go over the same
// `nomad/space-chat` Protomux channel as desktop's.
//
//   spaces                            the shared Spaces, each with its unread count
//   overview  { space }               channels, people (with pictures), what this phone can do
//   messages  { space, channel, before? }
//   thread    { space, channel, id }
//   post      { space, channel, text, thread? }
//   edit      { space, channel, id, text } · remove { space, channel, id }
//   react     { space, channel, id, emoji, on? }
//   markRead  { space, channel, id }
//   typing    { space, channel|null, thread? } · typingNow { space, channel, thread? }
//   notifications { since: { [chatKey]: messageId } | null } -> { notify, since }

import b4a from 'b4a'
import sodium from 'sodium-universal'
import hcrypto from 'hypercore-crypto'
import Protomux from 'protomux'
import c from 'compact-encoding'
import { decodeInlineJson } from '../../../shared/fs-core.mjs'
import * as sc from '../../../shared/space-chat.mjs'
import * as sl from '../../../shared/space-library.mjs'
import * as spaceLib from './space-library.mjs'
import { inlineOp, boundedUpdate } from './vault.mjs'
import { DRIVE_AUTOBASE } from '../../rpc-commands.mjs'

const SPACES_PREFIX = '/.vault/spaces/'
const hex = (buf) => (buf ? b4a.toString(buf, 'hex') : null)
const randomHex = (n) => b4a.toString(hcrypto.randomBytes(n), 'hex')
const MAX_PICTURES = 64

function sha256 (buf) {
  const out = b4a.alloc(32)
  sodium.crypto_hash_sha256(out, buf)
  return out
}

async function readRecord (base, path) {
  const node = await base.view.get(path)
  return node ? decodeInlineJson(node.value, b4a) : null
}

async function readPrefix (base, prefix) {
  const out = []
  for await (const node of base.view.createReadStream({ gte: prefix, lt: prefix + '\xff' })) {
    const rec = decodeInlineJson(node.value, b4a)
    if (rec) out.push(rec)
  }
  return out
}

function withTimeout (p, ms, fallback = null) {
  let timer
  return Promise.race([p, new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })]).finally(() => clearTimeout(timer))
}

/**
 * getVault()                   the opened Vault Autobase, or null
 * manager                      the DriveManager (opens the Library and the chat, its swarm)
 * emit({ space, kind })        to the UI: 'changed' (records here or replicated in) or 'typing'
 * personFor(space)             -> { name, profileUrl, thumb, messageLink } for this member's Person
 *                                 (the Space's Persona), or null
 * readProfileFile(url, path)   -> bytes of a file in a Profile Drive, or null (people's pictures)
 */
export function createPhoneChat ({ getVault, manager, emit = () => {}, personFor = async () => null, readProfileFile = async () => null }) {
  const open = new Map() // space -> { space, key, base, store }
  const opening = new Map()
  const watchedLibs = new Set()
  const rootAuthors = new Map() // chat key -> Map
  const pictures = new Map() // profileUrl + thumb -> data: URL or ''

  function vault () {
    const v = getVault()
    if (!v) throw new Error('Link this phone to your computer to use Chat')
    return v
  }

  async function spaceRecords () {
    const v = getVault()
    if (!v) return []
    await boundedUpdate(v, 1000)
    return (await readPrefix(v, SPACES_PREFIX).catch(() => []))
      .filter((s) => s && !s.deleted && sl.isShared(s) && !s.movedTo && !s.removed && sl.isKey(s.rootDriveKey))
  }

  async function libraryOf (space) {
    const v = getVault()
    if (!v) return null
    return spaceLib.libraryFor({ vault: v, manager }, space).catch(() => null)
  }

  // Opening
  // =

  // The open Space Chat of a shared Space, or null when it isn't shared or has no chat yet.
  async function chatFor (space) {
    if (!sl.isKey(space)) return null
    const lib = await libraryOf(space)
    if (!lib) return null
    watchLibrary(space, lib)
    let pointer = await readRecord(lib.base, sl.LIB_CHAT).catch(() => null)
    if (!sl.isChatPointer(pointer)) {
      await boundedUpdate(lib.base, 2000)
      pointer = await readRecord(lib.base, sl.LIB_CHAT).catch(() => null)
    }
    if (!sl.isChatPointer(pointer)) return null
    const cur = open.get(space)
    if (cur && cur.key === pointer.key && !cur.base.closing) return cur
    if (opening.has(space)) return opening.get(space)
    const p = (async () => {
      const entry = await manager.open(DRIVE_AUTOBASE, b4a.from(pointer.key, 'hex'))
      entry.refs++ // kept open while the app runs, like the Libraries
      const chat = { space, key: pointer.key, base: entry.drive, store: sc.createChatStore(sc.autobaseAdapter(entry.drive, b4a), { rand: randomHex }) }
      open.set(space, chat)
      attach(chat)
      return chat
    })()
    opening.set(space, p)
    try {
      return await p
    } finally {
      opening.delete(space)
    }
  }

  // A Library that names no chat yet: look again when it changes.
  function watchLibrary (space, lib) {
    if (watchedLibs.has(lib.library)) return
    watchedLibs.add(lib.library)
    let timer = null
    lib.base.on('update', () => {
      clearTimeout(timer)
      timer = setTimeout(() => refresh(space).catch(() => {}), 1000)
    })
  }

  function attach (chat) {
    let timer = null
    chat.base.on('update', () => {
      clearTimeout(timer)
      timer = setTimeout(() => emit({ space: chat.space, kind: 'changed' }), 150)
    })
    ensureLive()
    for (const conn of manager.swarm.connections) openLive(conn, chat)
  }

  // Open every shared Space's chat, ask for this phone's key on it, and keep this member's Person:
  // at start and whenever the Vault changes. Returns how many chats are open.
  async function refreshAll () {
    let n = 0
    for (const s of await spaceRecords()) {
      if (await refresh(s.rootDriveKey).catch((e) => { console.log('[space-chat] refresh', e?.message || e); return false })) n++
    }
    return n
  }

  async function refresh (space) {
    const chat = await withTimeout(chatFor(space), 30000)
    if (!chat) return false
    const lib = await libraryOf(space)
    await askForKey(chat, lib)
    await grantMembers(chat, lib)
    await keepPerson(chat, lib)
    emit({ space, kind: 'changed' })
    return true
  }

  async function askForKey (chat, lib) {
    if (chat.base.writable) return false
    const v = getVault()
    const writerKey = hex(chat.base.local?.key)
    if (!v || !writerKey) return false
    let asked = await spaceLib.askToEdit({ vault: v }, chat.key, chat.base).catch(() => false)
    if (lib?.writable && sl.isMemberId(lib.memberId)) {
      const grants = await readPrefix(lib.base, sl.WRITERS_PREFIX + chat.key + '/').catch(() => [])
      if (!sl.writerState(grants, { drive: chat.key, writerKey })) {
        const rec = sl.makeSpaceWriter({ drive: chat.key, writerKey, memberId: lib.memberId, device: hex(v.local?.key), kind: 'member' })
        await lib.base.append(inlineOp(sl.writerGrantPath(chat.key, writerKey), rec))
        await boundedUpdate(lib.base)
        asked = true
      }
    }
    if (asked) console.log('[space-chat] asked to write', chat.key.slice(0, 8))
    return asked
  }

  // Members' asks for a key on this chat, when this phone writes the chat and the Library.
  async function grantMembers (chat, lib) {
    if (!chat.base.writable || !lib?.writable) return 0
    const grants = (await readPrefix(lib.base, sl.WRITERS_PREFIX + chat.key + '/').catch(() => [])).filter(sl.isSpaceWriter)
    const members = await spaceLib.memberRecords(lib)
    let n = 0
    for (const g of sl.writersToGrant(grants, members, (d) => d === chat.key, chat.key)) {
      try {
        await chat.base.append({ addWriter: g.writerKey })
        await boundedUpdate(chat.base)
        await lib.base.append(inlineOp(sl.writerGrantPath(g.drive, g.writerKey), sl.markWriterGranted(g, lib.memberId)))
        await boundedUpdate(lib.base)
        n++
      } catch (e) {
        console.log('[space-chat] could not grant a member', e?.message || e)
      }
    }
    return n
  }

  // A member who has only written from the phone still needs a Person to show by. The computer
  // keeps it in step with their Persona (its title and picture); the phone only writes one that
  // isn't there yet, so the two never trade a fuller record for a thinner one.
  async function keepPerson (chat, lib) {
    if (!chat.base.writable || !sl.isMemberId(lib?.memberId)) return false
    const have = (await chat.store.people()).some((p) => p.memberId === lib.memberId)
    if (have) return false
    const members = await spaceLib.memberRecords(lib)
    const member = members.find((m) => m.memberId === lib.memberId)
    const view = await personFor(chat.space).catch(() => null)
    return chat.store.setPerson({
      memberId: lib.memberId,
      name: view?.name || member?.name || 'Someone',
      profileUrl: view?.profileUrl || null,
      thumb: view?.thumb || null,
      messageLink: view?.messageLink || null
    })
  }

  // Reading
  // =

  async function need (space) {
    const chat = await withTimeout(chatFor(space), 30000)
    if (!chat) throw new Error('This Space has no chat yet')
    return chat
  }

  async function me (space) {
    const rec = (await spaceRecords()).find((s) => s.rootDriveKey === space)
    if (!rec || !sl.isMemberId(rec.memberId)) return null
    return { memberId: rec.memberId, role: rec.role || 'viewer' }
  }

  async function needMe (space) {
    const m = await me(space)
    if (!m) throw new Error('This Space doesn’t know you yet. Try again in a moment')
    return m
  }

  async function members (space) {
    const lib = await libraryOf(space)
    return lib ? sl.sortMembers(await spaceLib.memberRecords(lib)) : []
  }

  async function dirOf (chat, space) {
    return sc.directory(await members(space), await chat.store.people())
  }

  async function readMarks (space, channels) {
    const out = new Map()
    const v = getVault()
    if (!v) return out
    for (const ch of channels) {
      const r = await readRecord(v, sc.readPath(space, ch.id)).catch(() => null)
      if (r && sc.isMessageId(r.last)) out.set(ch.id, r.last)
    }
    return out
  }

  async function spaces () {
    vault()
    const out = []
    for (const s of await spaceRecords()) {
      const chat = await withTimeout(chatFor(s.rootDriveKey).catch(() => null), 8000)
      let unread = 0
      if (chat) {
        const m = await me(s.rootDriveKey)
        const list = await chat.store.channels()
        const marks = await readMarks(s.rootDriveKey, list)
        for (const ch of list) unread += await chat.store.unread(ch.id, marks.get(ch.id) || null, m?.memberId)
      }
      out.push({ space: s.rootDriveKey, name: s.name || 'Space', color: s.color || null, role: s.role || 'viewer', hasChat: !!chat, unread: Math.min(unread, sc.MAX_UNREAD + 1) })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  // A person's picture (directory's thumbUrl, a file in their Profile Drive) as a data: URL.
  async function picture (thumbUrl) {
    const m = /^(hyper:\/\/[0-9a-f]{64}\/)([\w./-]{1,100})$/.exec(String(thumbUrl || ''))
    if (!m || m[2].includes('..')) return null
    const profileUrl = m[1]
    const thumb = '/' + m[2]
    const k = profileUrl + thumb
    if (pictures.has(k)) return pictures.get(k) || null
    const ext = String(thumb).split('.').pop().toLowerCase()
    const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext]
    let url = ''
    if (mime) {
      const bytes = await withTimeout(readProfileFile(profileUrl, thumb).catch(() => null), 4000)
      if (bytes && bytes.length < 400 * 1024) url = `data:${mime};base64,${b4a.toString(bytes, 'base64')}`
    }
    if (pictures.size >= MAX_PICTURES) pictures.delete(pictures.keys().next().value)
    pictures.set(k, url)
    return url || null
  }

  async function overview (space) {
    vault()
    const rec = (await spaceRecords()).find((s) => s.rootDriveKey === space)
    const base = { space, name: rec?.name || 'Space', color: rec?.color || null, shared: !!rec, role: rec?.role || null, memberId: rec?.memberId || null }
    if (!rec) return { ...base, state: 'unshared' }
    const chat = await withTimeout(chatFor(space).catch(() => null), 15000)
    if (!chat) return { ...base, state: 'none' }
    const m = await me(space)
    const all = await chat.store.channels({ archived: true })
    const marks = await readMarks(space, all)
    const channels = []
    for (const ch of all) {
      channels.push({
        ...ch,
        unread: ch.archived ? 0 : await chat.store.unread(ch.id, marks.get(ch.id) || null, m?.memberId),
        read: marks.get(ch.id) || null
      })
    }
    const online = onlineIn(chat)
    const people = []
    for (const p of await dirOf(chat, space)) {
      people.push({ ...p, online: p.memberId === m?.memberId || online.has(p.memberId), picture: await picture(p.thumbUrl) })
    }
    if (!chat.base.writable) refresh(space).catch(() => {})
    return { ...base, state: 'ready', chat: chat.key, canPost: !!chat.base.writable, quickReactions: sc.QUICK_REACTIONS, channels, people }
  }

  async function withRuns (chat, space, list) {
    const dir = await dirOf(chat, space)
    return list.map((msg) => ({ ...msg, author: sc.authorName(msg, dir), runs: sc.textRuns(msg.text, dir) }))
  }

  async function messages (space, channel, { before = null, limit = sc.PAGE_SIZE } = {}) {
    const chat = await need(space)
    const m = await me(space)
    const page = await chat.store.page(channel, { before, limit: Math.max(1, Math.min(200, Number(limit) || sc.PAGE_SIZE)), myMemberId: m?.memberId || null })
    return { ...page, messages: await withRuns(chat, space, page.messages) }
  }

  async function thread (space, channel, id) {
    const chat = await need(space)
    const m = await me(space)
    const t = await chat.store.thread(channel, id, { myMemberId: m?.memberId || null })
    if (!t) return null
    const [root, ...replies] = await withRuns(chat, space, [t.root, ...t.replies])
    return { root, replies }
  }

  // Writing
  // =

  async function writeCtx (space) {
    const chat = await need(space)
    if (!chat.base.writable) {
      await askForKey(chat, await libraryOf(space)).catch(() => {})
      throw new Error('This phone can’t post here yet. It asked to; one of your computers, or someone in the Space, lets it in when they’re online')
    }
    const m = await needMe(space)
    const list = await members(space)
    const dir = sc.directory(list, await chat.store.people())
    return { chat, me: m, members: list, dir }
  }

  async function post (space, { channel, text, thread: root = null }) {
    const { chat, me: m, members: list, dir } = await writeCtx(space)
    if (sc.asksAssistant(text, dir)) throw new Error('Ask the Assistant from Chat on your computer. Here it would be posted for everyone')
    await keepPerson(chat, await libraryOf(space)).catch(() => {})
    const name = dir.find((p) => p.memberId === m.memberId)?.name || ''
    const msg = await chat.store.post({ me: m, members: list, channel, text, thread: root, name, people: dir })
    await markRead(space, channel, msg.id).catch(() => {})
    sendTyping(chat, null)
    return msg
  }

  async function edit (space, { channel, id, text }) {
    const { chat, me: m, dir } = await writeCtx(space)
    return chat.store.edit({ me: m, channel, id, text, people: dir })
  }

  async function remove (space, { channel, id }) {
    const { chat, me: m } = await writeCtx(space)
    return chat.store.remove({ me: m, channel, id })
  }

  async function react (space, { channel, id, emoji, on = null }) {
    const { chat, me: m, members: list } = await writeCtx(space)
    return chat.store.react({ me: m, members: list, channel, id, emoji, on })
  }

  // Move this person's read mark in one channel forward, on all their Devices (the Vault).
  async function markRead (space, channel, id) {
    if (!sc.isMessageId(id) || !sc.isChannelId(channel)) return false
    const v = vault()
    if (!v.writable) return false
    const path = sc.readPath(space, channel)
    const prev = await readRecord(v, path).catch(() => null)
    const next = sc.laterMark(prev, id)
    if (!next || next === prev?.last) return false
    await v.append(inlineOp(path, sc.makeReadMark(next)))
    await boundedUpdate(v)
    emit({ space, kind: 'changed' })
    return true
  }

  // Notifications: mentions and answers since the UI's marks (one per chat, kept on the phone).
  // A chat the UI never looked at starts from its newest message.
  async function notifications (since) {
    const marks = since && typeof since === 'object' ? { ...since } : {}
    const notify = []
    for (const s of await spaceRecords()) {
      const chat = open.get(s.rootDriveKey)
      if (!chat || !sl.isMemberId(s.memberId)) continue
      await boundedUpdate(chat.base, 1000)
      if (!rootAuthors.has(chat.key)) rootAuthors.set(chat.key, new Map())
      const prev = sc.isMessageId(marks[chat.key]) ? marks[chat.key] : null
      const { alerts, since: next } = await chat.store.alerts(s.memberId, prev, { rootAuthors: rootAuthors.get(chat.key) })
      if (next) marks[chat.key] = next
      if (!alerts.length) continue
      const channels = await chat.store.channels({ archived: true })
      const dir = await dirOf(chat, s.rootDriveKey)
      for (const a of alerts.slice(-5)) {
        const where = `#${channels.find((ch) => ch.id === a.channel)?.name || 'general'} in ${s.name || 'Space'}`
        const by = sc.authorName(a, dir)
        const mention = (a.mentions || []).includes(s.memberId)
        notify.push({
          title: mention ? `${by} mentioned you in ${where}` : `${by} answered you in ${where}`,
          body: a.text.length > 200 ? a.text.slice(0, 199) + '…' : a.text,
          space: s.rootDriveKey,
          channel: a.channel,
          thread: a.thread || null,
          id: a.id
        })
      }
    }
    return { notify, since: marks }
  }

  // Typing and online (nomad/space-chat, the same frames as desktop's)
  // =

  const peers = new Map() // chat key -> peerId -> { send, memberId }
  const typingSeen = new Map() // chat key -> memberId -> frame + seen
  const lastTyping = new Map()
  let listening = false

  function ensureLive () {
    if (listening) return
    listening = true
    manager.swarm.on('connection', (conn) => {
      for (const chat of open.values()) openLive(conn, chat)
    })
  }

  function openLive (conn, chat) {
    const peerId = hex(conn.remotePublicKey)
    if (!peerId) return
    if (!peers.has(chat.key)) peers.set(chat.key, new Map())
    const list = peers.get(chat.key)
    if (list.has(peerId)) return
    let mux
    try {
      mux = Protomux.from(conn)
    } catch {
      return
    }
    const entry = { send: () => {}, memberId: null }
    const channel = mux.createChannel({
      protocol: sc.LIVE_PROTOCOL,
      id: sha256(sc.liveIdInput(chat.key, b4a)),
      messages: [{
        encoding: c.buffer,
        onmessage (data) {
          let msg
          try { msg = JSON.parse(b4a.toString(data)) } catch { return }
          if (msg?.type === 'hello' && sl.isMemberId(msg.memberId)) {
            entry.memberId = msg.memberId
            emit({ space: chat.space, kind: 'typing' })
          } else if (msg?.type === 'typing') {
            const t = sc.parseTyping(msg)
            if (!t) return
            if (!typingSeen.has(chat.key)) typingSeen.set(chat.key, new Map())
            typingSeen.get(chat.key).set(t.memberId, { ...t, seen: Date.now() })
            emit({ space: chat.space, kind: 'typing' })
          } else if (msg?.type === 'stop' && sl.isMemberId(msg.memberId)) {
            typingSeen.get(chat.key)?.delete(msg.memberId)
            emit({ space: chat.space, kind: 'typing' })
          }
        }
      }],
      async onopen () {
        const m = await me(chat.space).catch(() => null)
        if (m) entry.send(b4a.from(JSON.stringify({ type: 'hello', memberId: m.memberId })))
      },
      onclose () {
        list.delete(peerId)
        emit({ space: chat.space, kind: 'typing' })
      }
    })
    if (!channel) return
    entry.send = (buf) => {
      try { channel.messages[0].send(buf) } catch {}
    }
    list.set(peerId, entry)
    channel.open()
  }

  function onlineIn (chat) {
    const out = new Set()
    for (const p of peers.get(chat.key)?.values() || []) if (p.memberId) out.add(p.memberId)
    return out
  }

  async function sendTyping (chat, channel, root = null) {
    const m = await me(chat.space).catch(() => null)
    if (!m) return
    let frame
    if (channel) {
      const k = `${chat.key}/${channel}/${root || ''}`
      if (Date.now() - (lastTyping.get(k) || 0) < 3000) return
      lastTyping.set(k, Date.now())
      frame = sc.makeTyping({ memberId: m.memberId, channel, thread: root })
      if (!frame) return
    } else {
      for (const k of lastTyping.keys()) if (k.startsWith(chat.key)) lastTyping.delete(k)
      frame = { type: 'stop', memberId: m.memberId }
    }
    const buf = b4a.from(JSON.stringify(frame))
    for (const p of peers.get(chat.key)?.values() || []) p.send(buf)
  }

  async function typing (space, channel, root = null) {
    const chat = open.get(space)
    if (chat) await sendTyping(chat, channel || null, root)
    return true
  }

  async function typingNow (space, channel, root = null) {
    const chat = open.get(space)
    if (!chat) return { names: [], line: '', online: [] }
    const m = await me(space)
    const entries = [...(typingSeen.get(chat.key)?.values() || [])]
    const ids = sc.typingIn(entries, { channel, thread: root, me: m?.memberId || null })
    const dir = await dirOf(chat, space)
    const names = ids.map((id) => dir.find((p) => p.memberId === id)?.name || 'Someone')
    return { names, line: sc.typingLine(names), online: [...onlineIn(chat)] }
  }

  async function handle (action, args = {}) {
    const space = String(args.space || '')
    const channel = args.channel == null ? null : String(args.channel)
    if (action === 'spaces') return spaces()
    if (action === 'overview') return overview(space)
    if (action === 'messages') return messages(space, channel, { before: args.before || null, limit: args.limit })
    if (action === 'thread') return thread(space, channel, String(args.id || ''))
    if (action === 'post') return post(space, { channel, text: String(args.text || ''), thread: args.thread || null })
    if (action === 'edit') return edit(space, { channel, id: String(args.id || ''), text: String(args.text || '') })
    if (action === 'remove') return remove(space, { channel, id: String(args.id || '') })
    if (action === 'react') return react(space, { channel, id: String(args.id || ''), emoji: String(args.emoji || ''), on: typeof args.on === 'boolean' ? args.on : null })
    if (action === 'markRead') return markRead(space, channel, String(args.id || ''))
    if (action === 'typing') return typing(space, channel, args.thread || null)
    if (action === 'typingNow') return typingNow(space, channel, args.thread || null)
    if (action === 'notifications') return notifications(args.since)
    throw new Error(`Unknown chat action: ${action}`)
  }

  return { handle, refreshAll, refresh, chatFor, notifications }
}
