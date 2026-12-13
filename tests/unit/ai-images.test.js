// Pictures the user adds to a message for their own AI (app/lib/ai-images.ts): their size, what a
// drop or paste adds, the budget a chat's pictures keep to, and what a model that can't see gets.

import { describe, it, expect } from 'vitest'
import {
  MAX_IMAGES, MAX_SIDE, fitSize, isImageFile, roomFor, skippedText, fitImages, unseenNote, hasImageParts, withoutImages,
} from '../../app/lib/ai-images'
import { normalizeChatMessages } from '../../app/bg/ai/chat-messages.mjs'

const jpeg = (n) => 'data:image/jpeg;base64,' + 'A'.repeat(n)

describe('fitSize', () => {
  it('keeps a small picture as it is', () => {
    expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 })
  })
  it('scales the long side down to MAX_SIDE, keeping the shape', () => {
    expect(fitSize(4032, 3024)).toEqual({ width: MAX_SIDE, height: 1176 })
    expect(fitSize(1000, 3000)).toEqual({ width: 523, height: MAX_SIDE })
  })
  it('never answers zero', () => {
    expect(fitSize(0, 0)).toEqual({ width: 1, height: 1 })
    expect(fitSize(100000, 1)).toEqual({ width: MAX_SIDE, height: 1 })
  })
})

describe('isImageFile', () => {
  it('takes pictures by type, or by name when there is no type', () => {
    expect(isImageFile({ type: 'image/png' })).toBe(true)
    expect(isImageFile({ type: 'image/jpeg' })).toBe(true)
    expect(isImageFile({ type: 'image/svg+xml' })).toBe(true)
    expect(isImageFile({ type: '', name: 'Photo.JPG' })).toBe(true)
  })
  it('leaves out what the sidebar can’t draw', () => {
    expect(isImageFile({ type: 'image/heic', name: 'x.heic' })).toBe(false)
    expect(isImageFile({ type: 'application/pdf' })).toBe(false)
    expect(isImageFile({ type: '', name: 'notes.txt' })).toBe(false)
    expect(isImageFile(null)).toBe(false)
  })
})

describe('roomFor and skippedText', () => {
  it('counts what still fits on a message', () => {
    expect(roomFor(0)).toBe(MAX_IMAGES)
    expect(roomFor(3)).toBe(1)
    expect(roomFor(9)).toBe(0)
  })
  it('says why files weren’t added, in one sentence', () => {
    expect(skippedText({})).toBe('')
    expect(skippedText({ notImages: 1 })).toBe('1 file isn’t a picture.')
    expect(skippedText({ notImages: 2, tooMany: 1 })).toBe(`2 files aren’t pictures; a message takes at most ${MAX_IMAGES} pictures.`)
    expect(skippedText({ unreadable: 1 })).toBe('1 picture couldn’t be read.')
  })
})

describe('fitImages', () => {
  it('sends only role, content and pictures', () => {
    expect(fitImages([
      { role: 'user', content: 'hi', images: [jpeg(4)], extra: 1 },
      { role: 'assistant', content: 'yo', reasoning: 'hmm', images: [] },
    ])).toEqual([
      { role: 'user', content: 'hi', images: [jpeg(4)] },
      { role: 'assistant', content: 'yo' },
    ])
  })
  it('leaves out the oldest pictures once the chat passes the budget', () => {
    const history = [
      { role: 'user', content: 'first', images: [jpeg(100), jpeg(100)] },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: '', images: [jpeg(100)] },
    ]
    const budget = jpeg(100).length * 2
    expect(fitImages(history, budget)).toEqual([
      { role: 'user', content: 'first\n[2 earlier pictures not sent again]' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: '', images: [jpeg(100)] },
    ])
  })
})

describe('a model that can’t see pictures', () => {
  it('gets a line in their place, one per message, and keeps the text', () => {
    const msgs = normalizeChatMessages([
      { role: 'user', content: 'what is in these?', images: [jpeg(8), jpeg(8)] },
      { role: 'assistant', content: 'Let me look' },
      { role: 'user', content: 'and this' },
    ])
    expect(hasImageParts(msgs)).toBe(true)
    const out = withoutImages(msgs)
    expect(hasImageParts(out)).toBe(false)
    expect(out[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'what is in these?' }, { type: 'text', text: unseenNote(2) }],
    })
    expect(out[1]).toBe(msgs[1])
    expect(out[2]).toBe(msgs[2])
    expect(unseenNote(2)).toMatch(/2 pictures/)
    expect(unseenNote(1)).toMatch(/1 picture here/)
  })
  it('leaves a chat with no pictures alone', () => {
    const msgs = normalizeChatMessages([{ role: 'user', content: 'hi' }])
    expect(hasImageParts(msgs)).toBe(false)
    expect(withoutImages(msgs)).toEqual(msgs)
  })
})

// A message with pictures sent while the assistant works waits for the turn to end (steering
// takes text only). The sidebar (app/lib/ai-images.ts) and the phone panel (mobile/lib/aiSteer.ts)
// keep the same rules.
import { afterTurn, waitsForTurn } from '../../app/lib/ai-images'
import { afterTurn as afterTurnPhone, waitsForTurn as waitsForTurnPhone } from '../../mobile/lib/aiSteer.ts'

const asDesktop = (send) => send
const asPhone = (send) =>
  send.map((m) => (m.images ? { content: m.content, images: m.images } : m.content))

for (const [name, after, waits, shape] of [
  ['sidebar', afterTurn, waitsForTurn, asDesktop],
  ['phone', afterTurnPhone, waitsForTurnPhone, asPhone],
]) {
  const run = (left, opts) => {
    const plan = after(left, opts)
    return plan && 'send' in plan ? { send: shape(plan.send) } : plan
  }
  describe(`afterTurn (${name})`, () => {
    const pic = (n) => jpeg(10 + n)
    it('only a message with pictures waits for the turn', () => {
      expect(waits({ id: 'a', text: 'hi' })).toBe(false)
      expect(waits({ id: 'a', text: 'hi', images: [] })).toBe(false)
      expect(waits({ id: 'a', text: '', images: [pic(1)] })).toBe(true)
      expect(waits(null)).toBe(false)
    })
    it('nothing left, nothing to do', () => {
      expect(run([], { answered: true, room: 4 })).toBe(null)
      expect(run([{ id: 'a', text: '  ' }], { answered: false, room: 4 })).toBe(null)
    })
    it('after an answer, everything left goes as the next turn, pictures with their message', () => {
      expect(
        run(
          [
            { id: 'a', text: 'and this' },
            { id: 'b', text: 'look', images: [pic(1), pic(2)] },
            { id: 'c', text: '', images: [pic(3)] },
          ],
          { answered: true, room: 4 }
        )
      ).toEqual({
        send: ['and this', { content: 'look', images: [pic(1), pic(2)] }, { content: '', images: [pic(3)] }],
      })
    })
    it('after a Stop or an error, text and pictures go back in the input', () => {
      expect(
        run(
          [
            { id: 'a', text: 'first' },
            { id: 'b', text: 'second', images: [pic(1)] },
          ],
          { answered: false, room: 4 }
        )
      ).toEqual({ back: { text: 'first\n\nsecond', images: [pic(1)], dropped: 0 } })
    })
    it('pictures past the room left in the input are dropped and counted', () => {
      expect(
        run([{ id: 'b', text: '', images: [pic(1), pic(2), pic(3)] }], { answered: false, room: 1 })
      ).toEqual({ back: { text: '', images: [pic(1)], dropped: 2 } })
    })
    it('a Send now on pictures stopped the answer to send them: everything goes', () => {
      expect(
        run(
          [
            { id: 'a', text: 'steer me', now: false },
            { id: 'b', text: 'see', images: [pic(1)], now: true },
          ],
          { answered: false, room: 4 }
        )
      ).toEqual({ send: ['steer me', { content: 'see', images: [pic(1)] }] })
    })
    it('a Send now on text alone is not a reason to send after a Stop', () => {
      expect(run([{ id: 'a', text: 'hey', now: true }], { answered: false, room: 4 })).toEqual({
        back: { text: 'hey', images: [], dropped: 0 },
      })
    })
  })
}
