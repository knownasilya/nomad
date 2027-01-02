// TV mode (nomad://tv, ADR-0063). nomad:// pages only. Files come through nomad.vault's Assets calls.
export default {
  home: 'promise', // -> { spaceName, color, assets, progress: { [id]: record }, apps }
  progress: 'promise', // (id) -> where one was left, or null
  saveProgress: 'promise', // ({ id, kind: 'time' | 'read', at, of })
  forgetProgress: 'promise', // (id) off the Continue row
};
