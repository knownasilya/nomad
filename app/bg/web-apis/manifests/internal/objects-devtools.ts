// Internal API for the objects devtools page (nomad://objects) and site info's Tools menu.
// nomad:// only.
export default {
  list: 'promise', // every object open (or kept) on this Device, with its info
  namesIn: 'promise', // (driveUrlOrKey) -> names of the drive's /objects/<name>.js
  inspect: 'promise', // (drive, name, upTo?) -> { info, code, error, entries, state, alarms, upTo, me }
  call: 'promise', // (drive, name, action, argsJson) -> { id, seq, applied, error? }
  fireAlarm: 'promise', // (drive, name, key) -> { id, seq, applied, error? }
  forget: 'promise', // (drive, name): stop keeping it running at start
  watch: 'readable', // 'changed' { drive, name }
};
