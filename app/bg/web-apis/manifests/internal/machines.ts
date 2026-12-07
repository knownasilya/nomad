// The experimental Linux machine (bg/machines, ADR-0050). Settings turns it on and manages its
// files; the drive terminal runs commands in it.
export default {
  status: 'promise', // -> { enabled, net, state, error, progress, version, distro, running, diskBytes }
  setup: 'promise', // download the runtime (once the setting is on)
  stop: 'promise',
  reset: 'promise', // wipe what was installed in it
  removeFiles: 'promise', // stop it and delete everything it downloaded and kept
  run: 'readable', // (command, { cwd }) -> 'out' { stream, text }, then 'done' { exitCode, … }
  watch: 'readable', // 'changed' when its state changes
};
