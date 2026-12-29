# A drive's widgets on the home page

**Status: Accepted** 2026-12-15, built as below. Builds on ADR-0048 (the home page is a document,
with its live-cards and per-Space amendments), ADR-0015 (the manifest `fallback`) and ADR-0029
(shared Spaces).

The home page's cards are programs the user's AI writes, or a Job keeps. A drive can't put anything
there: a forum can't show its newest threads, a scoreboard its table, a shop today's orders. The
drive is the one that knows how to draw its own data, and it is already a web app.

## Decision

1. **A drive lists its widgets in its `index.json`.**

   ```json
   "widgets": [
     { "id": "latest", "title": "Latest posts", "src": "/widgets/latest.html",
       "refresh": "live", "height": 240 },
     { "id": "table", "title": "League table", "src": "/widgets/table.html",
       "refresh": "polled", "interval": 900, "wide": true },
     { "id": "about", "title": "About this club", "src": "/widgets/about.html" }
   ]
   ```

   `id` (lowercase letters, digits and dashes, up to 40) and `src` (a path in the drive, with an
   optional query) are required; `title`, `description`, `refresh`, `interval`, `height`, `wide` and
   `reload` are not. A manifest lists up to 12; anything that isn't a widget is left out, and so is
   a `src` with `..`, a scheme or a host. The rules are `shared/drive-widgets.mjs`
   (`manifestWidgets`, `cleanSrc`; tests `tests/unit/drive-widgets.test.js`).

2. **Three ways to stay fresh**, the drive's choice (`refresh`):
   - **`live`**: the page keeps the widget running, watches its drive (`nomad.fs.watch`) and loads
     it again soon after a change, here or from a peer, at most every 10 seconds
     (`liveReloadAt`, `LIVE_RELOAD_MS`). A widget that watches its drive itself and updates in place
     says `"reload": false`, and is left as it is.
   - **`polled`**: loaded again every `interval` seconds (60 to 86,400, 900 if left out) while the
     page shows, and as soon as it shows again when it came due while hidden (`nextLoadAt`).
   - **`static`** (the default): loaded once; only Refresh loads it again.

   Every widget card has a Refresh button and says how it stays fresh and when it last loaded.

3. **A widget is a card.** Adding one puts a card on the Space's home page whose record carries
   `widget` (`{ drive, id, src, refresh, interval?, height, wide?, reload?, driveTitle? }`,
   `widgetRef`) in place of a program (`makeWidgetCard` in `shared/home-layout.mjs`). It goes where
   the layout places HomeCards(), moves, widens and is removed like any card, lives in the Vault or a
   shared Space's Library like the rest of the home page, and moves when a Space is shared. A widget
   already on the page isn't added twice. The page asks the drives again after it draws
   (`nomad.vault.homeWidgetsNow`, `currentWidget`), so a drive that changes a widget's page, size or
   mode is followed, and one it no longer lists says so on the card. The card keeps its own copy, so
   it draws before a drive no peer serves right now answers.

4. **The frame is the drive's, sandboxed.** `<home-drive-widget>` (`app/userland/desktop/js/com/`)
   shows `hyper://<key><src>` in an iframe made by hand, so its `sandbox` and `allow` are set before
   it loads: `allow-scripts allow-same-origin allow-forms allow-popups
   allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation` and no camera, microphone,
   location, payment, passkeys, clipboard reads or fullscreen (`FRAME_SANDBOX`, `FRAME_ALLOW`).
   - The frame's origin is the drive's, never nomad://desktop's, so `allow-same-origin` lets it read
     its own files and storage and nothing of the page around it.
   - A subframe gets only the read-only `nomad.fs` calls every iframe gets (`IFRAME_WHITELIST`,
     `readFile`, `readdir`, `stat`, `query`, `watch`, …), and no internal API: `internalOnly` takes
     the main frame only. So a widget reads its drive and watches it, and can't write, prompt or
     reach the Vault.
   - The page APIs see a call's webContents, and so the top page's address. On a nomad:// page that
     address is trusted (it may read `hyper://private/`), and testing found a widget could read
     the private drive and write its own through it, because the pane's frame ids (routing ids) said
     the widget's frame, in another process, was the main frame. So `bg/web-apis/bg.ts` now takes
     the sender from Electron's `senderFrame`, and a frame on a nomad:// page may make those reads
     only on its own drive, by its address, never of the user's Draft (`frameMayCall`,
     `app/lib/frame-calls.ts`, tests `tests/unit/frame-calls.test.js`). A frame on any other page
     keeps what it had.
   - No modal dialogs and no downloads. A link opens in a new tab (`target="_blank"`) or, on a click,
     in the home page's tab (`target="_top"`).
   - A widget may ask for another height, `parent.postMessage({ nomadWidget: { height } }, '*')`,
     kept between 80 and 600 pixels (`heightRequest`). Only its own frame's messages count.
   - The private drive and `hyper://private/` have no widgets.

5. **How it gets there.**
   - **Site info** (the identity tab) lists a drive's widgets, each with how it stays fresh and
     **Add to Home** (`<drive-widget-list>`, `nomad.vault.driveWidgets`, `addHomeWidget`).
   - **Customize → Add a Widget From a Drive…** on the home page lists the drives in the Space's
     library that list widgets (`homeWidgetChoices`, each manifest read with a 2.5 s timeout, up to
     60 drives).
   - Nothing adds one without the user's click: no page API, and the AI only sees them.
   The bg side is `app/bg/ui/drive-widgets.ts` over `./home-layout.ts` `addWidget`.

6. **The AI sees them, and leaves them be.** `getDashboard` lists a widget card with `widget`
   (its drive, id and mode) and no `openui`. The AI can remove it or make it wide; `pinDashboardCard`
   refuses a program for it (`makeCard` throws). guide:dashboard says so.

## Consequences

- A drive draws its own card with its own code and data, and the data never passes through the
  model or the Vault.
- A widget of a drive the user hasn't opened in a while loads the drive from its peers, as visiting
  it would; one no peer serves shows an empty frame until one does.
- A live widget's reloads flash; a widget that wants smooth updates watches its drive and says
  `"reload": false`.
- In a shared Space the card is everyone's, and each member's Nomad loads the drive for them. A
  member who can't reach the drive (a family-only drive, ADR-0054, they aren't trusted for) sees an
  empty frame.

## Not built

- A page API for a drive to offer its own widget ("Add to your home page" on the drive's page),
  behind a prompt.
- A widget written in openui-lang (a drawing the page renders itself, no frame), and widgets of a
  web site.

## Amendment 1 (2026-12-15): where a drive's widgets are, and the phone

Ilya asked that My Library's Drives page show which drives have widgets and where they're on a
home page, on desktop and the phone, and that the phone's home tab show the widgets themselves.

1. **My Library says so.** A drive that lists widgets gets a "3 widgets" chip; one whose widget is
   on a home page gets "On Personal’s home" (or "On 2 home pages"), each with the names in its
   tooltip. Home pages are per Space, so the places are read from every Space's cards
   (`widgetPlaces`, `widgetBadges` and `listNames` in `shared/drive-widgets.mjs`). Desktop asks
   internal `nomad.vault.driveWidgetUse(urls)` (`drive-widgets.ts` `libraryInfo`); the phone keeps
   each drive's widget names with its title (`drives`/`titles`, `lib/driveTitles.ts`) and asks
   `home`/`widgetPlaces` while the Library is open (`lib/useWidgetPlaces.ts`), with a copy of the
   chip rules in `mobile/lib/widgetBadges.ts`.
2. **The phone's home tab draws the widget cards** of the Space's home page, the same records
   desktop keeps (`vault-apps.mjs` `homeCards`), under Needs you and Notifications. It still draws
   no layout or program card (ADR-0048). The backend (`mobile/backend/lib/home-widgets.mjs`, RPC_APPS
   `home`/`widgets`) reads each drive's index.json, follows `currentWidget`, and gives the page's
   address on the drive's loopback gateway; `components/HomeWidgets.tsx` shows it in a WebView.
   - live: the phone asks `home`/`widgetVersions` every `LIVE_RELOAD_MS` while the home tab shows
     and the app is in front, and loads the widget again after its drive moved (`liveReloadAt`).
   - polled: as on desktop, and when the app comes back after it was due.
   - static: Refresh only.
3. **The WebView is plain.** No nomad.* API, no windows, no files, no fullscreen; a widget reads its
   drive with `fetch`, which works on both. A height ask (`parent.postMessage({ nomadWidget: { height }
   }, '*')`) lands on the WebView's own window and is passed on. A tap on a link opens a tab
   (another page of the drive as hyper://), never inside the card; another loopback address is
   refused (`widgetNavigation` in `mobile/lib/widgetFrame.ts`, which copies the frame rules; tests
   `tests/unit/mobile-widget-frame.test.js`).
4. The phone never adds, removes or moves a widget card: that stays on desktop.


## Amendment 2 (2026-12-29): widgets pinned to the sidebar

Ilya asked to pin widgets in the desktop sidebar, below the pinned tabs. Design doc: "Pinned widgets
in the sidebar". He said "Build it" without answering its three questions, so these are the
recommended picks, easy to change later:

1. **Drive widgets only.** A Job's card or a live card can't be pinned yet.
2. **One shelf per Space, kept with its pins.** `/nomad/sidebar-widgets.json` beside `pins.json` in
   the Space's Root Drive, or its Space Library once shared, so a household sees the same shelf and
   only those who can edit the Space change it. Rules (record, at most `MAX_PINNED` = 6, order, how
   tall it may be) are `shared/sidebar-widgets.mjs` (tests `tests/unit/sidebar-widgets.test.js`);
   `app/bg/ui/sidebar-widgets.ts` reads and writes it through `spacePins.spaceDrive` and refreshes on
   space-pins' `drive-update`, so the drive has one watcher.
3. **Folded is this computer's.** The per-Space setting `sidebar_widgets_folded`. A folded widget
   isn't loaded, so it costs nothing.

**Where it shows.** Under the pinned tiles and above New tab, in the Tabs view only, hidden while
the sidebar search has text. The shelf is at most 45% of the sidebar and leaves the tab list
`TAB_LIST_MIN` px (`shelfMaxHeight`); past that it scrolls. Each widget has a header (icon, title,
drive name; Refresh and More on hover; click to fold) and is at most `SIDEBAR_MAX_HEIGHT` (320) px
tall. A drive can give a narrower page or a height for the sidebar with the optional manifest field
`sidebar: { src?, height? }` (`cleanSidebar` in `shared/drive-widgets.mjs`).

**How it is drawn.** Never as frames in the shell window, which runs with contextIsolation and
webSecurity off. Each window has one view, `nomad://sidebar-widgets/` (`app/userland/sidebar-widgets/`,
`app/bg/ui/subwindows/sidebar-shelf.ts`), with the webview preload in the window's Space partition,
that draws every pinned widget with the home page's `<home-drive-widget>` (sandboxed frames, the
same live, polled and static rules, `maxHeight`). The sidebar keeps an empty gap of the shelf's
height (`.widget-shelf`) and sends its place with `bg.views.setSidebarShelfBounds`; bg lays the view
over it and recreates it when the window changes Space. The page reports its height
(`nomad.sidebarWidgets.setHeight`), and the shell hears `sidebar-shelf` `{ count, height }`. The view
stays while any widget is pinned, even if all are folded. Links in a widget open a tab next to the
current one. A widget frame gets what it gets on the home page (`frameMayCall`: read its own drive),
and internal `nomad.sidebarWidgets` answers nomad:// pages only; `setHeight` and `showMenu` answer
only the shelf view.

**Pinning.** Site info's Widgets list has a pin button per widget (disabled with a tooltip when the
shelf is full), and a home page widget card's menu has Pin to Sidebar. A widget's More menu (a
native menu, `showMenu`) has Refresh, Fold/Open, Move Up/Down, Open the Drive, Add to Home Page and
Unpin From Sidebar. Nothing pins one without the user's click; the AI can't. Not on the phone.
