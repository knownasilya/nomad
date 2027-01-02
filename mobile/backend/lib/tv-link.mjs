// The TV's side of linking with a short code (shared/tv-link.mjs, ADR-0065): a code to show, and the
// invite the user's computer sends once they type it there. `pair(invite)` is the pairing every
// Device goes through (lib/vault.mjs pairDevice); the computer approves this Device as it asks.

import { createMeeting, keysOf, makeCode, showCode, CODE_MS } from '../../../shared/tv-link.mjs'

/**
 * deviceKey()   this Device's Vault writer key, hex (lib/vault.mjs localKeyOf)
 * randomBytes   (n) -> bytes
 * lib           { Protomux, c, b4a, sodium }
 */
export function createTvLink ({ swarm, deviceKey, pair, randomBytes, lib, now = () => Date.now() }) {
  let meeting = null
  let shown = null // { code, until }
  let turn = 0
  let pairing = false

  async function stop () {
    turn++
    shown = null
    const m = meeting
    meeting = null
    await m?.close()
  }

  return {
    // The code to show, as K7QP-2MXD-9RTA, and how long it lasts. The same one until then.
    async code (name) {
      if (pairing || (shown && shown.until > now())) return { code: shown ? showCode(shown.code) : '', ms: shown ? Math.max(0, shown.until - now()) : 0, pairing }
      await stop()
      const mine = ++turn
      const code = makeCode(randomBytes)
      const [{ topic, key }, own] = await Promise.all([keysOf(code, lib), deviceKey()])
      if (mine !== turn) return this.code(name)
      shown = { code, until: now() + CODE_MS }
      meeting = createMeeting({
        swarm,
        role: 'tv',
        topic,
        key,
        lib,
        hello: () => ({ t: 'tv', key: own, name }),
        onFrame: (f) => {
          if (f.t !== 'invite' || pairing) return
          pairing = true
          Promise.resolve(pair(f.invite, name))
            .catch((err) => console.log('[tv-link] pairing failed', err && err.message))
            .finally(() => { pairing = false; stop() })
        }
      })
      return { code: showCode(code), ms: CODE_MS, pairing }
    },
    stop
  }
}
