// Rules for a Drive's Draft (ADR-0012) that desktop (app/bg/hyper/drafts.js) and the phone
// (mobile/backend/lib/drafts.mjs) share. Tests: tests/unit/draft-rules.test.js.
//
// A staged file is kept inline in the Vault: its bytes as base64 inside a JSON record, which the
// Vault stores as base64 again, so one staged file is one Vault block of about 1.78 times its size.
// A peer can't replicate a block over 16 MB (secret-stream's atomic write limit), and one too big
// would stop the Vault syncing to the user's other Devices. So a staged file is at most
// MAX_STAGED_BYTES, any kind of file: text, pictures, models.

export const MAX_STAGED_BYTES = 8 * 1024 * 1024

/** @param {number} n */
function mb (n) {
  return `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`
}

/**
 * Why a file of `size` bytes can't be staged in a Draft, or '' when it can.
 * @param {number} size
 * @returns {string}
 */
export function stagedSizeError (size) {
  const n = Number(size) || 0
  if (n <= MAX_STAGED_BYTES) return ''
  return `That file is too large for a Draft (${mb(n)}; a Draft holds files up to ${mb(MAX_STAGED_BYTES)})`
}
