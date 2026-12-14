// nomad/shared/ai-bridge.mjs
//
// The canonical wire protocol for the AI Bridge (ADR-0013), shared byte-for-byte by BOTH
// runtimes: the desktop app (app/bg/hyper/ai-bridge.ts) and the mobile backend
// (mobile/backend/lib/ai-bridge.mjs). Like fs-core.mjs this module has NO bare imports —
// the app and mobile keep separate node_modules and run on two engines, so each side imports
// this by relative path and injects its own already-resolved deps (`b4a`, and a
// hypercore-crypto-shaped `crypto` with sign/verify/randomBytes). See fs-core.mjs for the
// full rationale on dependency injection + version parity.
//
// The Bridge is a single Protomux channel (protocol `nomad/ai-bridge`) carrying JSON frames.
// It is request/response + streaming and holds NO persisted state: the AI Client owns the
// transcript and ships the full message history in every `request` frame; the AI Provider runs
// one turn and forgets (ADR-0013 §5).
//
// ── Lifecycle over one channel ────────────────────────────────────────────────
//   Client → HELLO { v }
//   Provider → CHALLENGE { nonce }              (only if opted in to serve; else UNAVAILABLE)
//   Client → AUTH { deviceKey, signature }      (signature over the nonce by the Vault writer key)
//   Provider → READY { model } | DENIED { reason }
//   Client → REQUEST { id, messages, opts }     (id-multiplexed; several may be in flight)
//   Provider → CHUNK { id, text } | TOOL { id, event } | REASONING { id, text }
//                                             (an older Client drops REASONING, like any frame it
//                                             doesn't know; an older Provider never sends it)
//   Provider → PROMPT { id, permission, request?, similar?, wider?, doing? } ↔ Client → PROMPT_RESULT { id, allow }
//                                             (reverse consent; `request` is the URL, method and
//                                             body an aiSendData prompt names, egress.mjs
//                                             requestPreview, or the Linux command an aiLinuxRun
//                                             prompt shows, kind 'linux', for a Client whose
//                                             REQUEST said linuxPrompt, or the sizes an
//                                             aiLinuxGrow prompt asks for, kind 'linuxGrow', for
//                                             one that said linuxGrowPrompt too; `similar` labels a box that makes
//                                             the yes last longer, and a yes with it ticked is
//                                             allow: 'similar'. `wider` labels a second, wider choice
//                                             beside it (all Linux commands, where `similar` is the
//                                             commands like this one): a yes with it is
//                                             allow: 'wider'. An older Client shows only `similar`.
//                                             `doing` is the assistant's few words on what it
//                                             is doing (ADR-0055), shown first. See promptAnswer.)
//   Provider → DONE { id } | ERROR { id, message }   (terminal for that id)
//   Client → CANCEL { id }                      (abort an in-flight turn)
//   Client → STEER { id, steerId, text }        (a message the user sent while the turn runs; the
//                                             Provider's loop reads it at its next step)
//   Client → UNSTEER { id, steerId }            (take it back, if the loop hasn't read it yet)
//   Client → STEER_NOW { id, steerId }          (send it now: stop the model call in flight; an
//                                             older Provider drops it and reads it next step)
//   Client → RUNTIMES { id }                    (which runtimes and models can you answer with?)
//   Provider → RUNTIMES_RESULT { id, device, active, model, runtimes: [{ id, name, kind, available,
//                                models, labels, model }] }  (runtimes null: can't say. An older Provider
//                                drops RUNTIMES, so the Client gives up after a few seconds. A REQUEST's
//                                opts.runtimeId then picks one of them for a personal turn, #312.)
//   Provider → STEERED { id, ids, texts }       (the loop read these; sent before that turn's DONE)
//                                             An older Provider drops STEER, so the Client sends
//                                             a message that got no STEERED as the next turn.
// ──────────────────────────────────────────────────────────────────────────────

export const AI_BRIDGE_PROTOCOL = 'nomad/ai-bridge';
export const AI_BRIDGE_VERSION = 1;

// Frame type tags. Kept as short string constants so both runtimes reference the same names.
export const FRAME = Object.freeze({
  HELLO: 'hello',
  CHALLENGE: 'challenge',
  AUTH: 'auth',
  READY: 'ready',
  DENIED: 'denied',
  UNAVAILABLE: 'unavailable',
  REQUEST: 'request',
  CHUNK: 'chunk',
  TOOL: 'tool',
  REASONING: 'reasoning', // the model's reasoning text, streamed like CHUNK (AG-UI's REASONING_MESSAGE_CONTENT)
  PROMPT: 'prompt',
  PROMPT_RESULT: 'promptResult',
  DONE: 'done',
  ERROR: 'error',
  CANCEL: 'cancel',
  HEARTBEAT: 'heartbeat', // Provider → Client keepalive while a turn is in flight (model load / slow first token)
  STEER: 'steer', // Client → Provider: steer the running turn (app/bg/ai/steering.mjs)
  UNSTEER: 'unsteer', // Client → Provider: take back a steer the loop hasn't read
  STEER_NOW: 'steerNow', // Client → Provider: deliver a steer now, stopping the model call in flight
  STEERED: 'steered', // Provider → Client: the loop read these steers
  RUNTIMES: 'runtimes', // Client → Provider: list the runtimes and models it can answer with
  RUNTIMES_RESULT: 'runtimesResult', // Provider → Client: the list (or runtimes: null)
});

// The frame a Client sends for request `id` when the user steers it: m is { type: 'steer', id,
// text } | { type: 'unsteer', id } | { type: 'now', id } (app/bg/ai/steering.mjs forward()).
export function steerFrame(id, m) {
  if (m.type === 'steer') return { t: FRAME.STEER, id, steerId: m.id, text: m.text };
  if (m.type === 'now') return { t: FRAME.STEER_NOW, id, steerId: m.id };
  return { t: FRAME.UNSTEER, id, steerId: m.id };
}

// A PROMPT_RESULT's `allow` as the Provider takes it: 'similar' (the user ticked the prompt's
// longer-yes box) only when the PROMPT offered one (`offered`), 'wider' (its wider choice) only when
// it offered that too (`widerOffered`), else true or false. An older Client sends a plain boolean.
export function promptAnswer(allow, offered, widerOffered = false) {
  if (allow === 'wider') return offered && widerOffered ? 'wider' : true;
  if (allow === 'similar') return offered ? 'similar' : true;
  return allow === true;
}

// The single Protomux message slot carries these frames as JSON bytes. Encode/decode are the
// ONLY place the wire bytes are produced, so both runtimes stay in lockstep.
export function encodeFrame(b4a, frame) {
  return b4a.from(JSON.stringify(frame));
}

// Returns the parsed frame, or null on malformed input (a peer must never crash the channel on
// a bad frame — it drops it, exactly like the autobase-control channel).
export function decodeFrame(b4a, buf) {
  try {
    const obj = JSON.parse(b4a.toString(buf));
    if (obj && typeof obj.t === 'string') return obj;
    return null;
  } catch {
    return null;
  }
}

// Auth handshake (ADR-0013 §2): the Provider proves nothing; the Client proves it is a member
// of the Provider's Vault writer set by signing a fresh Provider-issued nonce with its Vault
// writer keypair (the same `local` core keypair it registered during pairing). A random
// public-Drive peer can open the channel but cannot produce this signature.

// Provider side: mint a fresh challenge. `nonce` is raw bytes; `nonceHex` travels in the frame.
export function makeChallenge(crypto, bytes = 32) {
  const nonce = crypto.randomBytes(bytes);
  return { nonce, nonceHex: bufToHex(nonce) };
}

// Client side: sign the Provider's nonce with this Device's Vault writer secret key.
export function signChallenge(crypto, b4a, nonceHex, secretKey) {
  const nonce = b4a.from(nonceHex, 'hex');
  return bufToHex(crypto.sign(nonce, secretKey));
}

// Provider side: verify the Client's signature over the nonce WE issued, by the public key it
// claims (`deviceKeyHex`). Membership (deviceKeyHex ∈ Vault writer set) is checked separately by
// the caller — this only proves the peer holds that key's secret.
export function verifyChallenge(crypto, b4a, nonceHex, signatureHex, deviceKeyHex) {
  try {
    const nonce = b4a.from(nonceHex, 'hex');
    const sig = b4a.from(signatureHex, 'hex');
    const pub = b4a.from(deviceKeyHex, 'hex');
    if (sig.length !== 64 || pub.length !== 32) return false;
    return crypto.verify(nonce, sig, pub);
  } catch {
    return false;
  }
}

function bufToHex(buf) {
  // b4a-agnostic: Buffer/Uint8Array both work with this. Avoids importing b4a just for hex.
  let s = '';
  for (let i = 0; i < buf.length; i++) s += buf[i].toString(16).padStart(2, '0');
  return s;
}
