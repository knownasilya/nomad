// The experimental Linux machines (bg/machines, ADR-0050). Settings turns them on, makes, sizes and
// manages them; the drive terminal runs commands in them. `id` is a machine's id; none is `main`.
export default {
  status: 'promise', // -> { enabled, state, error, progress, version, distro, defaultId, maxMachines,
  //    memoryBudgetMiB, diskBytes, machines: [{ id, name, isDefault, net, state, error, running, resources,
  //    limits, current, restartPending, diskSize, diskBytes, containers, ports }] }
  create: 'promise', // ({ name, memoryMiB?, cpus?, diskGiB?, net? }) -> id; Settings only
  update: 'promise', // (id, { name?, net?, makeDefault? }) -> status; Settings only
  remove: 'promise', // (id) delete a machine and its disk (not main); Settings only
  resize: 'promise', // (id, { memoryMiB?, cpus?, diskGiB? }) -> status; Settings only, the disk only grows
  usage: 'promise', // (id) -> { id, running, sampleMs, historyMs, cpus, history: [{ at, cpu, cpus,
  //    memoryUsedMiB, memoryTotalMiB, diskUsedMiB, diskTotalMiB }] }; Settings only
  setup: 'promise', // download the runtime (once the setting is on)
  stop: 'promise', // (id)
  stopContainers: 'promise', // (id) -> number stopped; the containers `docker` started (Settings only)
  reset: 'promise', // (id) wipe what was installed in it
  removeFiles: 'promise', // stop them all and delete everything they downloaded and kept
  run: 'readable', // (command, { cwd, machine? }) -> 'out' { stream, text }, then 'done' { exitCode, machine, … }
  watch: 'readable', // 'changed' when a state changes, 'usage' { id } on each new read of what one uses
};
