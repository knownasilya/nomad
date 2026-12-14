// The experimental Linux machine (bg/machines, ADR-0050). Settings turns it on, sizes it and manages
// its files; the drive terminal runs commands in it.
export default {
  status: 'promise', // -> { enabled, net, state, error, progress, version, distro, running, diskBytes,
  //    resources, limits, current, restartPending, diskSize, containers, ports }
  resize: 'promise', // ({ memoryMiB?, cpus?, diskGiB? }) -> status; Settings only, the disk only grows
  usage: 'promise', // -> { running, sampleMs, historyMs, cpus, history: [{ at, cpu, cpus, memoryUsedMiB,
  //    memoryTotalMiB, diskUsedMiB, diskTotalMiB }] }; Settings only
  setup: 'promise', // download the runtime (once the setting is on)
  stop: 'promise',
  stopContainers: 'promise', // -> number stopped; the containers `docker` started (Settings only)
  reset: 'promise', // wipe what was installed in it
  removeFiles: 'promise', // stop it and delete everything it downloaded and kept
  run: 'readable', // (command, { cwd }) -> 'out' { stream, text }, then 'done' { exitCode, … }
  watch: 'readable', // 'changed' when its state changes, 'usage' on each new read of what it uses
};
