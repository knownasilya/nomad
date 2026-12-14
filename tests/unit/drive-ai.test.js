import { describe, expect, it, vi } from 'vitest'

const store = {}
vi.mock('../../app/bg/dbs/settings', () => ({
  get: async (k) => store[k],
  set: async (k, v) => { store[k] = v },
}))

const { cleanPicks, driveKeyOf, getPick, setPick } = await import('../../app/bg/ai/drive-ai.ts')
const KEY = 'ab'.repeat(32)

describe('the AI picked for a drive (#299)', () => {
  it('names a drive only by its key', () => {
    expect(driveKeyOf(`hyper://${KEY.toUpperCase()}/app/`)).toBe(KEY)
    expect(driveKeyOf('hyper://my-blog/')).toBe('')
    expect(driveKeyOf('hyper://private/')).toBe('')
    expect(driveKeyOf('https://example.com/')).toBe('')
  })

  it('keeps only picks with a drive key and a runtime', () => {
    expect(cleanPicks({ [KEY]: { runtime: 'claude', model: 'opus' }, nope: { runtime: 'x' }, [KEY.replace('a', 'c')]: {} }))
      .toEqual({ [KEY]: { runtime: 'claude', model: 'opus' } })
    expect(cleanPicks(null)).toEqual({})
  })

  it('sets, reads and clears a pick', async () => {
    await setPick(`hyper://${KEY}/`, { runtime: 'srv_1', model: 'llama3' })
    expect(await getPick(`hyper://${KEY}/index.html`)).toEqual({ runtime: 'srv_1', model: 'llama3' })
    await setPick(`hyper://${KEY}/`, null)
    expect(await getPick(`hyper://${KEY}/`)).toBe(null)
    await expect(setPick('hyper://private/', { runtime: 'x', model: '' })).rejects.toThrow()
  })
})
