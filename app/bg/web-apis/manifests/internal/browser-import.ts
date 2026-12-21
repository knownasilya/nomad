// Bringing another browser's setup into Nomad: Arc's sidebar (shared/arc-import.mjs) and saved
// passwords from Arc or a passwords CSV (bg/passwords/arc.ts), for My Library → Import. Only nomad:// pages get it, and only nomad://library imports.
export default {
  findArc: 'promise', // -> { path, found }: Arc's StorableSidebar.json on this computer
  pickArcFile: 'promise', // -> path | null: the user picks the file themselves
  previewArc: 'promise', // (path) -> { path, spaces: [summary], skipped }
  importArc: 'promise', // (path, { spaces: [arcId], pinTabs? }) -> { results: [{ arcId, name, spaceId, created, pins, bookmarks, error? }] }
  previewArcPasswords: 'promise', // -> { supported, found, status, profiles?, logins?, sites?, already?, never?, skipped?, apps? }
  importArcPasswords: 'promise', // ({ replace? }) -> { added, updated, same, kept, never, skipped, failed }
  pickPasswordsCsv: 'promise', // -> path | null
  previewPasswordsCsv: 'promise', // (path) -> { path, status, logins, sites, already, never, skipped, apps }
  importPasswordsCsv: 'promise', // (path, { replace? }) -> { added, updated, same, kept, never, skipped, failed }
  trashPasswordsCsv: 'promise', // (path) -> moves the CSV to the Trash
};
