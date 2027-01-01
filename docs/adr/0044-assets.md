# Assets: a place for a Space's files

**Status: Accepted.** 2026-11-07. Supersedes the album part of ADR-0043.

The family album (ADR-0043) kept a shared Space's photos. People want more than photos in that one
place: the school's PDF form, a voice memo, a video of the recital, a CSV of the budget, a packing
list the AI wrote. And a Space that isn't shared wants the same place for the user's own files.

## Decision

1. **Every Space has Assets.** A shared Space's live in its Space Library under `/assets/`, as the
   album did: a record `/assets/items/<id>.json` (`nomad/asset`: name, type, kind, size, who added
   it, when it was taken or added, caption) and two files, `/assets/files/<id>` (the file as it is)
   and `/assets/thumbs/<id>.jpg` (a picture's or a video's thumbnail, when there is one). Files are
   blobs in the adder's own blob core (fs-core, `FS_FORMAT_VERSION 1`, no change). Any other Space's
   Assets are the user's own, in the Vault under that Space's prefix (`vaultRoot(space)`,
   `/.vault/space-lib/<space>/assets/`), so they sync between the user's Devices and nobody else.
   When the Space is shared, `space-library.js` `share()` copies them into the Space Library with
   the rest of its library (`autobases.copyFiles`) and removes them from the Vault. Rules and paths
   are `shared/assets.mjs` (tests `tests/unit/assets.test.js`).

2. **Any file, up to 25 MB** (500 MB since the amendment below). Its type comes from what it came with, or from its extension
   (`mimeOf`), and its **kind** (`kindOf`: image, video, audio, pdf, markdown, code, data, text,
   document, archive, other) picks the icon, the filter and the preview. A camera or gallery photo
   is scaled to 2560 px and a 480 px thumbnail, as before; any other file is kept as it is. A file
   is never cut: one that is too big is refused.

3. **Previews.** Desktop's `nomad://assets` (`app/userland/assets/`) shows pictures, plays video and
   audio, draws PDFs with pdf.js (bundled by `scripts/build.js`; tabs have no PDF plugin), renders
   Markdown (markdown-it, no HTML), shows CSV as a table, JSON pretty-printed, and code and text
   with line numbers; anything else gets a card with Download. The phone
   (`mobile/components/Assets.tsx`) shows pictures, plays video and audio, renders Markdown and
   text, and opens anything else in another app (`expo-sharing`, from a file in the app's own
   cache). Both list by month with a search (every word, any order, ignoring case and accents) and
   filters (Photos & videos, Documents, Audio, Other).

4. **The album's photos are Assets.** A Device that can write the Space Library moves them the
   first time it lists them: the same blobs at the new paths, a `nomad/asset` record (`legacyMove`),
   then the old paths go. Until then (a viewer's Device) they are read where they are
   (`fromPhoto`, `legacyPaths`). Their ids keep their `p` prefix; new ones start with `a`.
   `nomad://photos` is gone; Assets is `nomad://assets`.

5. **The AI can put things there.** The user's own AI (a personal turn: the sidebar, the phone's AI
   panel, the loopback MCP) has `saveAsset`: `text` it wrote, `base64` bytes its code made, or a
   `url` (http(s), checked by the egress guard and fetched with the loopback/private guard; or a
   hyper:// file) to keep. It asks `assetsWrite` once a turn; the prompt says when the Space is
   shared, since everyone in it will see the file. The record says `source: 'ai'` and the page it
   came from, and the grid marks it. Pure parts are `app/bg/ai/save-asset.mjs`; the write is
   `assets.ts` `saveForAi`, which makes a thumbnail for a PNG or JPEG. The answer links
   `nomad://assets/?id=<id>` (`shared/item-links.mjs` `assetLink`).

6. **Who may remove one** is as before in a shared Space: the person who added it, or the owner.
   In a Space that isn't shared, the user may remove any.

## Consequences

- The phone's screens can't import `shared/`, so `mobile/lib/assetRules.ts` copies the rules they
  need; `tests/unit/assets.test.js` runs the same cases on both.
- No page API reads Assets, and the AI only adds: it can't list, read or remove them yet. A Job
  doesn't get `saveAsset`.
- Text previews show the first 512 KB.
- Office documents and archives have no preview beyond their card.

## Amendment — big files, movies, PDFs and books (2026-11-09)

People keep whole movies there, and e-books.

1. **Up to 500 MB a file** (`MAX_BYTES`; 20 GB since 2027-01-01, once files stream, ADR-0018). The AI's `saveAsset` stays at 100 MB (`MAX_AI_BYTES`):
   it carries the bytes in memory.
2. **Files move in pieces.** A file never crosses IPC or the phone's RPC whole. Desktop's page reads
   with `nomad.vault.assetChunk` (4 MB, `CHUNK_BYTES`) and adds with `beginAssetUpload`,
   `assetUploadChunk` and `finishAssetUpload`: bg stages the pieces in a temp file and streams it into
   the adder's blob core with fs-core's `putBlobFrom`, which writes the same full 64 KB blocks
   `putBlob` does (no wire-format change; `FS_FORMAT_VERSION` stays 1). `assetData` keeps answering
   for thumbnails and files up to 32 MB. The phone's backend reads and writes files by path in the
   app's own document and cache folders (`assets/readTo`, `add` with `path`), streaming each piece,
   and refuses a path outside them.
3. **Movies, PDFs and books open on the phone too.** Video and audio play from the file in the
   cache. A PDF or an EPUB/MOBI opens in one WebView page, `mobile/lib/docViewerHtml.ts`
   (pdf.js and the reader, bundled by `scripts/build-doc-viewer.mjs`), with a strict CSP and no
   network.
4. **Books are their own kind** (`book`: epub, mobi, prc, azw, azw3), under Documents. One reader
   (`app/userland/assets/js/book/`) serves desktop and the phone: it reads EPUB (the spine, nav or
   NCX) and MOBI (PalmDOC and HUFF/CDIC, with its pictures; KF8 as well as it can) itself, and shows
   one chapter at a time in a frame sandboxed without scripts. Every picture, style and font is a
   blob: URL of the book's own bytes; scripts, frames, forms and anything outside the book are
   removed. It has the contents, text size and the place the reader left off (per book, in that
   browser's storage). A book locked with DRM says so and offers the file instead.
5. **The phone's grid zooms with a pinch**, from a list to one tile across (6, 5, 4, 3, 2, 1
   columns), remembered on the phone; at one across a picture shows from the file, not its
   thumbnail. TalkBack gets the same as Bigger tiles / Smaller tiles actions on each file.

## Amendment: folders, tags, changes to many, and links from Notes (2026-11)

1. **Tags.** An Asset can have `tags`: at most `MAX_TAGS` (20), each lowercased, without a leading
   `#`, at most `MAX_TAG` (40) characters (`cleanTag`, `normalizeTags`). `makeAsset` keeps them on
   every change. A tag is shown as a chip in the grid; picking one shows every file with it in the
   open folder and the folders in it.

2. **Folders.** An Asset can have a `folder`: a path like `Recipes/Desserts` (`cleanFolder`: no
   `.` or `..`, no control characters, at most `MAX_FOLDER_PART` per part and `MAX_FOLDER_DEPTH`
   deep; `''` is the top). A folder exists while a file is in it or while its own record keeps it
   (`<root>folders/<folderKey(path)>.json`, `nomad/asset-folder`, `makeFolder`), so a new, empty
   folder stays. `allFolders` lists both. Renaming or moving a folder rewrites the `folder` of every
   file in it and its folder records (`moveFolderPlan`); removing it removes its files and records
   (`deleteFolderPlan`). In a shared Space, removing a folder that holds a file someone else added
   is refused with nothing removed, as removing that file would be.

3. **Changes to many at once.** Both apps select files (desktop: a tick on a tile, Shift for a run,
   or drag tiles onto a folder; the phone: touch and hold) and then move, tag or remove them. The
   APIs are desktop's internal `nomad.vault.updateAssets({ ids, folder?, addTags?, removeTags? })`,
   `deleteAssets(ids)` (`{ removed, refused }`: files someone else added stay),
   `addAssetFolder`, `moveAssetFolder({ from, to })` and `deleteAssetFolder`, and the phone's
   `assets` actions `updateMany`, `deleteMany`, `addFolder`, `moveFolder` and `deleteFolder`. A
   single file's `update` also takes `name`, `tags` and `folder`.

4. **Links.** `nomad://assets/?folder=<path>` and `?tag=<tag>` open a folder or a tag, beside
   `?id=` (`assetFolderLink`, `assetTagLink`; `parseItemLink` rebuilds them from the cleaned value
   and drops every other query). In a Note, `[[` offers Assets files and folders after the notes,
   and `[[#` offers tags (`app/userland/notes/js/editor/asset-links.js`); picking one writes a
   Markdown link such as `[Recipe.pdf](nomad://assets/?id=…)`. Desktop opens it in nomad://assets;
   the phone opens its Assets screen there. Both apps' **Copy link** gives the same Markdown link.

The AI still only adds Assets; it can't tag, move or remove them.

## Amendment: web pages, Preview / Source, and pages the AI draws (2026-11-11)

1. **HTML is its own kind.** `.html`, `.htm`, `.xhtml` and `text/html` are kind `html` ("Web page",
   a globe), not `code`. Records keep their stored `kind`, but both listings read it again from
   `kindOf`, so a page saved earlier shows as one.

2. **A page runs, sandboxed.** Desktop shows it in a frame from `nomad://assets/html-frame`
   (`app/userland/assets/html-frame.html`), served with `HTML_PREVIEW_CSP` (`shared/assets.mjs`)
   and `sandbox allow-scripts`. The frame tells the Assets page it is ready and writes the page it
   is sent over itself, so the page's own scripts and styles run under the frame's policy: no origin
   (no storage, no cookies), no network (`connect-src 'none'`, pictures only as `data:`/`blob:`, the
   one host is OpenStreetMap's tiles for a Map), no forms, popups or top navigation, and the Assets
   page's `frame-src` holds any navigation away. The phone runs it in a WebView from a string
   (`withPreviewCsp` puts the policy first in it), with no file access, and lets nothing but the page
   itself load. Up to `MAX_HTML_PREVIEW` (16 MB) is drawn.

3. **Preview / Source.** Markdown and HTML (`hasSource`) switch between the rendered file and its
   text, on desktop (a switch in the viewer's bar) and the phone (a code / eye button).

4. **A page can become a drive** (desktop): "Make a drive from this page" opens the create-drive
   dialog named for the file and writes the page as the new drive's `/index.html`.

5. **The AI draws pages.** saveAsset takes `openui`: an OpenUI Lang program, the AI Sidebar's
   component language (ADR-0027), with a `title`. `app/bg/ai/genui-page.js` checks that it draws
   something and `app/lib/genui/page.mjs` builds one self-contained `.html` file: the program, the
   sidebar's `<nomad-genui>` in `standalone` mode as one inline script (`app/fg/genui-page/`,
   bundled by `scripts/build.js`), the colors in light and dark, and Font Awesome's solid font with
   only the icons the page can show. A Button that only talks to the assistant is left out. The
   model learns the language from `guide:genui-pages` (made from `genuiPrompt()`).

## Amendment: thumbnails for PDFs, books and every video (2026-11-14)

A PDF (its first page) and an e-book (its cover: EPUB 3 `cover-image`, EPUB 2 `<meta name="cover">`,
MOBI EXTH 201) get a 480 px JPEG thumbnail like a picture or a video, and the phone makes a video's
from a frame (`expo-video-thumbnails`) when it adds one. `THUMB_KINDS` and `needsThumb` in
`shared/assets.mjs` say which files can still get one.

Files added without one (from the phone before this, by the AI, a GIF or a WebP) get it later, once,
from whichever Device can write the Space and has the file: desktop's nomad://assets reads a file up
to 64 MB for it as its tile comes into view, and makes it from the file when it is opened; the phone
makes it when the file is opened (a picture or a video from the file, a PDF or a book from the viewer
page, `thumb=1`). `nomad.vault.setAssetThumb` and the phone's `assets`/`setThumb` write it, only
where there is none, and change only `thumb` on the record (`withThumb`: not an edit, `updatedAt`
stays). The drawing is `app/userland/assets/js/thumbs.js`, shared by desktop and the phone's viewer
page. Markdown, HTML and other documents keep their icon.

## Amendment: 3D models (2026-12-11)

The user's AI saves models it makes (a gear as `gear.glb`), and people keep models to print. A
glTF/GLB, OBJ, STL, PLY, FBX or 3MF file is kind `model` (`MODEL_EXT`, `model/*` types; label
"3D model", icon `cube`, in the Other filter), whatever type the picker gave it.

Desktop and the phone draw it with the same module, `app/userland/assets/js/model/view.ts`
(three.js): drag to turn, wheel or pinch to zoom, right-drag or two fingers to move, a slow spin
until it's touched (none when the system asks for reduced motion), Spin and Reset view, and a line
with its triangles, parts and animations. A model made Z-up (STL, 3MF) is stood up; an OBJ's or
STL's missing colors are a neutral gray; a glTF's animations play. Desktop imports it as
`js/model.build.js` only when a model is opened or needs a thumbnail; the phone's viewer page
(`kind=model`) imports it from text it carries.

Nothing reaches the network: every file a model names beside it (a `.gltf`'s `.bin`, an FBX's
textures) is answered with nothing. A model that can't do without one says which file it needs and
to save it as one `.glb`; missing textures are named under it. Draco and KTX2 compression aren't
supported yet and say so; meshopt is.

`model` is in `THUMB_KINDS`: the thumbnail is the model drawn from the front and a little above, on
a light backdrop, square, made like a PDF's (desktop as the tile shows or the file opens, the phone
from the viewer page with `thumb=1`).


## Amendment: the AI reads Assets (2026-12-14)

A Qwen model asked to work with a budget.json the user had in Assets looked for it in a drive named
"budget": the guide only said "you can't read Assets", and the drive tools were the nearest thing.
So the user's AI now reads them, still without changing or removing any:

- `listAssets({ query, folder, tag, kind, limit })` lists the turn's Space's Assets (newest first, 50
  by default, 200 at most) with each one's `id`, `name`, `folder`, `kind`, `tags`, `caption`, `bytes`,
  `readable` and `url`, plus the Space's folders.
- `readAsset({ id } | { name }, offset?, base64?)` reads one. `name` is the file name in any case,
  or `Folder/name` when two folders have one; an ambiguous name lists the ids, a missing one lists
  close names. A text file (the text kinds, HTML and SVG) comes as `text` in 20,000-character parts
  (`text-part.mjs`, like `readNote`); anything else says it has no text and offers `base64: true`,
  which gives the bytes to code. Files up to 8 MB (`MAX_READ_BYTES`); one whose bytes haven't
  reached this computer says so.
- Both ask `assetsRead` once a turn (personal turns and Jobs; auto mode allows it, since the files
  stay on the user's Devices). Both are private reads (`PRIVATE_READS`), so a request afterwards to
  a site the user didn't name asks first, and a Job's is limited as after any private read.
- The guide says Assets aren't a drive, with `JSON.parse` of `readAsset`'s `text` as the example, and a
  drive tool's "No drive is named …" error says where to look for an Asset (`withAssetsHint`).

Pure parts are `app/bg/ai/asset-tools.ts` (tests `tests/unit/asset-tools.test.js`); the records and
bytes come from `assets.ts` `listForAi`/`bytesForAi`. The phone's AI panel reads them through its
computer. Pages still can't read Assets.


## Amendment: the AI changes, moves and removes Assets (2026-12-14)

With only reading, an edit to a file in Assets came back as a second file beside the first, and the
user moved, tagged and removed files by hand. The user's AI now does those too:

- `updateAsset({ id } | { name }, …)` changes one file in place. `text` or `base64` replaces its
  content (up to 100 MB, like `saveAsset`) and keeps its id, so links to it still work; its type
  comes from its name, else `mime`, else the one it had. `rename`, `folder` (`""` is the top; a new
  folder exists once a file is in it), `tags` or `addTags`/`removeTags`, and `caption` change what
  the Assets page edits. New content drops the old thumbnail: a PNG or JPEG gets a new one at once,
  other kinds from the next Device that shows them (`needsThumb`). The record keeps the chat that
  changed it (ADR-0047). Rules: `shared/assets.mjs` `withContent`, `asset-tools.ts` `editRequest`.
- `deleteAsset({ id | ids | name | names })` removes up to `MAX_BATCH` (30) files at once.
- In a shared Space, renaming, moving and tagging are for anyone who can edit it, as on the page;
  new content, like removing, only for whoever added the file or the Space's owner (`canDelete`),
  because it throws away what they added. `listAssets` marks the others `canDelete: false`, and a
  removal of one comes back `refused` without asking.
- `updateAsset` asks `assetsEdit` once a turn (the prompt names a shared Space). Auto mode allows
  it, as it does writing a Note: the files stay on the user's Devices.
- `deleteAsset` asks `assetsDelete:<n>` on every call, listing the files, and auto mode never
  answers it: nothing brings a removed file back.
- A Job gets `saveAsset` and `updateAsset` with the new `assets` write grant (`shared/jobs.mjs`,
  My Library → Jobs, `saveJob`'s `writes.assets`), and never `deleteAsset`: it can't ask anyone.
  A run records the files it saved or changed.
- The phone's AI panel shows both prompts (`mobile/lib/aiPrompts.ts`; the removal's files come as
  the PROMPT frame's `request`, kind `assetsDelete`). A phone says so with `assetsPrompt` on its
  REQUEST; an older one, which would show them as a drive edit, doesn't get the two tools
  (`assetsChange` gate).
- Both are in `PRIVATE_READS`: what they return names the user's files.

Folders as a whole (rename, remove) stay on the Assets page; the AI moves the files in one.
