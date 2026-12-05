// Bookmark folders: shared/bookmark-folders.mjs (desktop's bg and the Arc import), its byte-for-byte
// copy in app-stdlib (My Library → Bookmarks) and the phone's typed copy. The same cases run on all
// three, so they can't drift apart.

import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import * as shared from '../../shared/bookmark-folders.mjs'
import * as stdlib from '../../app/userland/app-stdlib/js/bookmark-folders.js'
import * as phone from '../../mobile/lib/bookmarkFolders.ts'

const root = path.join(__dirname, '../..')

it('app-stdlib keeps the same file as shared/', () => {
  expect(fs.readFileSync(path.join(root, 'app/userland/app-stdlib/js/bookmark-folders.js'), 'utf8')).toBe(
    fs.readFileSync(path.join(root, 'shared/bookmark-folders.mjs'), 'utf8')
  )
})

const B = (title, folder) => ({ href: `https://${title.toLowerCase()}.com/`, title, folder })
const list = [
  B('Zeta', ''),
  B('Alpha', undefined),
  B('Doc', 'Work'),
  B('Spec', 'Work/Docs'),
  B('Draft', 'Work/Docs/Old'),
  B('Game', 'play'),
]

for (const [name, m] of [['shared', shared], ['app-stdlib', stdlib], ['phone', phone]]) {
  describe(`bookmark folders (${name})`, () => {
    it('tidies paths', () => {
      expect(m.cleanFolder(' Work / /  Docs  ')).toBe('Work/Docs')
      expect(m.cleanFolder('a  b/c')).toBe('a b/c')
      expect(m.cleanFolder(null)).toBe('')
      expect(m.cleanFolder('/')).toBe('')
      expect(m.cleanFolder(Array.from({ length: 12 }, (_, i) => `f${i}`).join('/')).split('/')).toHaveLength(10)
      expect(m.cleanFolder('x'.repeat(150))).toHaveLength(100)
    })

    it('names parents and children', () => {
      expect(m.parentFolder('Work/Docs')).toBe('Work')
      expect(m.parentFolder('Work')).toBe('')
      expect(m.folderName('Work/Docs')).toBe('Docs')
      expect(m.inFolder('Work/Docs', 'Work')).toBe(true)
      expect(m.inFolder('Workshop', 'Work')).toBe(false)
      expect(m.inFolder('anything', '')).toBe(true)
    })

    it('lists every folder with its parents', () => {
      expect(m.allFolders(list)).toEqual(['play', 'Work', 'Work/Docs', 'Work/Docs/Old'])
    })

    it('shows one folder at a time', () => {
      const top = m.folderView(list, '')
      expect(top.folders).toEqual([
        { path: 'play', name: 'play', count: 1 },
        { path: 'Work', name: 'Work', count: 3 },
      ])
      expect(top.bookmarks.map((b) => b.title)).toEqual(['Alpha', 'Zeta'])
      const work = m.folderView(list, 'Work')
      expect(work).toMatchObject({ path: 'Work', name: 'Work', parent: '' })
      expect(work.folders).toEqual([{ path: 'Work/Docs', name: 'Docs', count: 2 }])
      expect(work.bookmarks.map((b) => b.title)).toEqual(['Doc'])
      expect(m.folderView(list, 'Gone')).toMatchObject({ folders: [], bookmarks: [] })
    })

    it('gives a trail', () => {
      expect(m.folderTrail('Work/Docs')).toEqual([
        { path: '', name: '' },
        { path: 'Work', name: 'Work' },
        { path: 'Work/Docs', name: 'Docs' },
      ])
    })

    it('renames and moves a folder with everything in it', () => {
      expect(m.moveFolderError('Work', 'Work/Docs/Work')).toMatch(/inside itself/)
      expect(m.moveFolderError('Work', '')).toMatch(/name/)
      expect(m.moveFolderError('Work', 'Jobs')).toBe(null)
      expect(m.moveFolderPlan(list, 'Work/Docs', 'Archive/Docs').map((b) => [b.title, b.folder])).toEqual([
        ['Spec', 'Archive/Docs'],
        ['Draft', 'Archive/Docs/Old'],
      ])
      expect(m.movedFolder('Workshop', 'Work', 'Jobs')).toBe('Workshop')
    })

    it('removing a folder moves its contents up', () => {
      expect(m.removeFolderPlan(list, 'Work/Docs').map((b) => [b.title, b.folder])).toEqual([
        ['Spec', 'Work'],
        ['Draft', 'Work/Old'],
      ])
      expect(m.removeFolderPlan(list, 'play').map((b) => [b.title, b.folder])).toEqual([['Game', '']])
      expect(m.removeFolderPlan(list, '')).toEqual([])
    })
  })
}
