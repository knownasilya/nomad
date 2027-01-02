// The phone's Reader and Notes (mobile/backend/lib/vault-apps.mjs, ADR-0017) against a REAL Vault:
// two Autobase writers (a computer and a phone) on the shared fs-core reducer, replicating in memory.
// The computer side writes records the way desktop's vault.js does (inline JSON at the paths in
// shared/vault-apps.mjs), so this checks that each Device reads what the other one wrote.
//
// Deps load from app/node_modules (the repo root has none — see fs-core.mjs header).

import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import path from 'path'
import os from 'os'
import fs from 'fs'
import http from 'http'
import crypto from 'crypto'
import { createFsCore, makeMetadata, AUTOBASE_OPTS } from '../../shared/fs-core.mjs'
import * as apps from '../../shared/vault-apps.mjs'
import * as ra from '../../shared/reader-articles.mjs'
import * as names from '../../shared/names.mjs'
import * as jl from '../../shared/jobs.mjs'
import * as du from '../../shared/device-updates.mjs'
import * as phone from '../../mobile/backend/lib/vault-apps.mjs'
import { createPhoneSessions } from '../../mobile/backend/lib/sessions.mjs'
import * as pe from '../../shared/personas.mjs'

let Autobase, Hyperbee, Corestore, b4a
let open, apply

async function loadAppDep (name) {
  const rq = createRequire(path.join(process.cwd(), 'app', 'package.json'))
  const m = await import(pathToFileURL(rq.resolve(name)).href)
  return m.default ?? m
}

beforeAll(async () => {
  ;[Autobase, Hyperbee, Corestore, b4a] = await Promise.all(
    ['autobase', 'hyperbee', 'corestore', 'b4a'].map(loadAppDep)
  )
  ;({ open, apply } = createFsCore({ Hyperbee, b4a }))
})

const KEY = 'a'.repeat(64)
const FEED = `hyper://${KEY}/`
const SPACE = 'c'.repeat(64) // a Space's Root Drive key: subscriptions are per Space

// What desktop's vault.js putAppRecord appends: an inline JSON control record.
const putJson = (p, o) => ({
  op: 'put',
  path: p,
  metadata: makeMetadata({ mtime: 1, ctime: 1 }),
  value: Buffer.from(JSON.stringify(o)).toString('base64')
})

async function readJson (base, p) {
  await base.update()
  const node = await base.view.get(p)
  return node ? JSON.parse(Buffer.from(node.value.value, 'base64').toString()) : null
}

async function until (check, ms = 10000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}

// A computer that owns the Vault, and a phone it added as a writer.
async function withDevices (fn) {
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'vault-apps-')))
  const [storeA, storeB] = dirs.map((d) => new Corestore(d))
  await storeA.ready(); await storeB.ready()
  const sa = storeA.replicate(true)
  const sb = storeB.replicate(false)
  sa.pipe(sb).pipe(sa)

  const computer = new Autobase(storeA.namespace('vault'), null, { open, apply, ...AUTOBASE_OPTS })
  await computer.ready()
  const phoneBase = new Autobase(storeB.namespace('vault'), computer.key, { open, apply, ...AUTOBASE_OPTS })
  await phoneBase.ready()
  await computer.append({ addWriter: b4a.toString(phoneBase.local.key, 'hex') })
  await computer.update()
  await until(async () => { await phoneBase.update(); return phoneBase.writable })

  try {
    return await fn({ computer, phone: phoneBase, storeA, storeB })
  } finally {
    await phoneBase.close(); await computer.close()
    sa.destroy(); sb.destroy()
    await storeA.close(); await storeB.close()
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  }
}

describe('phone Reader and Notes over a shared Vault (ADR-0017)', () => {
  it('reads the subscriptions and notes the computer wrote', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await computer.append(putJson(apps.followPath(SPACE, FEED), apps.followRecord(FEED)))
      const note = apps.makeNote({ id: apps.newNoteId(), body: 'Groceries\nmilk, eggs' })
      await computer.append(putJson(apps.notePath(note.id), note))
      await computer.update()

      await until(async () => (await phone.readerState(base, SPACE)).follows.length === 1)
      expect((await phone.readerState(base, SPACE)).follows).toEqual([FEED])
      expect((await phone.readerState(base, 'd'.repeat(64))).follows).toEqual([]) // another Space
      await until(async () => (await phone.listNotes(base)).notes.length === 1)
      const [seen] = (await phone.listNotes(base)).notes
      expect(seen).toMatchObject({ id: note.id, body: note.body, title: 'Groceries', snippet: 'milk, eggs' })
    })
  }, 30000)

  it('writes notes and read marks the computer can read', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await phone.follow(base, SPACE, FEED)
      const saved = await phone.saveNote(base, { body: 'From my phone' })
      await phone.saveRead(base, SPACE, [FEED + 'posts/1/'])

      await until(async () => !!(await readJson(computer, apps.notePath(saved.id))))
      const stored = await readJson(computer, apps.notePath(saved.id))
      expect(apps.isNote(stored)).toBe(true)
      expect(stored).not.toHaveProperty('title') // previews are for the UI, never stored
      expect(await readJson(computer, apps.followPath(SPACE, FEED))).toMatchObject({ url: FEED })
      await until(async () => !!(await readJson(computer, apps.readPath(SPACE))))
      expect((await readJson(computer, apps.readPath(SPACE))).read).toEqual([FEED + 'posts/1/'])
    })
  }, 30000)

  it('lists the articles the computer saved, and marks one read (ADR-0033)', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const a = ra.makeArticle({ url: 'https://example.com/a', title: 'Sourdough', text: 'flour water' }, null, { read: false, now: '2026-10-01T00:00:00.000Z' })
      const b = ra.withTopics(ra.makeArticle({ url: 'https://example.com/b', title: 'Stars' }, null, { now: '2026-10-02T00:00:00.000Z' }), ['Space'])
      await computer.append(putJson(ra.articlePath(SPACE, a.id), a))
      await computer.append(putJson(ra.articleTextPath(SPACE, a.id), ra.articleText(a.id, 'flour water')))
      await computer.append(putJson(ra.articlePath(SPACE, b.id), b))
      await computer.update()

      await until(async () => (await phone.readerState(base, SPACE)).articles.length === 2)
      const { articles } = await phone.readerState(base, SPACE)
      expect(articles.map((x) => x.title)).toEqual(['Stars', 'Sourdough']) // newest first, no text records
      expect(articles[0].topics).toEqual(['Space'])
      expect((await phone.readerState(base, 'd'.repeat(64))).articles).toEqual([]) // another Space

      const after = await phone.markArticle(base, SPACE, a.id, true)
      expect(after.articles.find((x) => x.id === a.id).readAt).toBeTruthy()
      await until(async () => !!(await readJson(computer, ra.articlePath(SPACE, a.id)))?.readAt)
      expect((await readJson(computer, ra.articlePath(SPACE, a.id))).title).toBe('Sourdough')
      await expect(phone.markArticle(base, SPACE, '0000000000000000', true)).rejects.toThrow()
    })
  }, 30000)

  it('follows an RSS feed, keeps its read marks apart, and reads post topics (ADR-0033)', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const RSS = 'https://ana.example/feed.xml'
      const POST = 'https://ana.example/2024/newer'
      const tags = ra.makePostTopics(POST, ['Gardening'], 'ai')
      await computer.append(putJson(ra.postTopicsPath(SPACE, POST), tags))
      await computer.update()

      await phone.follow(base, SPACE, FEED)
      await phone.follow(base, SPACE, RSS)
      await phone.saveRead(base, SPACE, [POST, FEED + 'posts/1/'], { [RSS]: [POST] })
      const state = await phone.readerState(base, SPACE)
      expect(state.follows.sort()).toEqual([FEED, RSS].sort())
      expect(state.read).toEqual([FEED + 'posts/1/']) // older clients prune read.json to hyper URLs
      expect(state.webRead).toEqual({ [RSS]: [POST] })
      await until(async () => (await phone.readerState(base, SPACE)).postTopics.length === 1)
      expect((await phone.readerState(base, SPACE)).postTopics[0]).toMatchObject({ url: POST, topics: ['Gardening'] })
      await until(async () => !!(await readJson(computer, apps.webReadPath(SPACE))))
      expect((await readJson(computer, apps.webReadPath(SPACE))).read).toEqual({ [RSS]: [POST] })
      expect(await readJson(computer, apps.followPath(SPACE, RSS))).toMatchObject({ url: RSS, kind: 'web' })
    })
  }, 30000)

  it('parses the feed text the app fetched, or finds the feed a page links', () => {
    const xml = '<rss><channel><title>Ana</title><item><title>Hi</title><link>/hi</link></item></channel></rss>'
    expect(phone.parseFeed('https://ana.example/feed.xml', xml)).toMatchObject({ title: 'Ana', posts: [{ url: 'https://ana.example/hi' }] })
    const html = '<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head></html>'
    expect(phone.parseFeed('https://ana.example/', html)).toEqual({ feeds: [{ url: 'https://ana.example/feed.xml', title: '' }] })
    expect(() => phone.parseFeed('https://ana.example/', '<html></html>')).toThrow(/No RSS/)
    expect(() => phone.parseFeed('hyper://x/', xml)).toThrow()
  })

  it('updates and deletes a note, and unsubscribes', async () => {
    await withDevices(async ({ phone: base }) => {
      const first = await phone.saveNote(base, { body: 'v1' })
      const second = await phone.saveNote(base, { id: first.id, body: 'v2' })
      expect(second.createdAt).toBe(first.createdAt)
      expect((await phone.listNotes(base)).notes.map((n) => n.body)).toEqual(['v2'])

      await phone.deleteNote(base, first.id)
      expect((await phone.listNotes(base)).notes).toEqual([])

      await phone.follow(base, SPACE, FEED)
      expect((await phone.unfollow(base, SPACE, FEED)).follows).toEqual([])

      // An RSS feed the phone once kept as https://:@host/… (see webFeedUrl): it reads as the feed,
      // and unsubscribing removes that record too.
      const RSS = 'https://ana.example/feed.xml'
      const OLD = 'https://:@ana.example/feed.xml'
      await base.append(putJson(apps.followsPrefix(SPACE) + 'web-' + apps.hashUrl(OLD) + '.json', { url: OLD, addedAt: 'T', kind: 'web' }))
      await base.update()
      expect((await phone.readerState(base, SPACE)).follows).toEqual([RSS])
      expect((await phone.unfollow(base, SPACE, RSS)).follows).toEqual([])
    })
  }, 30000)

  it('sets a note’s topics without counting it as an edit, and a later edit keeps them', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const first = await phone.saveNote(base, { body: 'Beds\nby the fence' })
      const tagged = await phone.setNoteTopics(base, { id: first.id, topics: ['garden', 'Garden', ' Plans '] })
      expect(tagged.topics).toEqual(['garden', 'Plans'])
      expect(tagged.topicsBy).toBe('user')
      expect(tagged.updatedAt).toBe(first.updatedAt)
      const edited = await phone.saveNote(base, { id: first.id, body: 'Beds\nby the fence, and a pond', baseUpdatedAt: first.updatedAt })
      expect(edited.id).toBe(first.id) // not a conflict copy
      expect(edited.topics).toEqual(['garden', 'Plans'])
      await until(async () => (await readJson(computer, apps.notePath(first.id)))?.topics?.length === 2)
    })
  }, 30000)

  it('keeps both edits when two devices change the same note at once', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const first = await phone.saveNote(base, { body: 'Plan\nv1' })
      await until(async () => !!(await readJson(computer, apps.notePath(first.id))))

      // The computer saves its edit, made from v1, the way desktop's saveNote does.
      const theirs = apps.planNoteSave({ id: first.id, body: 'Plan\nfrom the computer', baseUpdatedAt: first.updatedAt }, await readJson(computer, apps.notePath(first.id)), '2099-01-01T00:00:00.000Z')
      await computer.append(putJson(apps.notePath(first.id), theirs.note))
      await computer.update()
      await until(async () => (await phone.listNotes(base)).notes.some((n) => n.body === 'Plan\nfrom the computer'))

      // The phone's edit, also made from v1, arrives later: it becomes a copy, not an overwrite.
      const mine = await phone.saveNote(base, { id: first.id, body: 'Plan\nfrom the phone', baseUpdatedAt: first.updatedAt })
      expect(mine.id).not.toBe(first.id)
      expect(mine).toMatchObject({ conflictOf: first.id, title: 'Plan (conflict copy)' })
      const bodies = (await phone.listNotes(base)).notes.map((n) => n.body).sort()
      expect(bodies).toEqual(['Plan\nfrom the computer', 'Plan (conflict copy)\nfrom the phone'])
    })
  }, 30000)

  it('points links at a note’s new title', async () => {
    await withDevices(async ({ phone: base }) => {
      const seeds = await phone.saveNote(base, { body: '# Seed order' })
      await phone.saveNote(base, { body: 'Plan\nSee [[Seed order]]' })
      const renamed = await phone.saveNote(base, { id: seeds.id, body: '# Seeds 2027', baseUpdatedAt: seeds.updatedAt })
      expect(await phone.renameNoteLinks(base, { id: renamed.id, from: 'Seed order', to: 'Seeds 2027' })).toBe(1)
      const plan = (await phone.listNotes(base)).notes.find((n) => n.title === 'Plan')
      expect(plan.body).toBe('Plan\nSee [[Seeds 2027]]')
    })
  }, 30000)
})

describe('phone Names over a shared Vault (ADR-0018)', () => {
  const DRIVE = `hyper://${'b'.repeat(64)}/`

  it('reads, resolves and shows the names the computer kept', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await computer.append(putJson(names.namePath('blog'), names.makeNameRecord({ name: 'blog', url: DRIVE, title: 'My blog' })))
      await computer.append(putJson(names.namePath('bg'), names.makeNameRecord({ name: 'bg', url: DRIVE, title: 'My blog', auto: true })))
      await computer.append(putJson(names.namePath('news'), names.makeNameRecord({ name: 'news', url: 'https://news.example.com/', title: 'News' })))
      await computer.update()
      await until(async () => (await phone.listNames(base)).names.length === 3)

      expect((await phone.listNames(base)).names.map((r) => r.name)).toEqual(['bg', 'blog', 'news'])
      expect(await phone.resolveName(base, 'blog')).toBe(DRIVE)
      expect(await phone.resolveName(base, 'Blog/')).toBe(DRIVE)
      expect(await phone.resolveName(base, 'hyper://blog/posts/1/?x=1#top')).toBe(DRIVE + 'posts/1/?x=1#top')
      expect(await phone.resolveName(base, 'news')).toBe('https://news.example.com/')
      expect(await phone.resolveName(base, 'weather')).toBe(null)
      expect(await phone.resolveName(base, DRIVE)).toBe(null)
      expect(await phone.resolveName(base, 'hyper://private/')).toBe(null)

      // The AI's name works when typed, but the address bar shows only the user's own.
      expect(await phone.resolveName(base, 'bg')).toBe(DRIVE)
      expect((await phone.namesForUrl(base, DRIVE + 'posts/1/')).approved).toMatchObject({ name: 'blog' })
      expect((await phone.namesForUrl(base, DRIVE + 'posts/1/')).named).toEqual([]) // names the drive, not this folder
      const info = await phone.namesForUrl(base, DRIVE + 'index.html', 'My blog')
      expect(info.approved).toMatchObject({ name: 'blog' })
      expect(info.named.map((r) => r.name)).toEqual(['bg', 'blog'])
      expect(info.suggested).toBe('my-blog')
      expect((await phone.matchNames(base, 'b')).map((r) => r.name)).toEqual(['bg', 'blog'])
    })
  }, 30000)

  it('names, keeps, renames and removes from the phone, and the computer sees it', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await computer.append(putJson(names.namePath('bg'), names.makeNameRecord({ name: 'bg', url: DRIVE, title: 'My blog', auto: true })))
      await computer.update()
      await until(async () => (await phone.listNames(base)).names.length === 1)
      expect((await phone.namesForUrl(base, DRIVE)).approved).toBe(null)

      // Saving the AI's name keeps it.
      const kept = await phone.setName(base, { name: 'bg', url: DRIVE + 'index.html', title: 'My blog', previous: 'bg' })
      expect(kept).not.toHaveProperty('auto')
      expect(kept.url).toBe(DRIVE)
      expect((await phone.namesForUrl(base, DRIVE)).approved).toMatchObject({ name: 'bg' })

      await phone.setName(base, { name: 'My Blog', url: DRIVE, title: 'My blog', previous: 'bg' })
      await until(async () => !(await readJson(computer, names.namePath('bg'))))
      expect(await readJson(computer, names.namePath('my-blog'))).toMatchObject({ name: 'my-blog', url: DRIVE })

      await expect(phone.setName(base, { name: 'my-blog', url: 'https://other.example/' })).rejects.toThrow(/already names/)
      await expect(phone.setName(base, { name: 'private', url: DRIVE })).rejects.toThrow(/reserved/)

      await phone.removeName(base, 'my-blog')
      await until(async () => !(await readJson(computer, names.namePath('my-blog'))))
      expect((await phone.listNames(base)).names).toEqual([])
    })
  }, 30000)

  it('lists the AI Jobs the computer runs, asks for a run, pauses and notifies (ADR-0030)', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const computerKey = b4a.toString(computer.local.key, 'hex')
      await computer.append(putJson('/.vault/devices/' + computerKey + '.json', { key: computerKey, name: 'Laptop' }))
      const job = jl.makeJob({ id: jl.newJobId(), title: 'Digest', prompt: 'Sum up Reader', schedule: 'daily 08:00', device: computerKey })
      await computer.append(putJson(jl.jobPath(job.id), job))
      const run = jl.makeRun({
        id: jl.newRunId(),
        job,
        device: computerKey,
        startedAt: new Date(),
        finishedAt: new Date(),
        status: 'ok',
        output: '# Three new posts',
        notification: { title: 'Digest', body: 'Three new posts' }
      })
      await computer.append(putJson(jl.runPath(job.id, run.id), run))
      await computer.update()

      await until(async () => (await phone.listJobs(base)).jobs.length === 1)
      const [row] = (await phone.listJobs(base)).jobs
      expect(row).toMatchObject({ id: job.id, when: 'Every day at 08:00', deviceName: 'Laptop', requested: false })
      expect(row.lastRun.id).toBe(run.id)
      expect((await phone.jobRuns(base, job.id)).map((r) => r.id)).toEqual([run.id])

      // The first look starts from the newest run; a later run notifies.
      const first = await phone.jobNotifications(base, null)
      expect(first).toMatchObject({ notify: [], since: run.finishedAt, wants: true })
      expect((await phone.jobNotifications(base, '')).notify).toEqual([
        { id: run.id, jobId: job.id, title: 'Digest', body: 'Three new posts' }
      ])

      await phone.requestJobRun(base, job.id)
      await until(async () => !!(await readJson(computer, jl.requestPath(job.id))))
      expect(jl.isRequest(await readJson(computer, jl.requestPath(job.id)))).toBe(true)
      expect((await phone.listJobs(base)).jobs[0].requested).toBe(true)

      await phone.setJobEnabled(base, job.id, false)
      await until(async () => (await readJson(computer, jl.jobPath(job.id)))?.enabled === false)

      await phone.deleteJob(base, job.id)
      await until(async () => !(await readJson(computer, jl.jobPath(job.id))))
      expect(await readJson(computer, jl.runPath(job.id, run.id))).toBe(null)
      expect(await readJson(computer, jl.requestPath(job.id))).toBe(null)
      expect((await phone.listJobs(base)).jobs).toEqual([])
    })
  }, 30000)
})

describe('phone Space-only Notes and Names over a shared Vault (ADR-0029)', () => {
  const DRIVE = `hyper://${'b'.repeat(64)}/`
  const OTHER = 'd'.repeat(64) // another Space

  it('reads the Space’s notes the computer kept, and only in that Space', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const own = apps.makeNote({ id: apps.newNoteId(), body: 'Mine' })
      const theirs = apps.makeNote({ id: apps.newNoteId(), body: 'Team plan' })
      await computer.append(putJson(apps.notePath(own.id), own))
      await computer.append(putJson(apps.notePath(theirs.id, SPACE), theirs))
      await computer.update()

      await until(async () => (await phone.listNotes(base, SPACE)).notes.length === 2)
      const list = await phone.listNotes(base, SPACE)
      expect(list.space).toBe(SPACE)
      expect(list.notes.find((n) => n.id === theirs.id).space).toBe(SPACE)
      expect(list.notes.find((n) => n.id === own.id).space).toBe(null)
      expect((await phone.listNotes(base, OTHER)).notes.map((n) => n.id)).toEqual([own.id])
      expect((await phone.listNotes(base)).notes.map((n) => n.id)).toEqual([own.id])
    })
  }, 30000)

  it('writes, moves and deletes a Space note the computer can read', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const saved = await phone.saveNote(base, { body: 'Only here', inSpace: true, space: SPACE })
      expect(saved.space).toBe(SPACE)
      await until(async () => !!(await readJson(computer, apps.notePath(saved.id, SPACE))))
      expect(await readJson(computer, apps.notePath(saved.id))).toBe(null)

      // An edit stays where the note is, even without inSpace.
      const edited = await phone.saveNote(base, { id: saved.id, body: 'Only here, edited', baseUpdatedAt: saved.updatedAt, space: SPACE })
      expect(edited.space).toBe(SPACE)

      const out = await phone.moveNote(base, { id: saved.id, inSpace: false, space: SPACE })
      expect(out.space).toBe(null)
      await until(async () => !!(await readJson(computer, apps.notePath(saved.id))))
      await until(async () => !(await readJson(computer, apps.notePath(saved.id, SPACE))))

      await phone.moveNote(base, { id: saved.id, inSpace: true, space: SPACE })
      await phone.deleteNote(base, saved.id, SPACE)
      await until(async () => !(await readJson(computer, apps.notePath(saved.id, SPACE))))
      expect((await phone.listNotes(base, SPACE)).notes).toEqual([])
      await expect(phone.moveNote(base, { id: saved.id, inSpace: true, space: SPACE })).rejects.toThrow(/No note/)
    })
  }, 30000)

  it('renames links across the user’s and the Space’s notes', async () => {
    await withDevices(async ({ phone: base }) => {
      const seeds = await phone.saveNote(base, { body: '# Seed order' })
      await phone.saveNote(base, { body: 'Team\nSee [[Seed order]]', inSpace: true, space: SPACE })
      const renamed = await phone.saveNote(base, { id: seeds.id, body: '# Seeds 2027', baseUpdatedAt: seeds.updatedAt })
      expect(await phone.renameNoteLinks(base, { id: renamed.id, from: 'Seed order', to: 'Seeds 2027', space: SPACE })).toBe(1)
      const team = (await phone.listNotes(base, SPACE)).notes.find((n) => n.title === 'Team')
      expect(team).toMatchObject({ body: 'Team\nSee [[Seeds 2027]]', space: SPACE })
    })
  }, 30000)

  it('resolves a Space’s names in that Space only, the user’s own first', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await computer.append(putJson(names.namePath('wiki', SPACE), names.makeNameRecord({ name: 'wiki', url: DRIVE, title: 'Team wiki' })))
      await computer.append(putJson(names.namePath('home', SPACE), names.makeNameRecord({ name: 'home', url: 'https://team.example/', title: 'Team' })))
      await computer.append(putJson(names.namePath('home'), names.makeNameRecord({ name: 'home', url: 'https://me.example/', title: 'Me' })))
      await computer.update()
      await until(async () => (await phone.listNames(base, SPACE)).names.length === 3)

      expect(await phone.resolveName(base, 'wiki', SPACE)).toBe(DRIVE)
      expect(await phone.resolveName(base, 'wiki', OTHER)).toBe(null)
      expect(await phone.resolveName(base, 'wiki')).toBe(null)
      expect(await phone.resolveName(base, 'home', SPACE)).toBe('https://me.example/')

      const listed = (await phone.listNames(base, SPACE)).names
      expect(listed.find((r) => r.name === 'home' && r.space === SPACE).hidden).toBe(true)
      expect((await phone.matchNames(base, 'home', 5, SPACE)).map((r) => r.url)).toEqual(['https://me.example/'])
      expect((await phone.namesForUrl(base, DRIVE, '', SPACE)).approved).toMatchObject({ name: 'wiki', space: SPACE })
      expect((await phone.namesForUrl(base, DRIVE, '', OTHER)).approved).toBe(null)
    })
  }, 30000)

  it('names in the Space, moves a name out, and removes it', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const rec = await phone.setName(base, { name: 'Wiki', url: DRIVE, title: 'Team wiki', inSpace: true, space: SPACE })
      expect(rec).toMatchObject({ name: 'wiki', space: SPACE })
      await until(async () => !!(await readJson(computer, names.namePath('wiki', SPACE))))
      expect(await readJson(computer, names.namePath('wiki'))).toBe(null)

      // Out to the user's own names, keeping the word.
      await phone.setName(base, { name: 'wiki', url: DRIVE, title: 'Team wiki', previous: 'wiki', previousInSpace: true, space: SPACE })
      await until(async () => !(await readJson(computer, names.namePath('wiki', SPACE))))
      expect(await readJson(computer, names.namePath('wiki'))).toMatchObject({ url: DRIVE })

      await phone.setName(base, { name: 'docs', url: DRIVE, inSpace: true, space: SPACE })
      await phone.removeName(base, 'docs', { inSpace: true, space: SPACE })
      await until(async () => !(await readJson(computer, names.namePath('docs', SPACE))))
      await expect(phone.setName(base, { name: 'x', url: DRIVE, inSpace: true })).rejects.toThrow(/isn’t ready/)
    })
  }, 30000)
})

// A shared Space (ADR-0029): its feeds, Notes and Names are in its Space Library, another Autobase
// the computer owns. The phone opens it by key and reaches it through useSpaceLibraries, as
// backend.mjs does with lib/space-library.mjs libraryFor.
describe('phone in a shared Space (ADR-0029)', () => {
  const SPACE = 'e'.repeat(64)

  async function withLibrary ({ storeA, storeB }, { editor }, fn) {
    const owner = new Autobase(storeA.namespace('library'), null, { open, apply, ...AUTOBASE_OPTS })
    await owner.ready()
    const lib = new Autobase(storeB.namespace('library'), owner.key, { open, apply, ...AUTOBASE_OPTS })
    await lib.ready()
    if (editor) {
      await owner.append({ addWriter: b4a.toString(lib.local.key, 'hex') })
      await owner.update()
      await until(async () => { await lib.update(); return lib.writable })
    }
    phone.useSpaceLibraries(async (space) => (space === SPACE ? { base: lib } : null))
    try {
      return await fn({ owner, lib })
    } finally {
      phone.useSpaceLibraries(null)
      await lib.close(); await owner.close()
    }
  }

  it('reads the Space’s feeds, notes and names from its Library, not the Vault', async () => {
    await withDevices(async (devices) => {
      const base = devices.phone
      await withLibrary(devices, { editor: false }, async ({ owner, lib }) => {
        const note = apps.makeNote({ id: apps.newNoteId(), body: 'Team plan' })
        await owner.append(putJson('/notes/' + note.id + '.json', note))
        await owner.append(putJson('/reader/follows/' + KEY + '.json', apps.followRecord(FEED)))
        await owner.append(putJson('/names/wiki.json', names.makeNameRecord({ name: 'wiki', url: FEED, title: 'Wiki' })))
        await owner.update()
        await until(async () => (await phone.listNotes(base, SPACE)).notes.length === 1)

        const listed = await phone.listNotes(base, SPACE)
        expect(listed).toMatchObject({ shared: true, canWriteSpace: false })
        expect(listed.notes[0]).toMatchObject({ id: note.id, space: SPACE })
        expect(await phone.readerState(base, SPACE)).toMatchObject({ follows: [FEED], shared: true, canFollow: false })
        expect(await phone.resolveName(base, 'wiki', SPACE)).toBe(FEED)

        // Someone who can only view the Space can't change it, but keeps their own notes.
        await expect(phone.saveNote(base, { body: 'mine', inSpace: true, space: SPACE })).rejects.toThrow(/can view this Space/)
        await expect(phone.follow(base, SPACE, `hyper://${'b'.repeat(64)}/`)).rejects.toThrow(/can view this Space/)
        const own = await phone.saveNote(base, { body: 'Just mine', space: SPACE })
        expect(own.space).toBe(null)
        expect(await readJson(lib, '/notes/' + own.id + '.json')).toBe(null)
      })
    })
  }, 30000)

  it('writes a Space note, feed and name into the Library when this person can edit', async () => {
    await withDevices(async (devices) => {
      const base = devices.phone
      await withLibrary(devices, { editor: true }, async ({ owner }) => {
        const note = await phone.saveNote(base, { body: 'Agenda', inSpace: true, space: SPACE })
        expect(note.space).toBe(SPACE)
        await phone.follow(base, SPACE, FEED)
        await phone.setName(base, { name: 'agenda', url: FEED, inSpace: true, space: SPACE })

        await until(async () => !!(await readJson(owner, '/notes/' + note.id + '.json')))
        await until(async () => !!(await readJson(owner, '/names/agenda.json')))
        expect(await readJson(owner, '/reader/follows/' + KEY + '.json')).toMatchObject({ url: FEED })
        // Nothing of the Space's went to the Vault.
        expect(await readJson(devices.computer, apps.notePath(note.id, SPACE))).toBe(null)
        expect(await readJson(devices.computer, apps.followPath(SPACE, FEED))).toBe(null)

        // Moving it out makes it the user's own again, in the Vault.
        await phone.moveNote(base, { id: note.id, inSpace: false, space: SPACE })
        await until(async () => !(await readJson(owner, '/notes/' + note.id + '.json')))
        await until(async () => !!(await readJson(devices.computer, apps.notePath(note.id))))
      })
    })
  }, 30000)
})

describe('phone asks a computer to update and restart', () => {
  it('writes a request the computer accepts, and shows the computer’s progress', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const computerKey = b4a.toString(computer.local.key, 'hex')
      const phoneKey = b4a.toString(base.local.key, 'hex')
      await computer.append(putJson(`/.vault/devices/${computerKey}.json`, { key: computerKey, name: 'MacBook', platform: 'desktop', version: '1.30.0' }))
      await computer.append(putJson(`/.vault/devices/${phoneKey}.json`, { key: phoneKey, name: 'Pixel', platform: 'mobile', version: '1.31.0' }))
      await computer.update()

      await until(async () => (await phone.deviceUpdates(base, '1.31.0')).desktops.length === 1)
      const [row] = (await phone.deviceUpdates(base, '1.31.0')).desktops
      expect(row).toMatchObject({ key: computerKey, name: 'MacBook', version: '1.30.0', behind: true, busy: false, message: '' })

      await phone.requestDeviceUpdate(base, { device: computerKey, version: '1.31.0' })
      expect((await phone.deviceUpdates(base, '1.31.0')).desktops[0]).toMatchObject({ busy: true, message: expect.stringMatching(/Asked to update/) })

      // The computer sees a request it should act on (desktop bg/remote-update.js judgeRequest).
      await until(async () => !!(await readJson(computer, du.requestPath(computerKey))))
      const req = await readJson(computer, du.requestPath(computerKey))
      const devices = [{ key: computerKey }, { key: phoneKey }]
      expect(du.judgeRequest(req, { ownKey: computerKey, devices })).toEqual({ ok: true })

      // It takes the request and reports its download.
      await computer.append({ op: 'del', path: du.requestPath(computerKey) })
      await computer.append(putJson(du.statusPath(computerKey), du.makeStatus({ device: computerKey, state: 'downloading', version: '1.31.0', request: req })))
      await computer.update()
      await until(async () => (await phone.deviceUpdates(base, '1.31.0')).desktops[0].state === 'downloading')
      expect((await phone.deviceUpdates(base, '1.31.0')).desktops[0]).toMatchObject({ busy: true, message: 'Downloading 1.31.0…' })
    })
  }, 30000)

  it('refuses a device that isn’t linked', async () => {
    await withDevices(async ({ phone: base }) => {
      await expect(phone.requestDeviceUpdate(base, { device: 'e'.repeat(64), version: '1.31.0' })).rejects.toThrow(/isn’t linked/)
    })
  }, 30000)
})

describe('phone makes a Persona (ADR-0031 amendment)', () => {
  it('writes a Persona the computer can log in with, and the first one is the default', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      expect(phone.vaultWritable(base)).toBe(true)
      const made = await phone.savePersona(base, { id: 'abcd1234abcd1234', label: ' Me ', profileUrl: `hyper://${KEY}/`, email: 'Ada@Example.org' })
      expect(made).toEqual({ id: 'abcd1234abcd1234', label: 'Me', profileUrl: `hyper://${KEY}/` })

      await until(async () => !!(await readJson(computer, '/.vault/personas/abcd1234abcd1234.json')))
      const rec = await readJson(computer, '/.vault/personas/abcd1234abcd1234.json')
      // The phone made the drive, so it is the creator: profileState calls the Persona usable.
      expect(rec).toMatchObject({ type: 'nomad/persona', label: 'Me', profileUrl: `hyper://${KEY}/`, creator: KEY })
      expect(rec.email).toMatch(/^ada@example\.org$/i)
      await until(async () => (await readJson(computer, '/.vault/persona-default.json'))?.personaId === 'abcd1234abcd1234')

      // A second Persona leaves the default alone.
      const other = 'b'.repeat(64)
      await phone.savePersona(base, { id: 'ffff0000ffff0000', label: 'Work', profileUrl: `hyper://${other}/` })
      await until(async () => !!(await readJson(computer, '/.vault/personas/ffff0000ffff0000.json')))
      expect((await readJson(computer, '/.vault/persona-default.json')).personaId).toBe('abcd1234abcd1234')
      expect((await readJson(computer, '/.vault/personas/ffff0000ffff0000.json')).creator).toBe(other)
    })
  }, 30000)

  it('edits and deletes a Persona, and asks to write its drive', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      const id = 'abcd1234abcd1234'
      await computer.append(putJson('/.vault/personas/' + id + '.json', { type: 'nomad/persona', id, label: 'Me', profileUrl: `hyper://${KEY}/`, creator: KEY, createdAt: 'x', updatedAt: 'x' }))
      await computer.append(putJson('/.vault/persona-default.json', { type: 'nomad/persona-default', personaId: id }))
      await computer.update()
      await until(async () => !!(await readJson(base, '/.vault/personas/' + id + '.json')))

      await phone.updatePersona(base, id, { label: 'Home', email: 'me@example.org' })
      await until(async () => (await readJson(computer, '/.vault/personas/' + id + '.json'))?.label === 'Home')
      expect((await readJson(computer, '/.vault/personas/' + id + '.json')).email).toBe('me@example.org')

      const writerKey = '1'.repeat(64)
      const ask = await phone.askToWritePersona(base, { drive: KEY, writerKey })
      expect(ask.device).toBe(b4a.toString(base.local.key, 'hex'))
      await until(async () => !!(await readJson(computer, `/.vault/persona-writers/${KEY}/${writerKey}.json`)))
      const state = await phone.personaWriterState(base)
      expect(state.asks).toHaveLength(1)
      expect(state.device).toBe(ask.device)

      await phone.removePersona(base, id)
      await until(async () => !(await readJson(computer, '/.vault/personas/' + id + '.json')))
      expect((await readJson(computer, '/.vault/persona-default.json')).personaId).toBe(null)
      await until(async () => !(await readJson(computer, `/.vault/persona-writers/${KEY}/${writerKey}.json`)))
    })
  }, 30000)
})

// The calendar (ADR-0042, mobile/backend/lib/calendar.mjs): the phone reads and writes the records
// desktop's nomad://calendar keeps, and keeps a feed's copy from the file its UI fetched.
describe('phone calendar', () => {
  // A feed's copy keeps anything that repeats or ends within the last 30 days, and the agenda
  // looks from now on, so the feed's event sits relative to today — a fixed date stops passing
  // once it is more than 30 days old.
  const day = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
  const ICS = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:inset', 'SUMMARY:Inset day', `DTSTART;VALUE=DATE:${day(2).replace(/-/g, '')}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')

  it('lists what the computer added, adds its own, and keeps a fetched feed', async () => {
    const calendar = await import('../../mobile/backend/lib/calendar.mjs')
    const cal = await import('../../shared/calendar.mjs')
    await withDevices(async ({ computer, phone: base }) => {
      // The repeat stops after 3 times: a weekly one that goes on forever sooner or
      // later lands on one of the three days the agenda window below covers, and
      // breaks the feed's assertion.
      const bins = cal.makeEvent({ id: 'bins', title: 'Bins', start: '2026-11-10T18:00', repeat: { freq: 'weekly', count: 3 } })
      await computer.append(putJson(cal.calendarPrefix('events') + 'bins.json', bins))
      await computer.update()
      await until(async () => (await calendar.listCalendar(base, null, { from: '2026-11-01', to: '2026-12-01' })).events.length === 1)
      const list = await calendar.listCalendar(base, null, { from: '2026-11-01', to: '2026-12-01' })
      expect(list.occurrences.map((o) => o.start)).toEqual(['2026-11-10T18:00', '2026-11-17T18:00', '2026-11-24T18:00'])

      const dentist = await calendar.saveEvent(base, SPACE, { title: 'Dentist', start: '2026-11-12T09:30' })
      expect(dentist.space).toBe(null) // not asked to be the Space's
      await until(async () => !!(await readJson(computer, cal.calendarPrefix('events') + dentist.id + '.json')))

      const feed = await calendar.saveFeed(base, SPACE, { url: 'webcal://school.example/cal.ics', inSpace: true })
      expect(feed).toMatchObject({ url: 'https://school.example/cal.ics', space: SPACE }) // a Space not shared keeps it in the Vault
      expect((await calendar.listCalendar(base, SPACE)).feeds[0].due).toBe(true)
      expect(await calendar.feedFetched(base, SPACE, { id: feed.id, text: ICS })).toMatchObject({ count: 1, error: '' })
      const after = await calendar.listCalendar(base, SPACE, { from: day(1), to: day(3) })
      expect(after.feeds[0]).toMatchObject({ due: false, count: 1 })
      expect(after.occurrences.map((o) => o.title)).toEqual(['Inset day'])
      // A failed fetch keeps the last copy.
      await calendar.feedFetched(base, SPACE, { id: feed.id, error: 'The feed answered 500' })
      expect((await calendar.listCalendar(base, SPACE, { from: day(1), to: day(3) })).occurrences).toHaveLength(1)

      expect(await calendar.deleteEvent(base, SPACE, dentist.id)).toBe(true)
      expect(await calendar.deleteFeed(base, SPACE, feed.id)).toBe(true)
      expect((await calendar.listCalendar(base, SPACE)).feeds).toEqual([])
    })
  }, 30000)

  it('adds a household event to a shared Space’s Library, saying who added it', async () => {
    const calendar = await import('../../mobile/backend/lib/calendar.mjs')
    const sl = await import('../../shared/space-library.mjs')
    const SHARED = 'e'.repeat(64)
    const memberId = '1'.repeat(32)
    await withDevices(async (devices) => {
      const owner = new Autobase(devices.storeA.namespace('library'), null, { open, apply, ...AUTOBASE_OPTS })
      await owner.ready()
      const lib = new Autobase(devices.storeB.namespace('library'), owner.key, { open, apply, ...AUTOBASE_OPTS })
      await lib.ready()
      await owner.append({ addWriter: b4a.toString(lib.local.key, 'hex') })
      await owner.append(putJson(sl.memberPath(memberId), sl.makeMember({ memberId, name: 'Sam', role: 'editor' })))
      await owner.update()
      await until(async () => { await lib.update(); return lib.writable })
      phone.useSpaceLibraries(async (space) => (space === SHARED ? { base: lib, memberId } : null))
      try {
        const ev = await calendar.saveEvent(devices.phone, SHARED, { title: 'Early pickup', start: '2026-11-20', allDay: true, inSpace: true })
        expect(ev).toMatchObject({ space: SHARED, by: 'Sam' })
        await until(async () => !!(await readJson(owner, '/calendar/events/' + ev.id + '.json')))
        const list = await calendar.listCalendar(devices.phone, SHARED, { from: '2026-11-20', to: '2026-11-21' })
        expect(list).toMatchObject({ shared: true, canWriteSpace: true })
        expect(list.occurrences[0]).toMatchObject({ title: 'Early pickup', by: 'Sam' })
      } finally {
        phone.useSpaceLibraries(null)
        await lib.close(); await owner.close()
      }
    })
  }, 30000)
})

// Assets (ADR-0044, mobile/backend/lib/assets.mjs): a phone adds a file to a shared Space's Library
// as blobs in its own blob core, and the computer reads it back over replication. A Space that isn't
// shared keeps its Assets in the Vault. The family album's photos (ADR-0043) move to Assets paths.
describe('phone Assets', () => {
  async function setup ({ storeA, storeB }, memberId) {
    const sl = await import('../../shared/space-library.mjs')
    const { createBlobStore, createContentReader } = await import('../../shared/fs-core.mjs')
    const Hyperblobs = await loadAppDep('hyperblobs')
    const owner = new Autobase(storeA.namespace('library'), null, { open, apply, ...AUTOBASE_OPTS })
    await owner.ready()
    const libBase = new Autobase(storeB.namespace('library'), owner.key, { open, apply, ...AUTOBASE_OPTS })
    await libBase.ready()
    await owner.append({ addWriter: b4a.toString(libBase.local.key, 'hex') })
    await owner.append(putJson(sl.memberPath(memberId), sl.makeMember({ memberId, name: 'Sam', role: 'editor' })))
    await owner.update()
    await until(async () => { await libBase.update(); return libBase.writable })
    const blobStore = createBlobStore({ Hyperblobs, b4a })
    const content = createContentReader({ Hyperblobs, b4a })
    const core = new Hyperblobs(storeB.namespace('assets-test').get({ name: 'blobs' }))
    const blobs = {
      putBlobFor: (_base, buf) => blobStore.putBlob(core, buf),
      putBlobFromFor: (_base, chunks) => blobStore.putBlobFrom(core, chunks),
      readFileOf: async (base, p, range) => { const n = await base.view.get(p); return n ? content.readContent(n.value, { store: storeB, range }) : null },
      fileSizeOf: async (base, p) => { const n = await base.view.get(p); return n ? content.contentLength(n.value) : -1 },
    }
    const close = async () => { await core.close?.(); await libBase.close(); await owner.close() }
    return { owner, libBase, blobs, content, close }
  }

  it('adds a file the computer can read, and only its adder or the owner removes it', async () => {
    const { createAssets } = await import('../../mobile/backend/lib/assets.mjs')
    const as = await import('../../shared/assets.mjs')
    const SHARED = 'e'.repeat(64)
    const memberId = '2'.repeat(32)
    await withDevices(async (devices) => {
      const { owner, libBase, blobs, content, close } = await setup(devices, memberId)
      const assets = createAssets({ libraryOf: async (space) => (space === SHARED ? { base: libBase, memberId, role: 'editor' } : null), blobs })
      try {
        expect(await assets.list(SPACE)).toMatchObject({ shared: false, canAdd: false, assets: [] })
        const jpeg = Buffer.alloc(5000, 7)
        const thumb = Buffer.alloc(300, 3)
        const added = await assets.add(SHARED, { data: jpeg.toString('base64'), thumb: thumb.toString('base64'), name: 'Pumpkins.jpg', mime: 'image/jpeg', width: 2560, height: 1920, takenAt: '2026-10-31T16:20:00Z' })
        expect(added).toMatchObject({ by: 'Sam', memberId, bytes: 5000, kind: 'image', thumb: true, canDelete: true })
        const listed = await assets.list(SHARED)
        expect(listed).toMatchObject({ shared: true, canAdd: true })
        expect(listed.assets.map((a) => a.id)).toEqual([added.id])
        expect(await assets.read(SHARED, added.id, { thumb: true })).toBe(thumb.toString('base64'))

        // The computer sees the record and fetches the bytes from the phone's blob core.
        const p = as.pathsOf(as.LIB_ASSETS)
        await until(async () => !!(await readJson(owner, p.item(added.id))))
        const node = await owner.view.get(p.file(added.id))
        const bytes = await content.readContent(node.value, { store: devices.storeA })
        expect(Buffer.compare(Buffer.from(bytes), jpeg)).toBe(0)

        // A PDF from the file picker, kept as it is.
        const pdf = await assets.add(SHARED, { data: Buffer.from('%PDF-1.4 x').toString('base64'), name: 'Field trip form.pdf', mime: '' })
        expect(pdf).toMatchObject({ kind: 'pdf', mime: 'application/pdf' })
        expect(pdf.thumb).toBeUndefined()
        // Its first page, drawn when it is first opened, goes in once; one that's there stays.
        const page = Buffer.from('PAGE ONE')
        const withThumb = await assets.setThumb(SHARED, pdf.id, page.toString('base64'))
        expect(withThumb).toMatchObject({ id: pdf.id, thumb: true, updatedAt: pdf.updatedAt })
        expect(await assets.read(SHARED, pdf.id, { thumb: true })).toBe(page.toString('base64'))
        expect(await assets.setThumb(SHARED, pdf.id, Buffer.from('AGAIN').toString('base64'))).toBe(null)
        expect(await assets.read(SHARED, pdf.id, { thumb: true })).toBe(page.toString('base64'))
        await expect(assets.setThumb(SHARED, pdf.id, '')).rejects.toThrow(/empty/)

        // Someone else's file: an editor can't remove it.
        const other = as.makeAsset({ id: as.newAssetId(), name: 'Notes.md', by: 'Ilya', memberId: '3'.repeat(32), bytes: 10 })
        await owner.append(putJson(p.item(other.id), other))
        await owner.update()
        await until(async () => (await assets.list(SHARED)).assets.length === 3)
        await expect(assets.remove(SHARED, other.id)).rejects.toThrow(/Only the person/)
        const renamed = await assets.update(SHARED, { id: added.id, name: 'Pumpkin patch.jpg', caption: 'Pumpkins' })
        expect(renamed).toMatchObject({ name: 'Pumpkin patch.jpg', caption: 'Pumpkins', bytes: 5000, mime: 'image/jpeg' })
        expect(await assets.remove(SHARED, added.id)).toBe(true)
        expect((await assets.list(SHARED)).assets.map((a) => a.id).sort()).toEqual([other.id, pdf.id].sort())
        await expect(assets.add(SHARED, { data: '', name: 'x.txt' })).rejects.toThrow(/empty/)
      } finally {
        await close()
      }
    })
  }, 30000)

  it('moves the family album’s photos to Assets paths, keeping their bytes', async () => {
    const { createAssets } = await import('../../mobile/backend/lib/assets.mjs')
    const as = await import('../../shared/assets.mjs')
    const SHARED = 'e'.repeat(64)
    const memberId = '2'.repeat(32)
    await withDevices(async (devices) => {
      const { owner, libBase, blobs, close } = await setup(devices, memberId)
      const assets = createAssets({ libraryOf: async (space) => (space === SHARED ? { base: libBase, memberId, role: 'editor' } : null), blobs })
      try {
        // An album photo as ADR-0043 wrote it.
        const id = 'pmhc2k1a0-abc123'
        const old = as.legacyPaths(id)
        const photo = { type: 'nomad/photo', id, addedAt: '2026-10-31T17:00:00.000Z', takenAt: '2026-10-31T16:20:00.000Z', width: 2560, height: 1920, bytes: 4, by: 'Ilya', memberId: '3'.repeat(32), updatedAt: '2026-10-31T17:00:00.000Z', caption: 'Costumes' }
        const inline = (path, buf) => ({ op: 'put', path, metadata: makeMetadata({ mtime: 1, ctime: 1 }), value: buf.toString('base64') })
        await owner.append(putJson(old.item, photo))
        await owner.append(inline(old.file, Buffer.from('JPEG')))
        await owner.append(inline(old.thumb, Buffer.from('TH')))
        await owner.update()
        await until(async () => { await libBase.update(); return !!(await libBase.view.get(old.item)) })

        const listed = await assets.list(SHARED)
        expect(listed.assets).toHaveLength(1)
        expect(listed.assets[0]).toMatchObject({ id, name: 'Photo 2026-10-31.jpg', kind: 'image', caption: 'Costumes', by: 'Ilya', thumb: true, addedAt: photo.addedAt, canDelete: false })
        expect(await assets.read(SHARED, id)).toBe(Buffer.from('JPEG').toString('base64'))
        expect(await assets.read(SHARED, id, { thumb: true })).toBe(Buffer.from('TH').toString('base64'))

        // The computer sees the move: the new paths, and the old ones gone.
        const p = as.pathsOf(as.LIB_ASSETS)
        await until(async () => !!(await readJson(owner, p.item(id))) && !(await owner.view.get(old.item)))
        expect(await owner.view.get(old.file)).toBeNull()
        expect(await owner.view.get(p.thumb(id))).toBeTruthy()
        expect((await assets.list(SHARED)).assets.map((a) => a.id)).toEqual([id])
      } finally {
        await close()
      }
    })
  }, 30000)

  it('lists and opens what the computer added to a Space that isn’t shared', async () => {
    const { createAssets } = await import('../../mobile/backend/lib/assets.mjs')
    const as = await import('../../shared/assets.mjs')
    const { createBlobStore, createContentReader } = await import('../../shared/fs-core.mjs')
    const Hyperblobs = await loadAppDep('hyperblobs')
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-cache-'))
    await withDevices(async ({ computer, phone: base, storeA, storeB }) => {
      // The computer's own blob core, as desktop's assets.ts writes a file and its thumbnail.
      const blobStore = createBlobStore({ Hyperblobs, b4a })
      const content = createContentReader({ Hyperblobs, b4a })
      const core = new Hyperblobs(storeA.namespace(b4a.toString(computer.local.key, 'hex')).get({ name: 'blobs' }))
      const blobOp = async (p, buf) => ({ op: 'put', path: p, metadata: makeMetadata({ mtime: 1, ctime: 1 }), blob: await blobStore.putBlob(core, buf) })
      const blobs = {
        readFileOf: async (b, p, range) => { const n = await b.view.get(p); return n && n.value ? content.readContent(n.value, { store: storeB, range }) : null },
        streamFileOf: async (b, p, start, end) => { const n = await b.view.get(p); return n && n.value ? content.openContentStream(n.value, { store: storeB, start, end }) : null },
        fileSizeOf: async (b, p) => { const n = await b.view.get(p); return n && n.value ? content.contentLength(n.value) : -1 },
      }
      const { createAssetStreams } = await import('../../mobile/backend/lib/asset-stream.mjs')
      const streams = createAssetStreams({ http, randomToken: () => crypto.randomBytes(24).toString('hex') })
      const assets = createAssets({ libraryOf: async () => null, vaultOf: () => base, blobs, fs, roots: ['file://' + cache + '/'], streams })
      try {
        const video = Buffer.alloc(2 * as.CHUNK_BYTES)
        for (let i = 0; i < video.length; i += 991) video[i] = i & 255
        const thumb = Buffer.alloc(400, 9)
        const id = as.newAssetId()
        const p = as.pathsOf(as.vaultRoot(SPACE))
        await computer.append(await blobOp(p.file(id), video))
        await computer.append(await blobOp(p.thumb(id), thumb))
        await computer.append(putJson(p.item(id), as.makeAsset({ id, name: 'Halloween.mp4', mime: 'video/mp4', bytes: video.length, duration: 20, thumb: true, by: '' })))
        await computer.update()

        // Once the computer's writes have reached the phone, one list shows the file: the phone
        // catches its Vault up first and doesn't wait for the view to move on by itself.
        const theirs = storeB.get({ key: computer.local.key })
        await theirs.ready()
        await until(async () => theirs.length >= computer.local.length)
        const listed = await assets.list(SPACE)
        expect(listed).toMatchObject({ shared: false, canAdd: true })
        expect(listed.assets.map((a) => [a.id, a.kind, a.bytes])).toEqual([[id, 'video', video.length]])

        expect(await assets.read(SPACE, id, { thumb: true })).toBe(thumb.toString('base64'))

        // The video plays while it arrives: a range near its end comes from the computer as it's
        // asked for, before the phone has the rest.
        const played = await assets.stream(SPACE, id)
        expect(played).toMatchObject({ size: video.length, mime: 'video/mp4' })
        const start = video.length - 5000
        const res = await fetch(played.url, { headers: { range: `bytes=${start}-` } })
        expect(res.status).toBe(206)
        expect(Buffer.compare(Buffer.from(await res.arrayBuffer()), video.subarray(start))).toBe(0)
        assets.endStream(played.token)
        expect((await fetch(played.url)).status).toBe(404)
        expect(await assets.stream(SPACE, as.newAssetId())).toBe(null)

        const to = 'file://' + encodeURI(path.join(cache, 'assets', id, 'Halloween.mp4'))
        let r = await assets.readTo(SPACE, id, { to, wait: 2000 })
        for (let n = 0; r && !r.done && n < 20; n++) r = await assets.readTo(SPACE, id, { to, wait: 2000 })
        expect(r).toEqual({ size: video.length, written: video.length, done: true })
        expect(Buffer.compare(fs.readFileSync(path.join(cache, 'assets', id, 'Halloween.mp4')), video)).toBe(0)
      } finally {
        streams.close()
        await core.close?.()
        fs.rmSync(cache, { recursive: true, force: true })
      }
    })
  }, 30000)

  it('adds a big file from a path in the app’s cache, and writes one back there in pieces', async () => {
    const { createAssets } = await import('../../mobile/backend/lib/assets.mjs')
    const as = await import('../../shared/assets.mjs')
    const SHARED = 'e'.repeat(64)
    const memberId = '2'.repeat(32)
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-cache-'))
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-elsewhere-'))
    await withDevices(async (devices) => {
      const { owner, blobs, content, close, libBase } = await setup(devices, memberId)
      const assets = createAssets({ libraryOf: async (space) => (space === SHARED ? { base: libBase, memberId, role: 'editor' } : null), blobs, fs, roots: ['file://' + cache + '/'] })
      try {
        // More than one CHUNK_BYTES, so both ways go in pieces.
        const movie = Buffer.alloc(as.CHUNK_BYTES + 12345)
        for (let i = 0; i < movie.length; i += 997) movie[i] = i & 255
        const picked = path.join(cache, 'ImagePicker', 'clip one.mp4')
        fs.mkdirSync(path.dirname(picked), { recursive: true })
        fs.writeFileSync(picked, movie)
        const added = await assets.add(SHARED, { path: 'file://' + encodeURI(picked), name: 'clip one.mp4', mime: 'video/mp4', duration: 12.5 })
        expect(added).toMatchObject({ kind: 'video', bytes: movie.length, duration: 12.5 })

        // The computer reads the same bytes.
        const p = as.pathsOf(as.LIB_ASSETS)
        await until(async () => !!(await readJson(owner, p.item(added.id))))
        const node = await owner.view.get(p.file(added.id))
        expect(Buffer.compare(Buffer.from(await content.readContent(node.value, { store: devices.storeA })), movie)).toBe(0)

        // Back into the cache for the player, whole, with nothing left half-written.
        const to = path.join(cache, 'assets', added.id, 'clip one.mp4')
        expect(await assets.readTo(SHARED, added.id, { to: 'file://' + encodeURI(to) })).toEqual({ size: movie.length, written: movie.length, done: true })
        expect(Buffer.compare(fs.readFileSync(to), movie)).toBe(0)
        expect(fs.existsSync(to + '.part')).toBe(false)
        // Already there: nothing is read again.
        expect(await assets.readTo(SHARED, added.id, { to: 'file://' + encodeURI(to), wait: 0 })).toEqual({ size: movie.length, written: movie.length, done: true })

        // A slow copy (a file still coming from another Device) outlasts one call: the app asks
        // again, each call joins the copy going on and says how far it got, until it's done.
        let reads = 0
        const slow = createAssets({
          libraryOf: async (space) => (space === SHARED ? { base: libBase, memberId, role: 'editor' } : null),
          blobs: { ...blobs, readFileOf: async (...args) => { reads++; await new Promise((resolve) => setTimeout(resolve, 150)); return blobs.readFileOf(...args) } },
          fs,
          roots: ['file://' + cache + '/']
        })
        const to2 = 'file://' + encodeURI(path.join(cache, 'assets', added.id, 'again.mp4'))
        const first = await slow.readTo(SHARED, added.id, { to: to2, wait: 10 })
        expect(first).toMatchObject({ size: movie.length, done: false })
        const seen = [first.written]
        for (let r = first; !r.done; seen.push(r.written)) r = await slow.readTo(SHARED, added.id, { to: to2, wait: 100 })
        expect(seen.every((n, i) => i === 0 || n >= seen[i - 1])).toBe(true)
        expect(reads).toBe(2) // one copy, two pieces, however many calls asked
        expect(Buffer.compare(fs.readFileSync(path.join(cache, 'assets', added.id, 'again.mp4')), movie)).toBe(0)
        // A whole movie is never one message.
        const big = Buffer.alloc(as.MAX_DATA_URL_BYTES + 1)
        const huge = await assets.add(SHARED, { path: (fs.writeFileSync(path.join(cache, 'big.bin'), big), 'file://' + path.join(cache, 'big.bin')), name: 'big.bin' })
        await expect(assets.read(SHARED, huge.id)).rejects.toThrow(/too big to read at once/)

        // Only the app's own folders.
        fs.writeFileSync(path.join(elsewhere, 'secret.txt'), 'no')
        await expect(assets.add(SHARED, { path: 'file://' + path.join(elsewhere, 'secret.txt'), name: 'secret.txt' })).rejects.toThrow(/own folders/)
        await expect(assets.add(SHARED, { path: 'file://' + cache + '/../' + path.basename(elsewhere) + '/secret.txt', name: 'secret.txt' })).rejects.toThrow(/own folders/)
        await expect(assets.readTo(SHARED, added.id, { to: 'file://' + path.join(elsewhere, 'out.mp4') })).rejects.toThrow(/own folders/)
        expect(fs.existsSync(path.join(elsewhere, 'out.mp4'))).toBe(false)
        // Too big for Assets, refused before anything is written.
        const tooBig = path.join(cache, 'too-big.bin')
        fs.writeFileSync(tooBig, '')
        fs.truncateSync(tooBig, as.MAX_BYTES + 1)
        await expect(assets.add(SHARED, { path: 'file://' + tooBig, name: 'too-big.bin' })).rejects.toThrow(/too big/)
      } finally {
        await close()
        fs.rmSync(cache, { recursive: true, force: true })
        fs.rmSync(elsewhere, { recursive: true, force: true })
      }
    })
  }, 60000)

  it('keeps a Space’s files in the Vault until it is shared', async () => {
    const { createAssets } = await import('../../mobile/backend/lib/assets.mjs')
    const as = await import('../../shared/assets.mjs')
    await withDevices(async (devices) => {
      const { blobs, close } = await setup(devices, '2'.repeat(32))
      const assets = createAssets({ libraryOf: async () => null, vaultOf: () => devices.phone, blobs })
      try {
        expect(await assets.list(SPACE)).toMatchObject({ shared: false, canAdd: true, assets: [] })
        const md = await assets.add(SPACE, { data: Buffer.from('# Packing\n- socks').toString('base64'), name: 'Packing.md', mime: 'text/plain' })
        expect(md).toMatchObject({ kind: 'markdown', mime: 'text/markdown', by: '', memberId: null, canDelete: true })
        const p = as.pathsOf(as.vaultRoot(SPACE))
        await until(async () => !!(await readJson(devices.computer, p.item(md.id))))
        expect(p.item(md.id).startsWith('/.vault/')).toBe(true)
        expect((await assets.list(SPACE)).assets[0]).toMatchObject({ id: md.id, canDelete: true })
        expect(Buffer.from(await assets.read(SPACE, md.id), 'base64').toString()).toBe('# Packing\n- socks')
        // A song's cover comes out of its own tags, for the app to scale.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covers-'))
        const songs = createAssets({ libraryOf: async () => null, vaultOf: () => devices.phone, blobs, fs, roots: [dir] })
        const song = await songs.add(SPACE, { data: fs.readFileSync(path.join(__dirname, 'fixtures/songs/song.m4a')).toString('base64'), name: 'Été.m4a', mime: 'audio/mp4' })
        expect(as.needsThumb(song)).toBe(true)
        expect(await songs.cover(SPACE, song.id, path.join(dir, 'a/cover'))).toBe(true)
        expect([...fs.readFileSync(path.join(dir, 'a/cover')).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
        expect(await songs.cover(SPACE, md.id, path.join(dir, 'b/cover'))).toBe(false)
        await expect(songs.cover(SPACE, song.id, '/etc/cover')).rejects.toThrow()
        await songs.remove(SPACE, song.id)
        fs.rmSync(dir, { recursive: true, force: true })
        // Another Space doesn't see them.
        expect((await assets.list('d'.repeat(64))).assets).toEqual([])
        expect(await assets.remove(SPACE, md.id)).toBe(true)
        expect((await assets.list(SPACE)).assets).toEqual([])
      } finally {
        await close()
      }
    })
  }, 30000)
})

// nomad.session on the phone (ADR-0031, mobile/backend/lib/sessions.mjs): the same Session records
// desktop's bg/ui/personas.js reads and writes, at the same paths (sha256 of the origin).
describe('phone logs a page in with a Persona (nomad.session)', () => {
  const PID = 'abcd1234abcd1234'
  const ORIGIN = 'https://example.com'
  const URL_ = 'https://example.com/forum/thread/1'
  const sessionPathFor = (space, pid, origin) => pe.sessionPath(space, pid, crypto.createHash('sha256').update(origin).digest('hex'))

  // A Persona the computer made: its Profile Drive's only writer is its own key (creator).
  async function withPersona (computer, extra = {}) {
    await computer.append(putJson(pe.personaPath(PID), { type: 'nomad/persona', id: PID, label: 'Me', profileUrl: `hyper://${KEY}/`, creator: KEY, createdAt: 'x', updatedAt: 'x', ...extra }))
    await computer.append(putJson(pe.DEFAULT_PATH, { type: 'nomad/persona-default', personaId: PID }))
    await computer.update()
  }

  function sessionsFor (base, { manifest = { type: 'walled.garden/person', title: 'Ada' }, writers = [] } = {}) {
    let n = 0
    return createPhoneSessions({
      vault: () => base,
      openProfile: async () => ({
        drive: {},
        reader: { read: async (p) => (p === '/index.json' && manifest ? Buffer.from(JSON.stringify(manifest)) : null) }
      }),
      profileWriters: async () => writers,
      driveTitle: async () => 'A forum',
      createPersona: async () => { throw new Error('not here') },
      randomBytes: (len) => Buffer.alloc(len, ++n)
    })
  }

  it('sees the Session the computer granted, by the Space and the page’s origin', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await withPersona(computer)
      const rec = pe.makeSession({ id: 'k3vsessionid', origin: ORIGIN, personaId: PID, space: SPACE, perms: ['profile'] })
      await computer.append(putJson(sessionPathFor(SPACE, PID, ORIGIN), rec))
      await computer.update()
      await until(async () => !!(await readJson(base, sessionPathFor(SPACE, PID, ORIGIN))))

      const s = sessionsFor(base)
      expect(await s.session({ space: SPACE, url: URL_ })).toEqual({
        id: 'k3vsessionid', perms: ['profile'], createdAt: rec.createdAt,
        profile: { url: `hyper://${KEY}/`, title: 'Ada' }
      })
      // Another Space, or another site, has none.
      expect(await s.session({ space: 'd'.repeat(64), url: URL_ })).toBeNull()
      expect(await s.session({ space: SPACE, url: 'https://other.example/' })).toBeNull()
      // Already logged in with all it asks: no sheet.
      expect(await s.loginStart({ space: SPACE, url: URL_, perms: ['profile'] })).toMatchObject({ session: { id: 'k3vsessionid' } })
      // Asking for more shows the sheet, with the Persona picked.
      const { choices } = await s.loginStart({ space: SPACE, url: URL_, perms: ['profile', 'email'] })
      expect(choices).toMatchObject({
        site: { kind: 'web', host: 'example.com', secure: true },
        pickedId: PID,
        perms: ['profile', 'email'],
        vaultReady: true
      })
      expect(choices.personas).toEqual([expect.objectContaining({ id: PID, label: 'Me', title: 'Ada', state: 'usable' })])
    })
  }, 30000)

  it('logs in where the computer reads it, keeps the id when widened, and logs out everywhere', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await withPersona(computer)
      await until(async () => !!(await readJson(base, pe.personaPath(PID))))
      const s = sessionsFor(base)

      const first = await s.login({ space: SPACE, url: URL_, perms: ['profile'], answer: { personaId: PID, perms: ['profile'] } })
      expect(first).toMatchObject({ perms: ['profile'], profile: { title: 'Ada' } })
      const path = sessionPathFor(SPACE, PID, ORIGIN)
      await until(async () => !!(await readJson(computer, path)))
      expect(await readJson(computer, path)).toMatchObject({ type: 'nomad/session', id: first.id, origin: ORIGIN, personaId: PID, space: SPACE, perms: ['profile'] })

      // Widen it with an email typed in the sheet: same id, and the email is saved on the Persona.
      const second = await s.login({ space: SPACE, url: URL_, perms: ['profile', 'email'], answer: { personaId: PID, perms: ['profile', 'email'], email: 'ada@example.org' } })
      expect(second.id).toBe(first.id)
      expect(second).toMatchObject({ perms: ['profile', 'email'], email: 'ada@example.org' })
      await until(async () => (await readJson(computer, pe.personaPath(PID)))?.email === 'ada@example.org')

      // A partial grant is normal: unticking the profile leaves the random id only.
      const other = 'https://two.example'
      const bare = await s.login({ space: SPACE, url: other + '/', perms: ['profile'], answer: { personaId: PID, perms: [] } })
      expect(bare).toEqual({ id: expect.any(String), perms: [], createdAt: expect.any(String) })
      expect(bare.id).not.toBe(first.id)

      await s.logout({ space: SPACE, url: URL_ })
      expect(await s.session({ space: SPACE, url: URL_ })).toBeNull()
      await until(async () => !(await readJson(computer, path)))
    })
  }, 30000)

  it('won’t log in as a Persona whose drive has a writer that isn’t one of your devices', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await withPersona(computer)
      await until(async () => !!(await readJson(base, pe.personaPath(PID))))
      const s = sessionsFor(base, { writers: ['9'.repeat(64)] })
      const { choices } = await s.loginStart({ space: SPACE, url: URL_, perms: [] })
      expect(choices.pickedId).toBeNull()
      expect(choices.personas[0]).toMatchObject({ state: 'foreign-writers' })
      await expect(s.login({ space: SPACE, url: URL_, perms: [], answer: { personaId: PID, perms: [] } })).rejects.toThrow(/can’t log in/)
    })
  }, 30000)

  it('answers a bad argument like desktop, and names a drive site by its key', async () => {
    await withDevices(async ({ computer, phone: base }) => {
      await withPersona(computer)
      await until(async () => !!(await readJson(base, pe.personaPath(PID))))
      const s = sessionsFor(base)
      expect(await s.loginStart({ space: SPACE, url: URL_, perms: ['contacts'] })).toEqual({ invalid: { name: 'TypeError', message: expect.stringMatching(/can’t grant/) } })
      expect(await s.loginStart({ space: SPACE, url: URL_, perms: 'profile' })).toMatchObject({ invalid: { name: 'TypeError' } })
      const drive = 'e'.repeat(64)
      const { choices } = await s.loginStart({ space: SPACE, url: `hyper://${drive}/posts/x/`, perms: [] })
      expect(choices.site).toEqual({ kind: 'drive', key: drive, title: 'A forum', origin: `hyper://${drive}` })
      await expect(s.loginStart({ space: SPACE, url: 'about:blank', perms: [] })).rejects.toThrow(/can ask you to log in/)
    })
  }, 30000)
})
