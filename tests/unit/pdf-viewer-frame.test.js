import { describe, expect, it } from 'vitest'
import { isPdfViewerFrame } from '../../app/lib/pdf-viewer-frame.ts'

const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'

describe('isPdfViewerFrame', () => {
  it('is the viewer frame itself', () => {
    expect(isPdfViewerFrame({ protocol: 'chrome-extension:', ancestorOrigins: ['https://example.com'] })).toBe(true)
  })

  it('is the frame the viewer draws the pages in, which has the PDF’s own URL', () => {
    expect(isPdfViewerFrame({ protocol: 'https:', ancestorOrigins: [VIEWER, 'https://example.com'] })).toBe(true)
    expect(isPdfViewerFrame({ protocol: 'hyper:', ancestorOrigins: [VIEWER, 'hyper://abc'] })).toBe(true)
  })

  it('is not the PDF’s own document, a page, or a page’s frames', () => {
    expect(isPdfViewerFrame({ protocol: 'https:', ancestorOrigins: [] })).toBe(false)
    expect(isPdfViewerFrame({ protocol: 'https:' })).toBe(false)
    expect(isPdfViewerFrame({ protocol: 'https:', ancestorOrigins: null })).toBe(false)
    expect(isPdfViewerFrame({ protocol: 'https:', ancestorOrigins: ['https://example.com', VIEWER] })).toBe(false)
    expect(isPdfViewerFrame({ protocol: 'nomad:', ancestorOrigins: ['nomad://desktop'] })).toBe(false)
  })
})
