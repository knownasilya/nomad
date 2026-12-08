// How the phone's Chat screen lays out messages and mentions (mobile/lib/chatView.ts).

import { describe, it, expect } from 'vitest'
import { chatRows, dayLabel, mentionQuery, mentionMatches, insertMention, initials, repliesLabel, unreadLabel, GROUP_MS } from '../../mobile/lib/chatView.ts'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const at = (iso) => new Date(iso).toISOString()
const msg = (id, by, iso, extra = {}) => ({ id, by, at: at(iso), ...extra })

describe('chatRows', () => {
  const now = new Date('2026-12-08T18:00:00')
  it('groups one person’s messages close together, and marks each new day', () => {
    const rows = chatRows([
      msg('1', A, '2026-12-07T09:00:00'),
      msg('2', A, '2026-12-08T09:00:00'),
      msg('3', A, '2026-12-08T09:02:00'),
      msg('4', B, '2026-12-08T09:03:00'),
      msg('5', B, new Date(new Date('2026-12-08T09:03:00').getTime() + GROUP_MS + 1000).toISOString()),
      msg('6', B, '2026-12-08T09:20:00', { ai: 'answer' })
    ], now)
    expect(rows.map((r) => [r.msg.id, r.head, r.day])).toEqual([
      ['1', true, 'Yesterday'],
      ['2', true, 'Today'],
      ['3', false, null],
      ['4', true, null],
      ['5', true, null],
      ['6', true, null]
    ])
  })

  it('names older days by weekday and date', () => {
    expect(dayLabel(new Date('2026-12-01T10:00:00'), new Date('2026-12-08T10:00:00'))).toMatch(/Dec/)
    expect(dayLabel(new Date('2025-12-01T10:00:00'), new Date('2026-12-08T10:00:00'))).toMatch(/2025/)
  })
})

describe('mentions in the composer', () => {
  const people = [{ memberId: A, name: 'Ana Lima' }, { memberId: B, name: 'Ben' }, { memberId: 'c'.repeat(32), name: 'Zoë' }]
  it('finds the @word being typed', () => {
    expect(mentionQuery('hi @Be')).toEqual({ start: 3, query: 'Be' })
    expect(mentionQuery('@')).toEqual({ start: 0, query: '' })
    expect(mentionQuery('mail me@example')).toBe(null)
    expect(mentionQuery('hi @Ben ')).toBe(null)
  })

  it('matches any word of a name, ignoring case and accents, and leaves out the writer', () => {
    expect(mentionMatches(people, 'li').map((p) => p.name)).toEqual(['Ana Lima'])
    expect(mentionMatches(people, 'zoe').map((p) => p.name)).toEqual(['Zoë'])
    expect(mentionMatches(people, '', A).map((p) => p.name)).toEqual(['Ben', 'Zoë'])
  })

  it('puts the full name in', () => {
    expect(insertMention('thanks @li', 'Ana Lima')).toBe('thanks @Ana Lima ')
    expect(insertMention('no mention', 'Ben')).toBe('no mention')
  })
})

describe('labels', () => {
  it('reads well', () => {
    expect(initials('Ana Lima')).toBe('AL')
    expect(initials('')).toBe('?')
    expect(repliesLabel(1)).toBe('1 reply')
    expect(repliesLabel(3)).toBe('3 replies')
    expect(unreadLabel(5)).toBe('5')
    expect(unreadLabel(100)).toBe('99+')
  })
})
