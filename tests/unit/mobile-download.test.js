import { describe, it, expect } from 'vitest'
import vm from 'node:vm'
import { PAGE_FILE_JS, failedText, imageToSave, linkToDownload, parsePageFile, savedText } from '../../mobile/lib/download'

const keyHex = 'ab'.repeat(32)
const drive = { port: 41234, keyHex }

describe('linkToDownload', () => {
  it('takes web addresses', () => {
    for (const href of ['https://example.com/report.pdf?v=2', 'http://example.com/a']) expect(linkToDownload(href)).toBe(href)
  })

  it("takes the tab's own drive, by either address", () => {
    expect(linkToDownload('http://127.0.0.1:41234/files/a.pdf', drive)).toBe('http://127.0.0.1:41234/files/a.pdf')
    expect(linkToDownload(`hyper://${keyHex}/files/a%20b.pdf`, drive)).toBe('http://127.0.0.1:41234/files/a%20b.pdf')
  })

  it('never takes another loopback port, another drive or another kind of link', () => {
    for (const href of [
      'http://127.0.0.1:41235/a', 'http://localhost/a', `hyper://${'cd'.repeat(32)}/a.pdf`, 'https://',
      'mailto:a@b.c', 'javascript:1', 'blob:https://example.com/1', 'file:///sdcard/a', 'data:', 'data:text/plain,hi', '', null, undefined, 3
    ]) expect(linkToDownload(href, drive)).toBe(null)
    expect(linkToDownload('http://127.0.0.1:41234/a')).toBe(null)
  })
})

describe('imageToSave', () => {
  it('also takes an inline image and the held one', () => {
    for (const src of ['data:', 'data:image/png;base64,AAAA', 'data:image/svg+xml,%3Csvg%3E', 'https://example.com/cat.jpg']) expect(imageToSave(src)).toBe(src)
    for (const src of ['data:text/html,hi', 'blob:https://example.com/1', 'http://127.0.0.1:41234/a.png']) expect(imageToSave(src)).toBe(null)
  })
})

describe('PAGE_FILE_JS', () => {
  const run = (contentType, href) => {
    const posted = []
    const window = { ReactNativeWebView: { postMessage: (m) => posted.push(JSON.parse(m)) } }
    vm.runInNewContext(PAGE_FILE_JS, { document: { contentType }, window, location: { href } })
    expect(posted).toHaveLength(1)
    expect(posted[0].type).toBe('page-file')
    return parsePageFile(posted[0], drive)
  }

  it('names a page that is a file', () => {
    expect(run('image/jpeg', 'https://example.com/cat')).toEqual({ src: 'https://example.com/cat', image: true })
    expect(run('image/svg+xml', 'http://127.0.0.1:41234/logo.svg')).toEqual({ src: 'http://127.0.0.1:41234/logo.svg', image: true })
    expect(run('video/mp4', 'https://example.com/a.mp4')).toEqual({ src: 'https://example.com/a.mp4', image: false })
  })

  it('says null on an ordinary page, so the menu item goes away', () => {
    expect(run('text/html', 'https://example.com/')).toBe(null)
    expect(run('application/xhtml+xml', 'https://example.com/')).toBe(null)
  })
})

describe('what the toast says', () => {
  it('says where it went', () => {
    expect(savedText({ name: 'cat.jpg', folder: 'Pictures/Nomad' }, true)).toBe('Image saved to Pictures/Nomad')
    expect(savedText({ name: 'a.pdf', folder: 'Download', done: false }, false)).toBe('Downloading a.pdf')
    expect(savedText({ name: 'a.pdf', folder: 'Download', done: true }, false)).toBe('a.pdf saved to Downloads')
  })

  it("shows the native side's reason, and no other error's text", () => {
    expect(failedText({ code: 'ERR_SAVE', message: 'The image is too big to save' }, true)).toBe('The image is too big to save')
    expect(failedText(new Error('java.net.UnknownHostException: x'), false)).toBe('Couldn’t download it')
    expect(failedText(null, true)).toBe('Couldn’t save the image')
  })
})
