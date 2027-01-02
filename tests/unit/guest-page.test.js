// The page a guest's phone gets is committed as text: shared/guest-page.mjs.
import { it, expect } from 'vitest'
import fs from 'fs'
import { guestPage, OUT } from '../../scripts/build-guest-page.mjs'

it('is what app/fg/guest-pad/ builds to (npm run build:guest-page)', async () => {
  expect(fs.readFileSync(OUT, 'utf8') === await guestPage()).toBe(true)
})
