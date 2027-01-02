# ADR-0064: The phone as a remote and a game controller

Status: Accepted (2027-01-02)

## Context

TV mode (ADR-0063) is worked with a remote, a controller, the keyboard or voice. Most people on a
couch have none of those in reach, and all of them have a phone. Nomad on the phone is already linked
to the computer through the Vault.

## Decision

1. **A link of its own between the user's Devices**, `nomad/remote-pad`: live Notes' link
   (`shared/note-live.mjs` `createNoteLink`) on another protocol. Each side signs the other's challenge,
   with the connection's handshake hash, using its Vault writer key, and checks that the Vault lists the
   signer. So another person's phone, or one removed from the Vault, presses nothing. Frames are
   `shared/remote-pad.mjs`.
2. **The phone sends everything it holds on each change**, never "down" and "up", and says it again each
   second while it holds something. A lost phone lets go after three seconds.
3. **Presses go to the page in front**, the active tab of the window in use. To a page that uses
   `nomad.input` (ADR-0062) the phone is one more controller, through `createInput`'s `extra`: TV mode
   and every game work with no change, and two phones are two players. On any other page, the pad is
   the arrow keys and Enter, and Play, skip and volume work the page's own player.
4. **Never to the browser's own windows.** Permission prompts, the location bar and menus are views of
   their own and get nothing, so a phone can't say yes for the user at the computer.
5. **Typing** goes into the field in use on the computer, as it's typed, and the phone shows the field's
   name and text. A password field's text is never sent to the phone. In TV mode with no field in use it is
   a search.
6. The computer says "… is the remote now" when a phone starts, and Settings → Devices turns it off
   (`phone_remote`, on by default: a linked phone already reads and writes the user's own things).
7. On the phone it is a screen (My Library → More → Remote) with two tabs: Remote, ordinary buttons, and
   Controller, the phone on its side, one surface read by where the fingers are (`mobile/lib/gamePad.ts`)
   so thumbs can slide and hold several buttons.

## Consequences

- A guest's phone isn't one of the user's Devices, so it can't use this link. ADR-0066 lets it into a game.
- A page that needs a real key press or click to do something (full screen, sound in a browser set to ask)
  doesn't count a phone's press as one.
- The computer must be awake with Nomad running.

## Amendment 1 (2027-01-02): Speak, and vibration

- **Speak** on the Remote turns what the user says into words on the phone (TinyASR, as its dictation) and sends the
  words, `SAY`. TV mode does them as if they were said to it, and comes in front first. An older Nomad ignores the frame.
- The phone shakes lightly for each button it presses, and as long and as strongly as a game asks with
  `nomad.input.rumble`. A switch on the screen turns both off.
