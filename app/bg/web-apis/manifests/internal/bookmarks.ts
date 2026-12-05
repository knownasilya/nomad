// The bookmarks of the caller's Space (a tab's own, or the window's active Space for the shell),
// each { bookmarkUrl, href, title, folder, pinned }: app/bg/filesystem/bookmarks.js. Folders are
// paths ("Work/Docs", shared/bookmark-folders.mjs).
export default {
  list: 'promise', // -> [bookmark]
  get: 'promise', // (href) -> bookmark | undefined
  add: 'promise', // ({ href, title?, pinned?, folder? }): adds or changes; what's left out stays
  remove: 'promise', // (href)
  folders: 'promise', // -> ['Work', 'Work/Docs', …]
  moveFolder: 'promise', // (from, to): rename or move a folder with everything in it
  removeFolder: 'promise', // (folder): its bookmarks and folders move up to its parent
};
