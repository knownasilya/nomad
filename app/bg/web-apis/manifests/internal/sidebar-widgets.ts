// Widgets pinned to the desktop sidebar (bg/ui/sidebar-widgets.ts, ADR-0060 amendment 2). nomad://
// pages only. Site info and the home page pin and unpin; the shelf page (nomad://sidebar-widgets)
// draws them and alone may report its height or open a widget's menu. Every call is for the
// caller's Space: its tab's, or the Space its window shows.
export default {
  list: 'promise', // -> { loaded, writable, max, widgets: [{ ...widgetRef, key, folded, frame: { src, height }, gone? }] }
  watch: 'readable', // 'changed'
  forDrive: 'promise', // (url) -> { drive, pinned: [ids], count, max, writable }
  pin: 'promise', // (url, id) -> { added }
  unpin: 'promise', // (key) key is '<drive>/<id>'
  move: 'promise', // (key, to)
  fold: 'promise', // (key, folded) this computer only
  setHeight: 'promise', // (px) the shelf page only
  showMenu: 'promise', // (key, at?: { x, y } in the page) the shelf page only -> 'refresh' | null (the rest is done in bg)
};
