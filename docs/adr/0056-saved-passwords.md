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
- Import from another browser or a CSV.
