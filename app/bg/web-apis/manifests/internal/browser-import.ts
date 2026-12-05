// Bringing another browser's setup into Nomad: today Arc's sidebar (shared/arc-import.mjs), for
// My Library → Import. Only nomad:// pages get it, and only nomad://library imports.
export default {
  findArc: 'promise', // -> { path, found }: Arc's StorableSidebar.json on this computer
  pickArcFile: 'promise', // -> path | null: the user picks the file themselves
  previewArc: 'promise', // (path) -> { path, spaces: [summary], skipped }
  importArc: 'promise', // (path, { spaces: [arcId], favorites?, pinTabs? }) -> { results: [{ arcId, name, spaceId, created, pins, bookmarks, error? }] }
};
