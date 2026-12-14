import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { SPACE_COLORS } from '../../shared/space-records.mjs'

describe("My Library's Space page", () => {
  it('offers the same Space colors as the rest of Nomad', () => {
    const src = fs.readFileSync(new URL('../../app/userland/library/js/views/space.js', import.meta.url), 'utf8')
    const m = /export const SPACE_COLORS = (\[[^\]]*\])/.exec(src)
    expect(JSON.parse(m[1].replace(/'/g, '"'))).toEqual(SPACE_COLORS)
  })
})
