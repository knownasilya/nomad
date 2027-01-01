# TV mode, and reading aloud

**Status: Accepted** 2027-01-01, desktop built as below.

A computer under a TV, or a laptop on the sofa, should play what the household keeps in Nomad: films, music,
books and the games and apps in its drives, from a distance, with a remote, a controller or a keyboard. And
someone in an armchair should be able to say what they want, and have a document read to them.

## Decision

`nomad://tv` is a page of the desktop app, in the main menu as TV Mode.

- **It shows what is already there.** Films, music, books, PDFs and Notes come from the Space's Assets and
  Notes, and games and apps from the drives in its library. Nothing is scanned, fetched or looked up online.
- **Where you were is a Vault record** (`/.vault/media/<asset id>.json`, `shared/media.mjs`): seconds of a film or
  song, a share of a book. It is the user's own, never the Space's, so two people watch the same film from two places.
- **A drive says it is a game or an app** with `app` in its `index.json` (`kind`, `players`, `input`). A drive
  without it isn't listed as a game.
- **It is always dark**, unlike the rest of Nomad: it is watched across a dark room, and a film's controls
  sit on the film.
- **One way to move**: `nomad.input.navigate()` (ADR-0062), so arrow keys, a remote and a controller all work.
- **Speaking uses dictation** (TinyASR, as the AI Sidebar does). A fixed set of phrases is matched on this
  computer (`spokenCommand`); no AI model is asked, and it can only open, search and control playback.

### The voice

- **Supertonic 3** (Supertone; 31 languages, 10 voices) run by **sherpa-onnx** (Apache-2.0) in a utility process. It
  reads faster than real time on a processor alone and sounds far better than the system voices Linux has.
- **Downloaded on the user's yes** (about 141 MB), from sherpa-onnx's GitHub release and npm, each archive pinned by
  SHA-256 and only its listed files unpacked. The model's licence is **OpenRAIL-M**: free to use, with limits on
  harmful use. It is not in the app, so those terms stay with the download.
- **The text never leaves the computer.**

## Left out

A phone and TV version, film posters and details from the internet, converting files Chromium can't play, and a
Read aloud button in Assets and Notes themselves. Spoken commands are English only. A scanned PDF has no text to read.
