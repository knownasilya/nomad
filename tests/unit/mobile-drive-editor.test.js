import { describe, expect, it } from 'vitest'
import { folderOf, pageFileFor, skipsDraft } from '../../mobile/lib/driveEditor.ts'
import { skipsDraft as sharedSkipsDraft } from '../../shared/draft-rules.mjs'

describe('phone drive editor rules', () => {
  it('finds the file a drive page shows', () => {
    const key = 'a'.repeat(64)
    expect(pageFileFor(`hyper://${key}/`)).toBe('/index.html')
    expect(pageFileFor(`hyper://${key}`)).toBe('/index.html')
    expect(pageFileFor(`hyper://${key}/posts/x/?q=1#top`)).toBe('/posts/x/index.html')
    expect(pageFileFor(`hyper://${key}/app.js`)).toBe('/app.js')
    expect(pageFileFor(`hyper://${key}/my%20file.md`)).toBe('/my file.md')
    expect(pageFileFor('https://example.com/')).toBe(null)
    expect(pageFileFor(null)).toBe(null)
  })

  it('gives a file its folder', () => {
    expect(folderOf('/index.html')).toBe('/')
    expect(folderOf('/posts/x/post.md')).toBe('/posts/x/')
  })

  it('skips the Draft by the same rule as shared/draft-rules.mjs', () => {
    const live = ['/scores.json', '/comments/']
    for (const p of ['/scores.json', '/comments/1.json', '/comments', '/commentsx.json', '/index.html']) {
      expect(skipsDraft(p, live)).toBe(sharedSkipsDraft(p, live))
    }
  })
})
