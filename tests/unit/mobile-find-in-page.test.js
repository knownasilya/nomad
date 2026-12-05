// Find in page on the phone (mobile/lib/findInPage.ts): the matching rule, and the script the
// tab runs (a string, since Hermes keeps no function source).

import { describe, it, expect } from 'vitest'
import { foldText, findAll, findJs } from '../../mobile/lib/findInPage.ts'

describe('foldText', () => {
  it('drops case and accents, one character for one', () => {
    expect(foldText('Café CRÈME')).toBe('cafe creme')
    for (const s of ['İstanbul', 'Straße', '😀 Émoji']) expect(foldText(s)).toHaveLength(s.length)
  })
})

describe('findAll', () => {
  it('finds every match, ignoring case and accents, not overlapping', () => {
    expect(findAll('Résumé, resume, RESUME', 'resume')).toEqual([0, 8, 16])
    expect(findAll('aaaa', 'aa')).toEqual([0, 2])
    expect(findAll('abc', '')).toEqual([])
    expect(findAll('a'.repeat(10), 'a', 3)).toEqual([0, 1, 2])
  })
})

describe('findJs', () => {
  it('is a script the page can run, with the words quoted', () => {
    for (const [q, step] of [['hello', 0], ['"quotes" and \\ slashes', 1], ['', 0], ['</script>', -1]]) {
      const js = findJs(q, step)
      expect(() => new Function(js)).not.toThrow()
      expect(js).toContain(JSON.stringify(q))
      expect(js.endsWith('true;')).toBe(true)
    }
  })
})
