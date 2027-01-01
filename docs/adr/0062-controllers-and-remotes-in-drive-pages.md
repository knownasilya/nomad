# Controllers and TV remotes in drive pages

**Status: Accepted** 2027-01-01, built as below.

An arcade of games and apps kept in drives needs one way to be played from a keyboard, a game controller
and a TV remote. Chromium already gives a page controllers through the Gamepad API, in Electron and in
Android's WebView, and a remote's direction pad as arrow keys and Enter. What each game would otherwise
write again is the polling, the button numbers, a stick used as directions, repeats, and moving the focus
around a menu.

## Decision

`nomad.input` turns all three into the same named buttons, with events (`on`), a snapshot for a game loop
(`read`), and `navigate()`, which moves the focus between a page's own controls.

- **It runs in the page.** It reads nothing a page can't already read, so there is no permission and no
  background side.
- **One implementation**, `shared/page-input.mjs`, called by desktop's preload and sent to phone pages as
  committed text (`npm run build:page-input`).
- **`on()` returns a function that stops it**, not addEventListener: on desktop the API crosses
  contextBridge, which copies values and wraps functions, so a listener couldn't be matched to remove it.
- **Player 0 is the first controller and the keyboard**, so a one-player game needs no setup.
- **Keys typed into a field stay typing**, and everything held is let go when the page loses focus.
- **A page moves by `navigate()` only when it asks.** Doing it on every page would fight pages that have
  their own keys.

On Android, keys and controllers reach only the WebView that has the system's focus, so the app focuses a
page once it uses `nomad.input`.

## Left out

A TV remote's Back is the app's own (it goes back a page) and doesn't reach a page. A phone as a
controller for another screen can be built over `nomad.peersockets`, and is not part of this.
