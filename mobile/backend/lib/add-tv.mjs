// Adds a TV from this phone (ADR-0065): the code it scanned from the TV's screen, or that was typed.
// Desktop does the same with its own pairing (app/bg/hyper/tv-link.ts). The phone only ever approves the
// one Device that proved it shows the code: its invite is made for that, and closed when it's done.

import BlindPairing from 'blind-pairing'
import z32 from 'z32'
import b4a from 'b4a'
import { addTv as link } from '../../../shared/tv-link.mjs'
import { addDevice } from './vault.mjs'

/**
 * vault     the opened Vault, which this phone can write
 * pairing   the phone's BlindPairing (lib/space-library.mjs pairingFor)
 * lib       { Protomux, c, b4a, sodium }
 */
export async function addTv (typed, { vault, swarm, pairing, lib, ...times }) {
  if (!vault.writable) throw new Error('This phone can’t write to your Vault yet. Keep your other device online until it syncs, then try again.')
  let member = null
  let wanted = null // { key, resolve, reject }
  const asked = [] // a request that came before the TV was expected

  async function answer (candidate, done) {
    try {
      await addDevice(vault, wanted.key, candidate.who)
      candidate.request.confirm({ key: vault.key, encryptionKey: vault.encryptionKey })
      wanted.resolve()
    } catch (err) {
      wanted.reject(err)
    }
    done()
  }

  try {
    return await link(typed, {
      swarm,
      lib,
      ...times,
      async invite () {
        const { invite, publicKey } = BlindPairing.createInvite(vault.key)
        member = pairing.addMember({
          discoveryKey: vault.discoveryKey,
          // blind-pairing sends the answer once this resolves.
          onadd: (request) => new Promise((resolve) => {
            let who
            try {
              request.open(publicKey)
              who = JSON.parse(b4a.toString(request.userData))
            } catch {
              return resolve() // one for another invite, which a computer answers
            }
            const candidate = { request, who }
            if (wanted && who.key === wanted.key) answer(candidate, resolve)
            else if (!wanted) asked.push([candidate, resolve])
            else resolve()
          })
        })
        return z32.encode(invite)
      },
      expect: (key) => new Promise((resolve, reject) => {
        wanted = { key, resolve, reject }
        for (const [candidate, done] of asked.splice(0)) candidate.who.key === key ? answer(candidate, done) : done()
      }),
      forget () {}
    })
  } finally {
    // After the answer has gone out.
    setTimeout(() => member?.close().catch(() => {}), 5000)
  }
}
