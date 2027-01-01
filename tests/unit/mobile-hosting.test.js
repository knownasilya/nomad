// What the phone shows about the drives it hosts (mobile/lib/hosting.ts): the Android notification
// that keeps it running (its text, what a tap opens, Stop hosting) and the Hosting screen's rows.

import { describe, it, expect } from 'vitest'
import { hostingNotification, hostedDrives, hostedName, hostedStatus, hostedUrl, pauseNotice, pauseOf } from '../../mobile/lib/hosting.ts'
import { parseWidgetLink } from '../../mobile/lib/widgetLinks.ts'

const K1 = 'a'.repeat(64)
const K2 = 'b'.repeat(64)
const K3 = '0123456789abcdef'.repeat(4)

describe('hostingNotification', () => {
  it('opens the hosted drives and offers Stop hosting while it hosts', () => {
    expect(hostingNotification({ hostedDrives: 2, aiTurns: 0 })).toEqual({ text: 'Hosting 2 drives for peers', link: 'nomad-widget://hosting', stopHosting: true })
    expect(hostingNotification({ hostedDrives: 1, aiTurns: 0 }).text).toBe('Hosting 1 drive for peers')
    expect(hostingNotification({ hostedDrives: 1, aiTurns: 2 })).toEqual({ text: 'Answering with AI · hosting 1 drive', link: 'nomad-widget://hosting', stopHosting: true })
  })

  it('opens the AI panel while only an answer keeps the app running', () => {
    expect(hostingNotification({ hostedDrives: 0, aiTurns: 1 })).toEqual({ text: 'Answering with AI', link: 'nomad-widget://ai', stopHosting: false })
  })

  it('just brings the app up for the few minutes after leaving the screen', () => {
    expect(hostingNotification({ hostedDrives: 0, aiTurns: 0 })).toEqual({ text: 'Staying connected for a few minutes', link: '', stopHosting: false })
  })

  it('sends links the app reads', () => {
    expect(parseWidgetLink(hostingNotification({ hostedDrives: 3, aiTurns: 0 }).link)).toEqual({ action: 'hosting' })
    expect(parseWidgetLink(hostingNotification({ hostedDrives: 0, aiTurns: 1 }).link)).toEqual({ action: 'ai' })
    expect(parseWidgetLink('nomad-widget://hosting/')).toEqual({ action: 'hosting' })
  })
})

describe('hostedDrives', () => {
  it('keeps drives with a key and a type, once, titled ones first by title', () => {
    const list = hostedDrives([
      { key: K2, type: 'autobase', title: 'zines', synced: true, peers: 2 },
      { key: K1, type: 'hyperdrive', title: '' },
      { key: K3, type: 'hyperdrive', title: '  Family   recipes ', synced: false, peers: 0 },
      { key: K2, type: 'autobase', title: 'again' },
      { key: 'nothex', type: 'hyperdrive', title: 'bad key' },
      { key: K1, type: 'webdrive' },
      null,
      'x'
    ])
    expect(list).toEqual([
      { key: K3, type: 'hyperdrive', title: 'Family recipes', synced: false, peers: 0 },
      { key: K2, type: 'autobase', title: 'zines', synced: true, peers: 2 },
      { key: K1, type: 'hyperdrive' }
    ])
  })

  it('answers an empty list for anything else', () => {
    expect(hostedDrives(undefined)).toEqual([])
    expect(hostedDrives({ drives: [] })).toEqual([])
  })

  it('drops a peer count that is not a count', () => {
    expect(hostedDrives([{ key: K1, type: 'hyperdrive', peers: -1 }, { key: K2, type: 'hyperdrive', peers: 2.7 }])).toEqual([
      { key: K1, type: 'hyperdrive' },
      { key: K2, type: 'hyperdrive', peers: 2 }
    ])
  })
})

describe('a row', () => {
  it('names the drive by its title, else its short key', () => {
    expect(hostedName({ key: K3, type: 'hyperdrive', title: 'Recipes' })).toBe('Recipes')
    expect(hostedName({ key: K3, type: 'hyperdrive' })).toBe('012345…cdef')
  })

  it('says how far its copy got and who it reaches', () => {
    expect(hostedStatus({ key: K1, type: 'hyperdrive', synced: true, peers: 3 })).toBe('Fully copied · 3 peers connected')
    expect(hostedStatus({ key: K1, type: 'hyperdrive', synced: false, peers: 1 })).toBe('Copying… · 1 peer connected')
    expect(hostedStatus({ key: K1, type: 'hyperdrive', synced: true, peers: 0 })).toBe('Fully copied · no peers connected')
    expect(hostedStatus({ key: K1, type: 'hyperdrive' })).toBe('Copying…')
    expect(hostedStatus({ key: K1, type: 'hyperdrive', synced: true, peers: 3 }, 'budget')).toBe('Paused until tomorrow')
    expect(hostedStatus({ key: K1, type: 'hyperdrive', synced: true, peers: 3 }, 'battery-saver')).toBe('Paused while Battery Saver is on')
  })

  it('opens the drive', () => {
    expect(hostedUrl({ key: K1, type: 'autobase' })).toBe(`hyper://${K1}/`)
  })
})

describe('a pause', () => {
  it('reads why hosting is paused from a reply', () => {
    expect(pauseOf({ paused: false, pausedFor: null })).toBe(null)
    expect(pauseOf(null)).toBe(null)
    expect(pauseOf({ paused: true, pausedFor: 'battery-saver' })).toBe('battery-saver')
    expect(pauseOf({ paused: true, pausedFor: 'budget' })).toBe('budget')
    // A backend from before Battery Saver paused hosting says only `paused`: that was the budget.
    expect(pauseOf({ paused: true })).toBe('budget')
    // A reason without `paused` isn't a pause.
    expect(pauseOf({ paused: false, pausedFor: 'battery-saver' })).toBe(null)
  })

  it('says when hosting starts again', () => {
    expect(pauseNotice('battery-saver')).toMatch(/Battery Saver.*when you turn it off/)
    expect(pauseNotice('budget')).toMatch(/tomorrow/)
  })
})
