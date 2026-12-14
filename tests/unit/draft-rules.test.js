import { describe, expect, it } from 'vitest'
import { cleanLivePaths, skipsDraft, toggleLivePath } from '../../shared/draft-rules.mjs'

describe('paths that skip the Draft', () => {
  it('cleans the list: leading slash, folders keep their slash, no root, no dot-dot, no repeats', () => {
    expect(cleanLivePaths(['data/x.json', '/comments/', '/', '/a/../b', '/data/x.json', 3]))
      .toEqual(['/data/x.json', '/comments/'])
    expect(cleanLivePaths(null)).toEqual([])
  })

  it('a file skips by its exact path, a folder by everything under it', () => {
    const live = ['/scores.json', '/comments/']
    expect(skipsDraft('/scores.json', live)).toBe(true)
    expect(skipsDraft('/comments/1.json', live)).toBe(true)
    expect(skipsDraft('/comments/a/b.json', live)).toBe(true)
    expect(skipsDraft('/comments', live)).toBe(true)
    expect(skipsDraft('/commentsx.json', live)).toBe(false)
    expect(skipsDraft('/index.html', live)).toBe(false)
    expect(skipsDraft('/x', [])).toBe(false)
  })

  it('toggles a path on and off', () => {
    expect(toggleLivePath([], '/comments', true)).toEqual(['/comments/'])
    expect(toggleLivePath(['/comments/'], '/comments/', true)).toEqual([])
    expect(toggleLivePath(['/a.json'], '/b.json', false)).toEqual(['/a.json', '/b.json'])
  })
})
