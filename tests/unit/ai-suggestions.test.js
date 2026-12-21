// What the AI Sidebar's assistant suggests making with a click (app/lib/ai-suggestions.ts): a Job
// or a secret, checked as they will be saved, the fields Create Job saves, the secret form's
// address, and where Jobs post their runs (shared/jobs.mjs postTo, shared/ai-chats.mjs posts,
// shared/space-chat.mjs `ai: 'job'`).

import { describe, it, expect } from 'vitest'
import {
  jobSuggestion,
  secretSuggestion,
  cleanSuggestion,
  jobFields,
  secretFormUrl,
  suggestionResult,
  jobCardLine,
} from '../../app/lib/ai-suggestions'
import { makeJob, normalizePostTo, postsRun, postText, describePostTo } from '../../shared/jobs.mjs'
import { jobPostMessage, jobPostOf, addJobPost, historyContent } from '../../shared/ai-chats.mjs'
import * as sc from '../../shared/space-chat.mjs'
import { visibleCapabilities, buildCatalog } from '../../app/bg/ai/search-execute.mjs'

const SPACE = 'a'.repeat(64)
const now = new Date('2026-12-21T10:00:00Z')

describe('jobSuggestion', () => {
  it('checks a Job as saveJob would and says its schedule in words', () => {
    const s = jobSuggestion(
      { title: 'Morning digest', prompt: 'Sum up my unread Reader posts.', schedule: 'weekdays 8:00', why: 'You asked twice.' },
      { now }
    )
    expect(s.kind).toBe('job')
    expect(s.id).toMatch(/^sug_/)
    expect(s.schedule).toEqual({ kind: 'daily', times: ['08:00'], days: [1, 2, 3, 4, 5] })
    expect(s.when).toMatch(/08:00/)
    expect(s.notify).toBe('always')
    expect(s.writes).toBe(null)
    expect(s.postHere).toBe(false)
    expect(s.channel).toBe(null)
    expect(s.why).toBe('You asked twice.')
  })

  it('refuses what a Job can’t be', () => {
    expect(() => jobSuggestion({ title: 'x' })).toThrow(/prompt/)
    expect(() => jobSuggestion({ prompt: 'x', notify: 'loud' })).toThrow(/notify/)
    expect(() => jobSuggestion({ prompt: 'x', schedule: 'every 2 minutes' })).toThrow()
    expect(() => jobSuggestion({ prompt: 'x', secrets: ['has space'] })).toThrow(/secret name/)
    expect(() => jobSuggestion({ prompt: 'x', writes: { drives: ['not a drive'] } })).toThrow()
    expect(() => jobSuggestion({ prompt: 'x', channel: { space: 'Family', id: 'general' } })).toThrow(/channel/)
  })

  it('keeps secrets in capitals, once each', () => {
    expect(jobSuggestion({ prompt: 'x', secrets: ['github_token', 'GITHUB_TOKEN'] }).secrets).toEqual(['GITHUB_TOKEN'])
  })

  it('comes back the same from a saved chat', () => {
    const s = jobSuggestion({ prompt: 'x', schedule: 'daily 9:00', postHere: true, writes: { notes: true } }, { grants: ['your Notes'] })
    const again = cleanSuggestion(JSON.parse(JSON.stringify({ ...s, state: { jobId: 'job-1' } })))
    expect(again).toEqual(s)
    expect(cleanSuggestion({ kind: 'job' })).toBe(null)
    expect(cleanSuggestion({ kind: 'other' })).toBe(null)
  })

  it('gives jobs.save what the card showed, posting where it said', () => {
    const channel = { space: SPACE, id: 'general', name: 'general', spaceName: 'Family' }
    const s = jobSuggestion({ prompt: 'Chores for today', schedule: 'daily 7:00', postHere: true, channel })
    const fields = jobFields(s, { chat: { id: 'abc123', space: SPACE, title: 'Chores' }, space: SPACE })
    expect(fields.postTo).toEqual({ chat: { id: 'abc123', space: SPACE, title: 'Chores' }, channel })
    expect(fields.space).toBe(SPACE)
    const job = makeJob({ id: 'job-abcdef', ...fields }, null, now)
    expect(job.postTo).toEqual(fields.postTo)
    // Not posting here: no chat, even when one is passed.
    const quiet = jobFields(jobSuggestion({ prompt: 'x' }), { chat: { id: 'abc123', space: SPACE } })
    expect(quiet.postTo).toBe(null)
  })

  it('tells the model nothing is saved yet', () => {
    const s = jobSuggestion({ title: 'T', prompt: 'x', postHere: true })
    expect(suggestionResult(s)).toMatch(/Create Job/)
    expect(suggestionResult(s)).toMatch(/Don’t call saveJob/)
    expect(jobCardLine(s)).toMatch(/Notifies you/)
  })
})

describe('secretSuggestion', () => {
  it('checks the name, hosts and where it goes', () => {
    const s = secretSuggestion({ name: 'github_token', hosts: ['https://api.github.com/user'], why: 'For your repos', docs: 'https://github.com/settings/tokens' })
    expect(s.name).toBe('GITHUB_TOKEN')
    expect(s.hosts).toEqual(['api.github.com'])
    expect(s.inject).toEqual({ in: 'header', name: 'Authorization', format: 'Bearer {value}' })
    expect(s.where).toMatch(/Authorization/)
    expect(s.docs).toBe('https://github.com/settings/tokens')
    expect(() => secretSuggestion({ name: '1X', hosts: ['a.com'] })).toThrow()
    expect(() => secretSuggestion({ name: 'KEY', hosts: [] })).toThrow(/host/)
    expect(() => secretSuggestion({ name: 'KEY', hosts: ['*.com'] })).toThrow()
  })

  it('takes a webhook URL with no hosts, and only an https docs page', () => {
    const s = secretSuggestion({ name: 'SLACK_HOOK', inject: { in: 'url' }, docs: 'javascript:alert(1)' })
    expect(s.hosts).toEqual([])
    expect(s.docs).toBe(null)
  })

  it('fills in My Library’s form, never with a value', () => {
    const s = secretSuggestion({ name: 'WEATHER_KEY', hosts: ['api.weather.example'], inject: { in: 'query', name: 'appid' }, note: 'Weather' })
    const url = new URL(secretFormUrl(s, { job: 'job-abcdef' }))
    expect(url.protocol + '//' + url.host + url.pathname).toBe('nomad://library/secrets')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      new: '1',
      name: 'WEATHER_KEY',
      hosts: 'api.weather.example',
      note: 'Weather',
      in: 'query',
      field: 'appid',
      job: 'job-abcdef',
    })
    expect(secretFormUrl(s, { job: '../x' })).not.toMatch(/job=/)
    expect(suggestionResult(s)).toMatch(/never see the value/)
  })
})

describe('where a Job posts its runs', () => {
  const job = { id: 'job-abcdef', title: 'Digest', notify: 'always', postTo: { chat: { id: 'abc', space: SPACE, title: '' } } }
  const ok = { id: 'run-abcdef', status: 'ok', output: 'Three new posts.', finishedAt: '2026-12-21T08:00:00.000Z', notification: null }

  it('tidies postTo', () => {
    expect(normalizePostTo(null)).toBe(null)
    expect(normalizePostTo({})).toBe(null)
    expect(normalizePostTo({ chat: { id: 'abc', space: SPACE } })).toEqual({ chat: { id: 'abc', space: SPACE, title: '' } })
    expect(() => normalizePostTo({ chat: { id: '../x' } })).toThrow()
    expect(() => normalizePostTo({ channel: { space: SPACE, id: 'nope' } })).toThrow()
    expect(normalizePostTo({ channel: { space: SPACE, id: 'general' } }).channel.name).toBe('general')
  })

  it('posts runs that went well, a failure once a streak, and nothing the user stopped', () => {
    expect(postsRun(job, ok)).toBe(true)
    expect(postsRun({ ...job, postTo: null }, ok)).toBe(false)
    expect(postsRun(job, { ...ok, stopped: true })).toBe(false)
    const failed = { ...ok, status: 'error', error: 'offline' }
    expect(postsRun(job, failed, ok)).toBe(true)
    expect(postsRun(job, failed, failed)).toBe(false)
    expect(postText(job, failed)).toMatch(/failed: offline/)
    // "Tell me if…" Jobs post only when the run calls notify.
    expect(postsRun({ ...job, notify: 'auto' }, ok)).toBe(false)
    expect(postsRun({ ...job, notify: 'auto' }, { ...ok, notification: { title: 'x', body: 'y' } })).toBe(true)
    expect(postsRun({ ...job, notify: 'never' }, ok)).toBe(true)
  })

  it('says where in words', () => {
    expect(describePostTo(null)).toBe('')
    expect(describePostTo({ chat: { id: 'a', title: 'Trip' }, channel: { name: 'chores', spaceName: 'Family' } })).toBe(
      'Posts to the AI chat “Trip” and #chores in Family'
    )
  })

  it('makeJob keeps postTo across edits that don’t name it', () => {
    const first = makeJob({ id: 'job-abcdef', prompt: 'x', postTo: job.postTo }, null, now)
    const next = makeJob({ title: 'New name' }, first, now)
    expect(next.postTo).toEqual(first.postTo)
    expect(makeJob({ postTo: null }, first, now).postTo).toBeUndefined()
  })

  it('adds a run to an AI chat once, and the model reads it as the Job’s', () => {
    const msg = jobPostMessage(job, ok, postText(job, ok))
    expect(msg).toEqual({
      role: 'assistant',
      content: 'Three new posts.',
      jobPost: { jobId: job.id, runId: ok.id, title: 'Digest', at: ok.finishedAt, status: 'ok' },
    })
    const list = [{ role: 'user', content: 'hi' }]
    const once = addJobPost(list, msg)
    expect(once).toHaveLength(2)
    expect(addJobPost(once, msg)).toBe(once)
    expect(jobPostOf({ jobPost: { jobId: 'x' } })).toBe(null)
    expect(historyContent(msg)).toMatch(/^\[Posted in this chat by the user's Job “Digest” \(2026-12-21 08:00 UTC\):\]/)
    expect(historyContent({ role: 'assistant', content: 'plain' })).toBe('plain')
  })

  it('a Space Chat message from a Job is marked as one', () => {
    const ANA = 'a'.repeat(32)
    const m = sc.makeMessage(
      { id: sc.newMessageId(1000, () => '00000001'), channel: 'general', by: ANA, text: 'Bins go out tonight', ai: 'job', job: { id: 'job-abcdef', title: 'Bins' } },
      '2026-12-21T10:00:00.000Z'
    )
    expect(m.ai).toBe('job')
    expect(m.job).toEqual({ id: 'job-abcdef', title: 'Bins' })
    // Only a Job's message carries `job`.
    const other = sc.makeMessage({ id: sc.newMessageId(1001, () => '00000002'), channel: 'general', by: ANA, text: 'hi', job: { id: 'job-abcdef' } })
    expect(other.job).toBeUndefined()
    expect(other.ai).toBeUndefined()
  })
})

describe('the suggest capabilities', () => {
  const names = (o) => visibleCapabilities(o).map((c) => c.name)
  it('only where the sidebar draws them, never in a Job or a page', () => {
    expect(names({ personal: true, suggest: true })).toEqual(expect.arrayContaining(['suggestJob', 'suggestSecret']))
    expect(names({ personal: true })).not.toContain('suggestJob')
    expect(names({ personal: true, suggest: true, job: { extra: [] } })).not.toContain('suggestJob')
    expect(buildCatalog({ personal: false, suggest: true }).capabilities.map((c) => c.name)).not.toContain('suggestSecret')
    expect(buildCatalog({ personal: true, suggest: true }).capabilities.map((c) => c.name)).toContain('suggestSecret')
  })
})
