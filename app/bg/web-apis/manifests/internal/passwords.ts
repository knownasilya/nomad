// Websites' passwords that Nomad keeps (bg/passwords/store.ts, #303, ADR-0056) and syncs with the
// user's other computers (bg/lib/sealed-sync.ts),
// for My Library → Passwords. list() never carries a password; reveal() and copy() are My Library's Show
// and Copy, and only nomad://library may call them.
export default {
  getStatus: 'promise', // -> { ok, reason }: whether this computer can keep passwords encrypted
  list: 'promise', // -> [{ id, origin, host, username, createdAt, updatedAt, lastUsedAt }]
  reveal: 'promise', // (id) -> the password, after Touch ID where the Mac asks (nomad://library only)
  copy: 'promise', // (id): puts the password on the clipboard, after Touch ID where the Mac asks (nomad://library only)
  update: 'promise', // (id, { site, username, password? }) -> the login: My Library's Edit; no password keeps the saved one (nomad://library only)
  remove: 'promise', // (id)
  neverList: 'promise', // -> [origin]: sites Nomad never offers to save a password for
  setNever: 'promise', // (origin, on)
  getOfferSave: 'promise', // -> boolean
  setOfferSave: 'promise', // (on)
  getTouchId: 'promise', // -> { mac, available, on }
  setTouchId: 'promise', // (on): turning it off asks for Touch ID
  getSync: 'promise', // -> { on, state, computers, at }: passwords, passkeys and Secrets synced with the user's other computers
  setSync: 'promise', // (on) -> the same (nomad://library only)
  watch: 'readable', // 'changed': a password, a Never site or the sync's status
};
