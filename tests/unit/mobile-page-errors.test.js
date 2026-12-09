// What the phone's web tab says when a page doesn't load (mobile/lib/pageErrors.ts,
// components/PageError.tsx), and the Android build setting that lets it load http:// pages at all.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { describePageError, errorKind, errorName, displayHost, secureVersion } from '../../mobile/lib/pageErrors.ts'

describe('errorKind', () => {
  it('reads the Chromium name in an Android description', () => {
    expect(errorKind(-1, 'net::ERR_CLEARTEXT_NOT_PERMITTED')).toBe('cleartext')
    expect(errorKind(-2, 'net::ERR_NAME_NOT_RESOLVED')).toBe('notFound')
    expect(errorKind(-6, 'net::ERR_CONNECTION_REFUSED')).toBe('refused')
    expect(errorKind(-8, 'net::ERR_TIMED_OUT')).toBe('timeout')
    expect(errorKind(-1, 'net::ERR_INTERNET_DISCONNECTED')).toBe('offline')
    expect(errorKind(-11, 'net::ERR_CERT_DATE_INVALID')).toBe('certificate')
    expect(errorKind(-1, 'net::ERR_SSL_PROTOCOL_ERROR')).toBe('certificate')
    expect(errorKind(-9, 'net::ERR_TOO_MANY_REDIRECTS')).toBe('redirects')
    expect(errorKind(-1, 'net::ERR_BLOCKED_BY_RESPONSE')).toBe('blocked')
    expect(errorKind(-10, 'net::ERR_UNKNOWN_URL_SCHEME')).toBe('scheme')
    expect(errorKind(-1, 'net::ERR_SOMETHING_NEW')).toBe('other')
  })

  it('treats react-native-webview’s cancelled certificate as a certificate error', () => {
    expect(errorKind(1, 'SSL error: The certificate has expired')).toBe('certificate')
    expect(errorKind(3, 'SSL error: The certificate authority is not trusted')).toBe('certificate')
  })

  it('falls back to Android and iOS codes when there is no name', () => {
    expect(errorKind(-2, 'The host could not be found')).toBe('notFound')
    expect(errorKind(-8)).toBe('timeout')
    expect(errorKind(-1009, 'The Internet connection appears to be offline.')).toBe('offline')
    expect(errorKind(-1202, 'The certificate for this server is invalid.')).toBe('certificate')
    expect(errorKind(-1022)).toBe('cleartext')
    expect(errorKind(-1)).toBe('other')
    expect(errorKind()).toBe('other')
  })
})

describe('describePageError', () => {
  it('turns the cleartext error into words and offers https', () => {
    const v = describePageError({ url: 'http://link.tubi.tv/a/key_live', code: -1, description: 'net::ERR_CLEARTEXT_NOT_PERMITTED' })
    expect(v.kind).toBe('cleartext')
    expect(v.title).toBe('This page isn’t secure')
    expect(v.message).toContain('link.tubi.tv')
    expect(v.detail).toBe('ERR_CLEARTEXT_NOT_PERMITTED')
    expect(v.secureUrl).toBe('https://link.tubi.tv/a/key_live')
  })

  it('names the site, without www.', () => {
    const v = describePageError({ url: 'https://www.example.com/x', code: -2, description: 'net::ERR_NAME_NOT_RESOLVED' })
    expect(v.title).toBe('Can’t find this site')
    expect(v.message).toContain('example.com')
    expect(v.message).not.toContain('www.')
  })

  it('offers https only for an http page that https might fix', () => {
    expect(describePageError({ url: 'http://a.test/', description: 'net::ERR_CONNECTION_REFUSED' }).secureUrl).toBe('https://a.test/')
    expect(describePageError({ url: 'http://a.test/', description: 'net::ERR_TIMED_OUT' }).secureUrl).toBe('https://a.test/')
    expect(describePageError({ url: 'http://a.test/', description: 'net::ERR_INTERNET_DISCONNECTED' }).secureUrl).toBeNull()
    expect(describePageError({ url: 'http://a.test/', description: 'net::ERR_NAME_NOT_RESOLVED' }).secureUrl).toBeNull()
    expect(describePageError({ url: 'https://a.test/', description: 'net::ERR_CONNECTION_REFUSED' }).secureUrl).toBeNull()
  })

  it('never offers a way past a bad certificate', () => {
    const v = describePageError({ url: 'https://expired.test/', code: 1, description: 'SSL error: The certificate has expired' })
    expect(v.kind).toBe('certificate')
    expect(v.secureUrl).toBeNull()
    expect(v.detail).toBe('SSL error: The certificate has expired')
  })

  it('keeps a detail line when the WebView gives only a code', () => {
    expect(describePageError({ url: 'https://a.test/', code: -8 }).detail).toBe('Error -8')
    expect(describePageError({ url: 'https://a.test/' }).detail).toBe('')
  })

  it('always has a title, a message and a known icon', () => {
    const names = ['ERR_INTERNET_DISCONNECTED', 'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED', 'ERR_TIMED_OUT', 'ERR_CERT_INVALID', 'ERR_CLEARTEXT_NOT_PERMITTED', 'ERR_TOO_MANY_REDIRECTS', 'ERR_BLOCKED_BY_CLIENT', 'ERR_UNKNOWN_URL_SCHEME', 'ERR_FAILED']
    const glyphs = JSON.parse(readFileSync(new URL('../../mobile/node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/FontAwesome5Free.json', import.meta.url), 'utf8'))
    for (const n of names) {
      const v = describePageError({ url: 'https://a.test/', description: `net::${n}` })
      expect(v.title.length).toBeGreaterThan(0)
      expect(v.message.length).toBeGreaterThan(0)
      expect(glyphs[v.icon], v.icon).toBeDefined()
    }
  })
})

describe('helpers', () => {
  it('errorName finds the name with or without net::', () => {
    expect(errorName('net::ERR_TIMED_OUT')).toBe('ERR_TIMED_OUT')
    expect(errorName('ERR_TIMED_OUT')).toBe('ERR_TIMED_OUT')
    expect(errorName('The host could not be found')).toBeNull()
    expect(errorName()).toBeNull()
  })

  it('displayHost and secureVersion', () => {
    expect(displayHost('http://user@www.a.test:8080/p?q')).toBe('a.test')
    expect(displayHost('weird')).toBe('weird')
    expect(secureVersion('HTTP://a.test/x')).toBe('https://a.test/x')
    expect(secureVersion('https://a.test/')).toBeNull()
  })
})

describe('the Android build', () => {
  // Android refuses http:// in a WebView unless the app allows cleartext traffic, and a browser has
  // to open http:// pages (net::ERR_CLEARTEXT_NOT_PERMITTED on every one, 1.60.0).
  it('allows cleartext traffic', () => {
    const app = JSON.parse(readFileSync(new URL('../../mobile/app.json', import.meta.url), 'utf8'))
    const props = app.expo.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-build-properties')
    expect(props?.[1]?.android?.usesCleartextTraffic).toBe(true)
  })
})
