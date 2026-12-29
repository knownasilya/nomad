// Whether the keychain gives Nomad its key (app/bg/lib/keychain.ts). On a Mac, a Deny on the
// "Nomad Safe Storage" prompt leaves safeStorage saying it's available while every encrypt fails
// until a restart; the check catches that and says what to do.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({ safeStorage: {} }))
const { check, reasonFor, resetForTests } = await import('../../app/bg/lib/keychain.ts')

const storage = (o = {}) => ({
  isAsyncEncryptionAvailable: vi.fn(async () => true),
  encryptStringAsync: vi.fn(async () => Buffer.from('v10…')),
  ...o
})

beforeEach(() => resetForTests())

describe('keychain check', () => {
  it('is ok when the keychain encrypts', async () => {
    const s = storage()
    expect(await check(s, 'darwin')).toEqual({ kind: 'ok', platform: 'darwin' })
  })

  it('catches a keychain that says it is available but gives no key', async () => {
    const s = storage({ encryptStringAsync: vi.fn(async () => { throw new Error('Error while encrypting the text provided to safeStorage.encryptStringAsync.') }) })
    const c = await check(s, 'darwin')
    expect(c.kind).toBe('denied')
    const reason = reasonFor(c, 'passwords')
    expect(reason).toMatch(/Quit Nomad and open it again/)
    expect(reason).toMatch(/Always Allow/)
    expect(reason).toMatch(/sync passwords/)
  })

  it('asks the keychain once a process: the answer lasts until a restart', async () => {
    const s = storage()
    await check(s, 'darwin')
    await check(s, 'darwin')
    expect(s.encryptStringAsync).toHaveBeenCalledTimes(1)
  })

  it('counts Linux’s basic_text backend as no keychain, and asks again later', async () => {
    const s = storage({ getSelectedStorageBackend: () => 'basic_text' })
    const c = await check(s, 'linux')
    expect(c.kind).toBe('none')
    expect(s.encryptStringAsync).not.toHaveBeenCalled()
    expect(reasonFor(c, 'secrets')).toMatch(/secrets can’t be saved here/)
    expect(reasonFor(c, 'passkeys')).toMatch(/can’t keep passkeys here/)
    await Promise.resolve()
    s.getSelectedStorageBackend = () => 'gnome_libsecret'
    expect((await check(s, 'linux')).kind).toBe('ok')
  })

  it('no reason when all is well', () => {
    expect(reasonFor({ kind: 'ok', platform: 'darwin' }, 'passwords')).toBe(null)
  })
})
