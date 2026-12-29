# Saved passwords for websites, on this computer

**Status: Accepted** 2026-12-14, built as below (issue #303). Follows ADR-0049 (passkeys) and ADR-0033
(Secrets): values on this computer only, wrapped by the OS keychain.

Electron has no password manager: a sign-in form in Nomad was never saved and never filled, so a user
retyped every password or copied it from another app. Issue #303 asks for the browser to offer to
save a password when the user signs in, to fill one from the right-click menu, and to suggest a
random one that follows the rules the password field states.

## Decision

1. **Saving.** The webview preload (`fg/webview-preload/passwords.ts`, isolated world, top frame only)
   reads a form's username and password as it is sent: on `submit`, a click on a button in a form
   with a password field (many sign-in pages never submit), or Enter in it. Two different password
   fields are a change of password (the second is the new one), three are current, new and confirm.
   It sends them to `bg/ui/passwords.ts`, which takes the origin from the IPC's `senderFrame`, never
   from the page, and asks in the `save-password` modal (`fg/modals/save-password.js`): **Save** (the
   username can be corrected), **Not now**, or **Never for this site**. A login with the same
   username and the same password asks nothing; a new password for it asks to **Update**. A form
   with no username field (a change of password) counts as the site's one login when it has one.
   The password never goes into the modal. Settings: `passwords_offer_save` (My Library → Passwords).
2. **Filling and suggesting.** Right-click a password field, or the username field of a form that has
   one: **Fill Password** lists the logins for the page's origin, then those for other subdomains of
   the same site (registrable domain, labelled with their host). A pick decrypts that one password
   and hands it to the preload's `window.__nomadPasswords.fill`, which sets the fields the way typing
   does. **Suggest Strong Password** (password fields) generates one from the field's rules and puts
   it in the field and an empty confirm field after it; the user's next sign-in saves it as above.
   Rules (`app/lib/passwords.ts`): Apple's `passwordrules` attribute (`required`, `allowed`,
   `minlength`, `maxlength`, `max-consecutive`), then `minlength`, `maxlength` and `pattern`; with
   none, 20 characters of upper and lower case letters and digits, leaving out look-alikes (I, O, l,
   0, 1). `crypto.randomInt` picks every character.
3. **On this computer only.** `<userData>/passwords.json`, each password encrypted with `safeStorage`
   (`app/bg/passwords/store.ts`); where Linux has no keyring, nothing is saved (a suggestion also goes
   on the clipboard there). Not in the Vault, a drive or a Space, as with passkeys, until the Vault
   itself is encrypted (ADR-0039).
4. **Who can read them.** Only the user, through a menu or My Library. My Library → Passwords
   (internal `nomad.passwords`) lists logins without passwords, and its Show and Copy (`reveal`),
   delete and the Never list work only from `nomad://library`. No page API, AI capability, Job or the
   loopback MCP can read or fill one, and none may be added.

## Not done

- Autofill as the page loads or a dropdown under the field: a fill needs the user's right-click.
- Logins in frames from another site (a sign-in iframe): top frame only for now.
- The phone: Android WebView has no hook for a form's submit, and the phone has no keychain-backed
  store yet.
- Import from another browser or a CSV: done in the amendment below.

## Amendment: importing passwords from Arc or a CSV (2026-12-21)

My Library → Import (the page that brings Arc's Spaces in) has a **Passwords** section.

- **From Arc, on a Mac.** Arc is Chromium: every profile folder under
  `~/Library/Application Support/Arc/User Data/` (`Default`, `Profile N`) has a `Login Data` SQLite
  database, and `Login Data For Account` beside it. `app/bg/passwords/arc.ts` reads a copy of each
  (Arc keeps them open), so the preview counts logins, sites and Never sites without opening a
  password. **Import passwords** then asks the macOS keychain for the "Arc Safe Storage" item with
  `/usr/bin/security find-generic-password -w` (macOS shows its own prompt; Deny is a plain error) and
  opens each value: "v10", AES-128-CBC, IV of 16 spaces, key PBKDF2-SHA1(secret, "saltysalt", 1003, 16).
  Android app logins, sign-ins with another site (`federation_url`) and empty passwords stay behind;
  Arc's Never rows become Never sites. The same site and username in two profiles comes once, the
  newest. Arc for Windows isn't read (its key is behind DPAPI and app-bound encryption): it can export
  a CSV.
- **From a CSV.** The user picks a file; Chrome's export (`name,url,username,password,note`, which
  Arc, Edge and Brave write too), Safari's, Firefox's (with its dates) and Bitwarden's columns are
  read. After an import the page offers to move the file to the Trash, since it holds every password
  in plain text.
- **Into the store.** `store.ts importLogins` keeps them in one write. A login Nomad has (same origin
  and username) with the same password is left alone; with a different one Nomad's is kept unless the
  user ticks **Replace passwords Nomad already has**. A new login keeps the source's dates.
- **What the page sees.** Counts only (`nomad.browserImport.previewArcPasswords`,
  `importArcPasswords`, `pickPasswordsCsv`, `previewPasswordsCsv`, `importPasswordsCsv`,
  `trashPasswordsCsv`). Importing and trashing work only from nomad://library, and a CSV is read only
  at a path the user picked. Rules: `app/lib/password-import.ts` (tests
  `tests/unit/password-import.test.js`).


## Amendment: Touch ID before a password is used (2026-12-23)

On a Mac that can ask for Touch ID, Nomad asks for it before a saved password is **filled** into a
page (the context menu's Fill Password), **shown** or **copied** in My Library → Passwords. One
Touch ID lasts a minute (`UNLOCK_MS`), so Show then Copy, or a few fills in a row, ask once; locking
the screen or sleeping ends it. Saving a password and Suggest Strong Password don't ask: neither
reads a saved one.

- **The setting.** `passwords_touch_id`, on by default, with a switch on My Library → Passwords
  shown only on a Mac. Turning it off asks for Touch ID too, so someone else at an unlocked computer
  can't switch it off and read them. Turning it on doesn't ask.
- **Where Touch ID can't ask** (Linux, a Mac with no sensor, a closed lid with no Magic Keyboard
  sensor) nothing changes: the click in Nomad's own menu or page stays the user's yes, as before. The
  switch says so when it's on and Touch ID can't ask right now. Electron has no API for the Mac's
  login password as a fallback.
- **Copy** is done in bg (`nomad.passwords.copy`, Electron's clipboard), not by the page: the page
  can lose focus to the Touch ID sheet, and then it can't write the clipboard. A minute later the
  clipboard is cleared if it still holds the password (`app/bg/passwords/clipboard.ts`, security
  pass 2026-12-29).
- Code: `app/bg/passwords/unlock.ts` (asks with `systemPreferences.promptTouchID`, the same call
  passkeys make, ADR-0049); rules `needsUnlock`/`unlockReason` in `app/lib/passwords.ts` (tests
  `tests/unit/passwords-unlock.test.js`).

## Amendment: sync between the user's computers, sealed (2026-12-28)

Ilya asked for saved passwords, then passkeys and AI Secrets, to sync across his devices. This
replaces "on this computer only" (point 3 above, ADR-0049 point 2, ADR-0033 point 1) for the user's
own **computers**, without waiting for the encrypted Vault (ADR-0039): every record is sealed with a
key only those computers hold, so the Vault, a Peer, a phone, or a computer that was removed carries
only ciphertext. The phone joins later with the same records and no migration.

- **The sync keys.** Each computer makes an X25519 key pair (its **box**); the secret half is kept in
  `<userData>/sealed-sync.json`, wrapped by `safeStorage`, and the public half is a Vault record,
  `/.vault/sealed/boxes/<deviceKey>.json`. Two 32-byte keys are made together: the **logins key**
  (logins and the Never list) and the **full key** (passkeys and secrets). Each is sealed
  (`crypto_box_seal`) to the listed Devices that may hold it:
  `/.vault/sealed/keys/<deviceKey>/<keyId>.json`, with its `scope`. The full key goes only to a box
  that asks for it (`scope: 'all'`) on a Device whose Vault record isn't a phone's, so a phone, when
  it joins, never holds passkeys or secrets (security pass, 2026-12-29). A computer that has seen a
  Device listed as a phone keeps treating it as one, since any Vault writer can rewrite a record. `/.vault/sealed/current.json`
  names both keys in use. The first computer makes them; a computer that sees a holder online but no
  keys for itself waits. Two computers that make them at the same moment converge: the last `current`
  wins and items under the other keys are moved to it. A box is only read at its own Device's path.
- **Items.** One record per login, passkey or secret, `/.vault/sealed/items/<id>.json`, sealed with
  `crypto_secretbox` (XSalsa20-Poly1305) under the key of its scope; an item under a key of the
  other scope is refused. The id is a keyed BLAKE2b hash of the
  kind and name, so the Vault shows no site, username or secret name; an item that opens to a
  different name than its path is refused. A deletion is a sealed tombstone. The Never list is one
  item.
- **Merging.** Each computer keeps the last state it agreed on (the base) and merges three ways: a
  change on one side wins; when both changed, the later `updatedAt` (logins) or `stamp` (passkeys,
  secrets) wins, and a tie between two different passwords goes the same way on both computers. Only
  a tombstone deletes: an item missing from the Vault is pushed again. Passkeys keep their key and
  sign-in count 0, as synced passkeys do; the BE and BS flags stay 0 for now. A secret carries its
  Job and package grants with it.
- **A removed computer.** When a computer that held the key is no longer in `/.vault/devices/`, the
  next computer to sync makes new keys, seals them to the others, deletes the removed one's box and
  key records and re-seals every item. What the removed computer already had stays on it (it can't be
  taken back); it gets nothing new, and its switch says it was removed.
- **Who gets the key.** Any Device listed in `/.vault/devices/` that published a box. Peers publish
  none, so they get nothing (phones: see the next amendment). Any Vault writer could publish or replace a box, but only the
  user's own Devices write the Vault (the same trust as everything else in it).
- **The switch.** `sealed_sync`, on by default, on My Library's Passwords, Passkeys and Secrets
  (`<sealed-sync-switch>`, internal `nomad.passwords.getSync`/`setSync`). A computer with no keychain
  doesn't sync. Nothing changes about who can read them: no page, AI, Job or the loopback MCP.
- **Code.** Records, crypto and merge rules `shared/sealed-sync.mjs`; the round (box, key plan,
  rotation, merge, apply) `shared/sealed-sync-engine.mjs`; both run on Bare too (sodium passed in).
  Desktop wiring `app/bg/lib/sealed-sync.ts` (runs on Vault changes, local changes, and every 15 s
  while the Vault isn't writable yet); stores' `syncList`/`applySynced`. Tests
  `tests/unit/sealed-sync.test.js` (two and three computers on one in-memory Vault).
- **Next.** The phone (below).

## Amendment: the phone joins the sealed sync (2026-12-28)

The phone runs the same engine and format, so nothing in the Vault changes and computers need no
update to sync with it.

- **Box and key.** The phone's backend publishes its own box under its Vault writer key, with
  `scope: 'logins'`, and gets only the logins key sealed to it (security pass, 2026-12-29). A phone
  that can't write the Vault (not linked) has no box.
- **Passwords only.** The phone keeps saved logins and the Never list. Passkeys and secrets are
  under the full key, which the phone never gets, so it can't open them. It never makes, replaces or
  hands on a key: a phone alone in the Vault waits for a computer, and a computer makes new keys when
  a Device is removed. The phone doesn't save new passwords or fill them in pages yet; it shows,
  copies and deletes them.
- **Its copy.** `<storage>/sealed-sync.json` holds the engine's state and the logins, sealed whole
  with `crypto_secretbox` under a local key. The key lives in Android's keystore (expo-secure-store)
  and reaches the backend only in memory (`passwords`/`setKey`), each time the app starts or comes
  back. Until then the backend is `locked` and doesn't sync. A copy the key can't open (the keystore
  was cleared) is dropped whole, state too, so the next round pulls everything again and deletes
  nothing.
- **Switch.** "Keep my passwords on this phone" (My Library → More → Passwords), on by default.
  Off deletes the phone's box and key records and its copy, so the computers seal nothing more to it.
  No new key is made: the phone is still listed, and the logins key it had went with its copy. Removing the
  phone in Settings → Devices does make one. Unlinking the phone deletes the copy.
- **Reading one.** Show and Copy ask for the phone's own lock first (expo-local-authentication); one
  unlock lasts a minute. A phone with no lock set up doesn't ask.
- **Off the screen and the clipboard** (security pass, 2026-12-29). While the Passwords screen is
  open the app's window has `FLAG_SECURE`: no screenshots, screen recording or recent apps preview.
  React Native's Modal copies the flag from the activity's window when it makes its own, so it is set
  before the screen opens, and a shown password is in a sheet of the screen, never an Alert (whose
  window doesn't copy it). A copied password is marked sensitive (`EXTRA_IS_SENSITIVE`, so Android's
  copy preview and the keyboard's clipboard history leave it out) and cleared after a minute if it
  is still there, or if the app can't read the clipboard to tell (in the background). Native module
  `mobile/modules/nomad-secure-window`, used through `mobile/lib/sensitive.ts`.
- **Code.** `mobile/backend/lib/sealed-sync.mjs` (`RPC_APPS` `passwords`), `mobile/lib/sealedSyncKey.ts`,
  `mobile/components/Passwords.tsx`, wording `mobile/lib/passwordsView.ts`. Tests
  `tests/unit/mobile-sealed-sync.test.js` (a phone and a computer on one Vault).

## Amendment: the list of saved logins under a sign-in field (2026-12-29)

Ilya: "when clicking on email/username or password fields the browser should suggest saved inputs".
This replaces the first "Not done" line for the dropdown; nothing still fills as the page loads.

- **What opens it.** A click in a sign-in field, typing in its username field, or the down arrow
  there (trusted events only, top frame only). A sign-in field is a password field that isn't
  `new-password` (and is the form's only one, unless it's marked `current-password`), or the
  username of a form with one, or a field marked `autocomplete=username` (a sign-in page that asks
  for the password on the next step). A sign-up form (its password field `new-password`) gets none.
- **What it shows.** The same logins Fill Password offers (`loginsFor`); in a username field, those
  whose username starts with what's typed, and none once it holds one exactly (`suggestionsFor`).
  Usernames only, then Manage Passwords…. It is drawn by bg in a view of its own over the page
  (`bg/ui/subwindows/login-suggestions.ts`, page `fg/login-suggestions/`), never in the page's DOM,
  so the site can't read which logins are saved or restyle the list to trick a click. It never takes
  focus by showing: the preload forwards the arrow keys, Enter (only after an arrow key, so Enter
  still sends the form otherwise) and Escape while it shows.
- **A pick** fills like Fill Password: Touch ID where the Mac asks (`unlock.ensure('fill')`), then the
  preload sets the field and its partner. It closes on a pick, Escape, Tab, focus moving in the page,
  a scroll, a click anywhere else in the window, the page navigating, or the window moving.
- **Fill Password fix.** The preload kept the right-clicked field for 3 seconds; a fill that came
  later (a submenu, then Touch ID) found no field and did nothing. The field the menu was opened on
  is now kept until the next right-click.
- Code: rules `suggestionsFor`/`suggestionBounds` in `app/lib/passwords.ts` (tests
  `tests/unit/passwords.test.js`), `suggestKind` in the preload.

## Amendment: ask to save once the sign-in went through (2026-12-29)

Ilya: "password save should not show on field blur, but on form submit, and it shouldn't prevent the
submit (as it's waiting for my response)". The prompt opened the moment the preload saw a form
being sent, and it counted a click on any button in a form with a password: a Show password toggle
opened it before the user signed in, and the prompt took the page's focus while it was still
signing in.

- **Held, then asked.** The preload still tells bg the username and password when a form is sent
  (submit, a click on one of its buttons, Enter in it), with the page's origin, which must match the
  frame's. bg only holds them for the tab (`PENDING_MS`, two minutes, then forgotten unasked) and
  asks once the sign-in went through (`offerAfterSignIn`): the tab went to a new address and, once
  that page loaded, it isn't the same site's sign-in form again (a wrong password); or the form's
  password field went away and stayed away for a second without the page loading (a sign-in done by
  a script, which the preload watches for 30 seconds). A page that only changed its address by
  script and still shows the form waits for the form to go. A newer send replaces the held one.
- What it doesn't catch: a sign-in that leaves its form showing on the same page never asks.
- Code: `onSubmitted`/`landed`/`signedIn` in `app/bg/ui/passwords.ts`, `watchGone` and
  `loginFormShown` in the preload, `offerAfterSignIn` in `app/lib/passwords.ts` (tests
  `tests/unit/passwords.test.js`).

## Amendment: editing a saved password (2026-12-29)

Ilya: "password page should allow editing the password/username/site".

- **Where.** My Library → Passwords: the pen on a card opens a form under it with the site, the
  username and the password. The site may be typed as `example.com` (https), `localhost:3000`
  (http), a full address or a hyper:// drive (`siteOrigin`). An empty password keeps the saved one,
  so editing shows no password and never asks for Touch ID; a password already shown on the card
  goes in the field. A new site says where the password will be offered instead, and filling it
  there asks for Touch ID naming that site, as any fill does.
- **The store.** `store.ts update(id, edit)` keeps the login's id and when it was saved, encrypts a
  new password, bumps `updatedAt` only when something changed, and takes a new site off the Never
  list, as saving does. Two logins can't share a site and username (`editPlan`).
- **Sync.** A login is named by its origin and username everywhere (the prompts, the sealed sync),
  so a new site or username reaches the other Devices as the old login deleted (a tombstone, from
  the base) and the new one saved; a new password alone is a newer `updatedAt`. No change to the
  sealed records.
- **Not done.** The phone's Passwords screen doesn't edit yet.
- Code: rules `app/lib/password-edit.ts` (tests `tests/unit/password-edit.test.js`, with the
  sync's view of a move), internal `nomad.passwords.update` (nomad://library only).
