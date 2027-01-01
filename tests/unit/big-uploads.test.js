// A big File written with nomad.fs, in pieces (ADR-0018): desktop's staged uploads and the page side
// that sends them (app/bg/lib/staged-uploads.ts, fg/fs.ts), the phone's (page-uploads.mjs, NOMAD_SHIM).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'

let temp
vi.mock('electron', () => ({ app: { getPath: () => temp } }))

const { createUploads, MAX_PIECE_BYTES } = await import('../../app/bg/lib/staged-uploads')
const { createPageUploads } = await import('../../mobile/backend/lib/page-uploads.mjs')
const { NOMAD_SHIM } = await import('../../mobile/lib/types.ts')

beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-')) })
afterEach(() => { fs.rmSync(temp, { recursive: true, force: true }) })

const page = (id) => ({ sender: { id } })
const bytes = (n) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31) % 251))

describe('desktop uploads in pieces', () => {
  it('puts the pieces together and deletes the file after', async () => {
    const up = createUploads('t')
    const data = bytes(1000)
    const id = await up.begin(page(1), 1000, { url: 'hyper://x/' })
    await up.piece(page(1), id, { start: 0, data: new Uint8Array(data.subarray(0, 600)) })
    await up.piece(page(1), id, { start: 600, data: data.subarray(600) })
    let file
    await up.finish(page(1), id, async (f) => {
      file = f.file
      expect(f).toMatchObject({ bytes: 1000, extra: { url: 'hyper://x/' } })
      expect(fs.readFileSync(f.file).equals(data)).toBe(true)
    })
    expect(fs.existsSync(file)).toBe(false)
    await expect(up.finish(page(1), id, async () => {})).rejects.toThrow(/stopped/)
  })

  it('refuses another page, a gap, too many bytes and a file with a part missing', async () => {
    const up = createUploads('t')
    const id = await up.begin(page(1), 10, null)
    await expect(up.piece(page(2), id, { start: 0, data: bytes(1) })).rejects.toThrow(/stopped/)
    await up.abort(page(2), id)
    await expect(up.piece(page(1), id, { start: 5, data: bytes(1) })).rejects.toThrow(/went missing/)
    await up.piece(page(1), id, { start: 0, data: bytes(4) })
    const use = vi.fn()
    await expect(up.finish(page(1), id, use)).rejects.toThrow(/didn’t arrive/)
    expect(use).not.toHaveBeenCalled()

    const over = await up.begin(page(1), 10, null)
    await expect(up.piece(page(1), over, { start: 0, data: bytes(11) })).rejects.toThrow(/changed/)
    const big = await up.begin(page(1), 1e9, null)
    await expect(up.piece(page(1), big, { start: 0, data: Buffer.alloc(MAX_PIECE_BYTES + 1) })).rejects.toThrow(/changed/)
    for (const size of [-1, 1.5, NaN, '5', undefined]) await expect(up.begin(page(1), size, null)).rejects.toThrow(/size/)
    expect(fs.readdirSync(path.join(temp, 't'))).toEqual([])
  })
})

describe('nomad.fs.writeFile with a File on desktop', () => {
  async function surface (fail) {
    const calls = []
    const api = {}
    const rpc = {
      importAPI (_n, manifest) {
        for (const k of Object.keys(manifest)) {
          api[k] = async (...args) => {
            calls.push([k, ...args])
            if (k === fail) throw new Error('no room')
            return k === 'beginUpload' ? 'u1' : undefined
          }
        }
        return api
      }
    }
    globalThis.location = { protocol: 'hyper:', href: 'hyper://abc/', hostname: 'abc' }
    globalThis.window = { location: globalThis.location }
    const { setup } = await import('../../app/bg/web-apis/fg/fs')
    return { fsApi: setup(rpc), calls }
  }

  it('sends a small one in one call, and text as before', async () => {
    const { fsApi, calls } = await surface()
    await fsApi.writeFile('hyper://abc/a.bin', new Blob([bytes(5)]), { metadata: { a: '1' } })
    expect(calls[0].slice(0, 2)).toEqual(['writeFile', 'hyper://abc/a.bin'])
    expect(Array.from(calls[0][2])).toEqual([...bytes(5)])
    expect(calls[0][3]).toEqual({ metadata: { a: '1' }, encoding: 'binary' })
    await fsApi.drive('hyper://abc/').put('/t.txt', 'hi', 'utf8')
    expect(calls[1]).toEqual(['put', 'hyper://abc/t.txt', 'hi', 'utf8'])
  })

  it('sends a big one in pieces, in order', async () => {
    const { fsApi, calls } = await surface()
    const size = MAX_PIECE_BYTES * 2 + 7
    await fsApi.drive('hyper://abc/').writeFile('/film.mp4', new Blob([Buffer.alloc(size, 3)]))
    expect(calls.map((c) => c[0])).toEqual(['beginUpload', 'uploadPiece', 'uploadPiece', 'uploadPiece', 'finishUpload'])
    expect(calls[0].slice(1, 3)).toEqual(['hyper://abc/film.mp4', size])
    expect(calls.slice(1, 4).map((c) => [c[2], c[3].length])).toEqual([[0, MAX_PIECE_BYTES], [MAX_PIECE_BYTES, MAX_PIECE_BYTES], [MAX_PIECE_BYTES * 2, 7]])
  })

  it('stops and says why when a piece fails', async () => {
    const { fsApi, calls } = await surface('uploadPiece')
    await expect(fsApi.writeFile('hyper://abc/f', new Blob([Buffer.alloc(MAX_PIECE_BYTES + 1)]))).rejects.toThrow('no room')
    expect(calls.at(-1)).toEqual(['abortUpload', 'u1'])
  })
})

describe('the same on the phone', () => {
  // The page's shim, its calls answered by the phone's upload store as backend.mjs does.
  function phone () {
    const store = createPageUploads({ fs, dir: path.join(temp, 'page-uploads') })
    const sent = []
    const written = []
    const handle = async ({ method, url, args }) => {
      if (method === 'beginUpload') return store.begin(url, args[0], args[1])
      if (method === 'uploadPiece') return store.piece(url, args[0], args[1], args[2])
      if (method === 'abortUpload') return store.abort(url, args[0])
      if (method === 'finishUpload') {
        return store.finish(url, args[0], async ({ chunks, size, opts }) => {
          const got = []
          for await (const c of chunks) got.push(c)
          written.push({ url, data: Buffer.concat(got), size, opts })
          return true
        })
      }
      return true
    }
    class FileReader {
      readAsDataURL (blob) {
        blob.arrayBuffer().then((b) => { this.result = 'data:;base64,' + Buffer.from(b).toString('base64'); this.onload() })
      }
    }
    const window = {
      __nomadPage: { key: 'ab'.repeat(32) },
      ReactNativeWebView: {
        postMessage (s) {
          const { payload } = JSON.parse(s)
          sent.push(payload)
          handle(payload).then((value) => window.__nomadResolve(payload.id, { ok: true, value }), (err) => window.__nomadResolve(payload.id, { ok: false, error: err.message }))
        }
      }
    }
    vm.runInNewContext(NOMAD_SHIM, { window, location: { href: 'http://127.0.0.1:1/', pathname: '/', search: '' }, EventTarget, Event, Blob, FileReader, ArrayBuffer, Uint8Array, Promise, Object, JSON, Error, TypeError, String, Math, Symbol, Array, Date, atob, btoa })
    return { nomad: window.nomad, sent, written }
  }

  it('writes a big file as it is, and leaves nothing behind', async () => {
    const { nomad, sent, written } = phone()
    const data = bytes(2_000_001)
    await nomad.fs.writeFile('/film.mp4', new Blob([data]), { draft: false })
    expect(sent.map((p) => p.method)).toEqual(['beginUpload', 'uploadPiece', 'uploadPiece', 'uploadPiece', 'finishUpload'])
    expect(written).toHaveLength(1)
    expect(written[0].data.equals(data)).toBe(true)
    expect(written[0].opts).toEqual({ draft: false })
    expect(fs.readdirSync(path.join(temp, 'page-uploads'))).toEqual([])
  })

  it('sends small files and bytes as base64, and text as it is', async () => {
    const { nomad, sent } = phone()
    await nomad.fs.put('/a.bin', new Blob([bytes(4)]))
    await nomad.fs.writeFile('/b.bin', new Uint8Array(bytes(4)), 'binary')
    await nomad.fs.writeFile('/c.txt', 'hi', 'utf8')
    await nomad.fs.writeFile('/d.txt', '')
    const b64 = bytes(4).toString('base64')
    expect(sent.map((p) => p.args)).toEqual([[b64, { encoding: 'base64' }], [b64, { encoding: 'base64' }], ['hi', { encoding: 'utf8' }], ['', {}]])
  })

  it('belongs to the file it began for', async () => {
    const store = createPageUploads({ fs, dir: path.join(temp, 'p') })
    const id = store.begin('hyper://a/x', 3)
    expect(() => store.piece('hyper://b/x', id, 0, 'AAAA')).toThrow(/stopped/)
    store.abort('hyper://b/x', id)
    expect(store.piece('hyper://a/x', id, 0, 'AAAA')).toBe(3)
    expect(() => store.piece('hyper://a/x', id, 3, 'AAAA')).toThrow(/changed/)
    expect(fs.readdirSync(path.join(temp, 'p'))).toEqual([])
  })
})
