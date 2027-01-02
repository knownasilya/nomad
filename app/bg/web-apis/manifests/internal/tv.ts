// TV mode (nomad://tv, ADR-0063). nomad:// pages only. Files come through nomad.vault's Assets calls.
export default {
  home: 'promise', // -> { spaceName, color, assets, progress: { [id]: record }, apps, games }
  addGame: 'promise', // (id) -> url: a new drive with a built-in game
  canAsk: 'promise', // whether this computer has an AI
  ask: 'promise', // (words, things, when) -> { picks: [places in things], why } or null
  gameCover: 'promise', // (id) -> its picture, SVG text
  progress: 'promise', // (id) -> where one was left, or null
  saveProgress: 'promise', // ({ id, kind: 'time' | 'read', at, of })
  forgetProgress: 'promise', // (id) off the Continue row
};
