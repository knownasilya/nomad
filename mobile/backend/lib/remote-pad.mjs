// This phone as a remote and a game controller for one of the user's computers (ADR-0064): the link
// of shared/note-live.mjs on a protocol of its own, with the frames of shared/remote-pad.mjs. The
// computer's side is app/bg/ui/phone-remote.ts, the screen components/Remote.tsx.
//
//   Remote.tsx ── RPC_REMOTE ── here ── nomad/remote-pad ── the computer

import { REMOTE, REMOTE_PROTOCOL, PAD_AGAIN_MS, decodeRemote, padFrame } from '../../../shared/remote-pad.mjs'

/**
 * makeLink(opts)  a link between the Vault's Devices (lib/live-notes.mjs vaultLink)
 * listDevices()   the Vault's Devices: [{ key, name, platform }]
 * ownName()       what the Vault calls this phone
 * emit(event)     to the UI: { kind: 'computers', computers } | { kind: 'rumble', ms, strong }
 */
export function createRemotePad ({ makeLink, listDevices, ownName, emit }) {
  const screens = new Map() // Device key -> its last SCREEN; only computers send one
  let using = null // the computer in use
  let held = padFrame()
  let again = null

  const link = makeLink({
    protocol: REMOTE_PROTOCOL,
    decodeOther: decodeRemote,
    hello: () => null,
    onPeer: (key, up) => {
      if (!up) {
        screens.delete(key)
        changed()
      } else if (key === using) use(key) // it came back
    },
    onFrame: (key, f) => {
      if (f.t === REMOTE.SCREEN) {
        screens.set(key, f)
        changed()
      } else if (f.t === REMOTE.RUMBLE && key === using) emit({ kind: 'rumble', ms: f.ms, strong: f.strong })
    }
  })

  function changed () {
    computers().then((list) => emit({ kind: 'computers', computers: list })).catch(() => {})
  }

  // The user's computers, those in reach first. `screen` is what each shows, null for one that is out
  // of reach or runs a Nomad from before this.
  async function computers () {
    const devices = (await listDevices()).filter((d) => d.platform !== 'mobile' && d.platform !== 'peer')
    return devices
      .map((d) => {
        const screen = screens.get(d.key) || null
        // The Vault's first computer may still be called that in its record.
        const name = d.name && d.name !== 'This device' ? d.name : screen?.name || 'Your computer'
        return { key: d.key, name, screen }
      })
      .sort((a, b) => (b.screen ? 1 : 0) - (a.screen ? 1 : 0))
  }

  async function use (key) {
    if (using && using !== key) leave()
    using = key
    return link.send(key, { t: REMOTE.USE, name: await ownName() })
  }

  function leave () {
    clearInterval(again)
    again = null
    held = padFrame()
    if (using) link.send(using, { t: REMOTE.BYE })
    using = null
  }

  function pad (state) {
    held = padFrame(state)
    const sent = !!using && link.send(using, held)
    // Said again while anything is held, so the computer knows the phone is still there.
    const busy = held.buttons.length || held.x || held.y || held.x2 || held.y2
    if (busy && !again) again = setInterval(() => { if (using) link.send(using, held) }, PAD_AGAIN_MS)
    else if (!busy && again) { clearInterval(again); again = null }
    return sent
  }

  // The UI's RPC_REMOTE.
  async function handle ({ action, key, pad: state, text, done, by }) {
    if (action === 'computers') return computers()
    if (action === 'use') return use(String(key || ''))
    if (action === 'leave') return leave()
    if (action === 'pad') return pad(state)
    if (!using) return false
    if (action === 'text') return link.send(using, { t: REMOTE.TEXT, text: String(text ?? ''), done: !!done })
    if (action === 'say') return link.send(using, { t: REMOTE.SAY, text: String(text ?? '') })
    if (action === 'volume') return link.send(using, { t: REMOTE.VOLUME, by })
    if (action === 'tv') return link.send(using, { t: REMOTE.TV })
    throw new Error('Unknown remote action: ' + action)
  }

  return {
    install: () => link.install(),
    reset () { leave(); screens.clear(); link.reset() },
    handle
  }
}
