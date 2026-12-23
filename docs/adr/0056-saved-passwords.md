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
  can lose focus to the Touch ID sheet, and then it can't write the clipboard.
- Code: `app/bg/passwords/unlock.ts` (asks with `systemPreferences.promptTouchID`, the same call
  passkeys make, ADR-0049); rules `needsUnlock`/`unlockReason` in `app/lib/passwords.ts` (tests
  `tests/unit/passwords-unlock.test.js`).
