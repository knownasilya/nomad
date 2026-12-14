// Websites' passwords that Nomad keeps on this computer (bg/passwords/store.ts, #303, ADR-0056),
// for My Library → Passwords. list() never carries a password; reveal() is My Library's Show and
// Copy, and only nomad://library may call it.
export default {
  getStatus: 'promise', // -> { ok, reason }: whether this computer can keep passwords encrypted
  list: 'promise', // -> [{ id, origin, host, username, createdAt, updatedAt, lastUsedAt }]
  reveal: 'promise', // (id) -> the password (nomad://library only)
  remove: 'promise', // (id)
  neverList: 'promise', // -> [origin]: sites Nomad never offers to save a password for
  setNever: 'promise', // (origin, on)
  getOfferSave: 'promise', // -> boolean
  setOfferSave: 'promise', // (on)
  watch: 'readable', // 'changed'
};
