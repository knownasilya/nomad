import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { BEFORE_UNLOAD_PROBE, wantsToStay } from '../../app/lib/before-unload.ts'

describe('wantsToStay', () => {
  it('asks only when the page canceled or left a message, after the user used it', () => {
    expect(wantsToStay({ active: true, prevented: true, returnValue: '' })).toBe(true)
    expect(wantsToStay({ active: true, prevented: false, returnValue: 'Unsaved' })).toBe(true)
    expect(wantsToStay({ active: true, prevented: false, returnValue: '' })).toBe(false)
    expect(wantsToStay({ active: false, prevented: true, returnValue: 'x' })).toBe(false)
  })

  it('treats no answer (timed out, threw, old shape) as leave', () => {
    for (const a of [undefined, null, true, false, 'x', {}, { prevented: true }]) {
      expect(wantsToStay(a)).toBe(false)
    }
  })
})

// The probe in a real Chromium, where one is installed (the container's Playwright).
let chromium = null
try {
  chromium = createRequire(import.meta.url)('playwright').chromium
} catch {}

describe.skipIf(!chromium)('BEFORE_UNLOAD_PROBE in Chromium', () => {
  const cases = {
    'no handler': [null, false],
    "returnValue = '' (YouTube)": [(e) => { e.returnValue = '' }, false],
    // a string attribute, so it becomes "undefined", which Chrome asks about too
    'returnValue = undefined': [(e) => { e.returnValue = undefined }, true],
    'returnValue = message': [(e) => { e.returnValue = 'Unsaved changes' }, true],
    'preventDefault()': [(e) => { e.preventDefault() }, true],
    'onbeforeunload returns text': ['onbeforeunload', true],
    'onbeforeunload returns nothing': ['onbeforeunload-void', false],
  }

  it('matches what Chrome would ask', async () => {
    const browser = await chromium.launch()
    try {
      for (const [name, [handler, want]] of Object.entries(cases)) {
        const page = await browser.newPage()
        await page.setContent('<button>x</button>')
        await page.click('button') // sticky user activation
        if (handler === 'onbeforeunload') await page.evaluate(() => { window.onbeforeunload = () => 'Unsaved' })
        else if (handler === 'onbeforeunload-void') await page.evaluate(() => { window.onbeforeunload = () => {} })
        else if (handler) await page.evaluate(`window.addEventListener('beforeunload', ${handler})`)
        expect(wantsToStay(await page.evaluate(BEFORE_UNLOAD_PROBE)), name).toBe(want)
        await page.close()
      }
      // a page the user never touched can't ask
      const fresh = await browser.newPage()
      await fresh.setContent('<p>x</p>')
      await fresh.evaluate(() => window.addEventListener('beforeunload', (e) => e.preventDefault()))
      const answer = await fresh.evaluate(BEFORE_UNLOAD_PROBE)
      expect(answer.prevented).toBe(true)
      expect(wantsToStay(answer)).toBe(answer.active)
    } finally {
      await browser.close()
    }
  }, 30000)
})
