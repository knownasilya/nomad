// nomad.objects: durable objects in the page's own collaborative drive (shared/objects.mjs).
export default {
  read: 'promise', // (name) -> { ready, error, state, version }
  call: 'promise', // (name, action, args) -> { id, seq, applied, error? }
  info: 'promise', // (name) -> { name, ready, error, writable, host, messages, applied, alarms, rejected, peers, writersOnline }
  createEventStream: 'readable', // (name) 'change' { version }
};
