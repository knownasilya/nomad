// The other end of the phone as a remote (ADR-0064, lib/remote-pad.mjs), on a TV running this app
// (ADR-0065): what the user's phones press and type goes to the page on the TV, as desktop's
// app/bg/ui/phone-remote.ts sends it to the page in front.
//
//   the phone ── nomad/remote-pad ── here ── RPC_REMOTE_EVENT ── components/TvMode.tsx ── the page

import { REMOTE, REMOTE_PROTOCOL, PAD_SILENT_MS, decodeRemote, gamepadShape, newlyPressed, padFrame, screenFrame } from '../../../shared/remote-pad.mjs'

/**
 * makeLink(opts)  a link between the Vault's Devices (lib/live-notes.mjs vaultLink)
 * ownName()       what the Vault calls this TV
 * emit(event)     to the UI: { kind: 'phone', name } a phone is in use now | { kind: 'pad', id, pad, pressed }
 *                 | { kind: 'gone', id } | { kind: 'text', text, done } | { kind: 'volume', by } | { kind: 'tv' }
 *                 | { kind: 'say', text } for TV mode to do
 */
export function createRemoteScreen ({ makeLink, ownName, emit }) {
  const phones = new Map() // Device key -> { name, pad, at }
  let now = { screen: 'tv', title: '', field: null }
  let silent = null

  const link = makeLink({
    protocol: REMOTE_PROTOCOL,
    decodeOther: decodeRemote,
    hello: () => null,
    onPeer: (key, up) => (up ? greet(key) : leave(key)),
    onFrame
  })

  async function greet (key) {
    link.send(key, screenFrame({ ...now, name: await ownName().catch(() => 'TV') }))
  }

  function onFrame (key, f) {
    if (f.t === REMOTE.BYE) return leave(key)
    let phone = phones.get(key)
    if (!phone) {
      if (f.t !== REMOTE.USE) return
      phone = { name: f.name, pad: padFrame(), at: Date.now() }
      phones.set(key, phone)
      emit({ kind: 'phone', name: f.name })
      if (!silent) silent = setInterval(letGo, 1000)
    }
    if (f.t === REMOTE.USE) greet(key)
    else if (f.t === REMOTE.TV) emit({ kind: 'tv' })
    else if (f.t === REMOTE.TEXT) emit({ kind: 'text', text: f.text, done: f.done })
    else if (f.t === REMOTE.SAY) emit({ kind: 'say', text: f.text })
    else if (f.t === REMOTE.VOLUME) emit({ kind: 'volume', by: f.by })
    else if (f.t === REMOTE.PAD) {
      const pressed = newlyPressed(phone.pad.buttons, f.buttons)
      phone.pad = f
      phone.at = Date.now()
      if (pressed.includes('home')) emit({ kind: 'tv' })
      give(key, phone, pressed)
    }
  }

  function give (key, { name, pad }, pressed = []) {
    emit({ kind: 'pad', id: key, pad: gamepadShape({ ...pad, id: key, name, buttons: pad.buttons.filter((b) => b !== 'home') }), pressed })
  }

  // A phone not heard from holds nothing: its screen went off, or it's out of reach.
  function letGo () {
    for (const [key, phone] of phones) {
      if (Date.now() - phone.at > PAD_SILENT_MS && (phone.pad.buttons.length || phone.pad.x || phone.pad.y)) {
        phone.pad = padFrame()
        give(key, phone)
      }
    }
  }

  function leave (key) {
    if (!phones.delete(key)) return
    emit({ kind: 'gone', id: key })
    if (!phones.size) { clearInterval(silent); silent = null }
  }

  return {
    install: () => link.install(),
    reset () { for (const key of [...phones.keys()]) leave(key); link.reset() },
    // The UI's RPC_REMOTE. 'screen': what is on the TV now. 'again': another page is in front and
    // knows nothing of the phones yet. 'rumble': a game shakes one's controller.
    async handle ({ action, screen, title, field, id, ms, strong }) {
      if (action === 'screen') {
        now = { screen, title, field }
        for (const key of phones.keys()) await greet(key)
        return true
      }
      if (action === 'again') { for (const [key, phone] of phones) give(key, phone); return true }
      if (action === 'rumble') return link.send(String(id), { t: REMOTE.RUMBLE, ms, strong })
      throw new Error('This is a TV, not a remote')
    }
  }
}
