# ADR-0065: Nomad on an Android TV

Status: Accepted (2027-01-02)

## Context

TV mode (ADR-0063) needs a computer under the TV. Most TVs, and most sticks and boxes, run Android TV or
Google TV, where Nomad's phone app already runs its whole backend. What it lacked was a way in with a
remote, a way to link a TV without typing a 100-character invite, and something to look at.

## Decision

1. **One app for phones and TVs.** The phone's APK also gives Android a TV launcher entry and a banner, and
   lists touch, a camera, a microphone and the rest as not required (`mobile/plugins/withAndroidTv.js`).
   `ON_TV` (`mobile/lib/onTv.ts`) decides at run time. There is no second build and no react-native fork
   for TVs, because nothing on the TV is drawn with React Native.
2. **The TV's screen is TV mode's own page**, the code desktop shows at `nomad://tv`, bundled into the app as
   text (`npm run build:tv-page` → `mobile/lib/tvPage.ts`), written to the app's cache, and served by the
   backend on its loopback server, one origin with the films it plays. `app/userland/tv/js/on-tv.ts` gives
   it `nomad.tv`, `nomad.vault` and `nomad.speech` over the WebView's bridge (`components/TvMode.tsx`), so
   the page doesn't know where it runs except where `tvApp` says so. One page means one remote, one look and
   one place for a film, whichever screen it was on.
3. **Linking goes the other way round: the TV shows a code.** Twelve letters and numbers and a QR code.
   The user types the code on a computer (Settings → Devices → Add a TV) or the phone (Devices), or scans
   the QR code with the phone. The code (60 bits, Argon2id) gives a DHT topic and a key; the computer or phone
   meets the TV there and hands it an ordinary invite, sealed, and approves only the Device key the TV named
   over that connection (`shared/tv-link.mjs`). From there it is the pairing every Device goes through.
   A code lasts 15 minutes and works once.
4. **The QR code is a web address**, `https://nomad.pages.dev/tv/#CODE`, because a phone's camera opens those.
   The code is after the `#`, so the site is never sent it. Nomad opens the address itself where Android lets it,
   and the page's button opens `nomad-tv:CODE` where not. **Either way nothing is linked until the user presses
   Link TV**: any page could hold such a link, and a TV that isn't theirs must not get in on a tap.
5. **A TV is a Device of its own platform, `tv`.** It reads and writes the Vault as a phone does. It can't be moved
   from (ADR-0061), and it never gets passwords: a phone's key at most by the rules (ADR-0056), and the app on a TV
   publishes no box at all.
6. **A game or an app opens as a page over TV mode**, and Back from its first page returns to the card it was
   opened from. The remote's Back on the home page leaves the app, as on every TV app; a phone's Back never does.
7. **The phone is its remote** with ADR-0064's link, unchanged: `backend/lib/remote-screen.mjs` is the TV's end,
   `mobile/lib/tvPhone.ts` the page's.
8. **Reading aloud uses the TV's own voice** (`modules/nomad-tv`, Android's text to speech written to a WAV), because
   the one desktop downloads is too slow for a TV's processor. The page plays and highlights it as desktop's.
9. **A TV is quiet.** No notifications, no "in use here" pings that would hold them back on the phone, no
   onboarding; an update is a button in the page's top bar.

## Consequences

- Whoever holds the TV's remote can open every Space in the Vault, and see its films and Notes, as with any
  screen left signed in. There is no lock or child mode yet. Removing the TV in Settings → Devices ends it.
- Linking by QR code needs a phone already linked. The address works once nomad.dev's `/tv/` page is live.
- Fire TV sticks with Android can install it; Vega OS ones can't. Nothing else runs it: Samsung, LG and Roku need
  something of their own.

## Amendment 1 (2027-01-02): voice and Ask your AI

- **Spoken commands** use the TV's own speech recognizer, because Android keeps the remote's microphone from an app that
  records for itself. On most TVs it is Google's and may send what is said to Google, so TV mode says that where it
  listens. The phone's Speak (ADR-0064) is the private way. A TV with no recognizer shows no microphone.
- **Ask your AI** goes to one of the user's computers over the AI Bridge, as a page's turn with no tools: the names and facts on
  the cards, on a press, as on desktop. The computer must share its AI (its setting, off by default). The TV asks again
  each time a search opens, since it stays connected for days.
